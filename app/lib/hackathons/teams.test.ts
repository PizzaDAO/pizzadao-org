// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db')
const toggles = vi.hoisted(() => ({ on: new Set<string>(['hackathons.enabled', 'hackathons.teamsEnabled']) }))
vi.mock('@/app/lib/settings/toggles', () => ({ toggleEnabled: vi.fn(async (k: string) => toggles.on.has(k)) }))
vi.mock('@/app/lib/settings', () => ({ getSetting: vi.fn(async () => 3) }))
const member = vi.hoisted(() => vi.fn(async (id: string) => (id.startsWith('9') ? null : `m-${id}`)))
vi.mock('@/app/lib/member-utils', () => ({ findMemberIdByDiscordId: member }))

import { prisma } from '@/app/lib/db'
import { captainAction, cleanSkills, createTeam, joinTeam, leaveTeam, respondToRequest, setInterest, teamCounts } from './teams'

const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>> & { $executeRaw: ReturnType<typeof vi.fn> }
const A = '111111111111111111'
const B = '222222222222222222'
const C = '333333333333333333'
const H = 'hackathon0000000001'
const T = 'team00000000000001'
const future = new Date(Date.now() + 10 * 86_400_000)
const past = new Date(Date.now() - 10 * 86_400_000)
const hk = (over: Record<string, unknown> = {}) => ({ id: H, title: 'Pizza Hack', slug: 'pizza-hack', teamMax: null, startsAt: null, endsAt: null, submissionEndsAt: future, ...over })
const team = (over: Record<string, unknown> = {}) => ({ id: T, hackathonId: H, name: 'Slice Squad', captainDiscordId: A, status: 'FORMING', open: true, ...over })

beforeEach(() => {
  vi.clearAllMocks()
  toggles.on = new Set(['hackathons.enabled', 'hackathons.teamsEnabled'])
  p.hackathon.findFirst.mockResolvedValue(hk())
  p.hackathon.findUnique.mockResolvedValue({ teamMax: null })
  p.hackathonTeamMember.findFirst.mockResolvedValue(null)
  p.hackathonTeamMember.findUnique.mockResolvedValue(null)
  p.hackathonTeamMember.count.mockResolvedValue(1)
  p.hackathonTeamMember.create.mockResolvedValue({})
  p.hackathonTeam.findUnique.mockResolvedValue(team())
  p.hackathonTeam.create.mockResolvedValue({ id: T })
  p.hackathonEvent.create.mockResolvedValue({})
  p.hackathonInterest.upsert.mockResolvedValue({})
  p.hackathonInterest.updateMany.mockResolvedValue({ count: 0 })
  p.$executeRaw.mockResolvedValue(1)
})

const events = () => p.hackathonEvent.create.mock.calls.map((c) => c[0].data.kind)

describe('switches and membership', () => {
  it('refuses everything while teams (or the public pages) are off, before touching a team', async () => {
    toggles.on.delete('hackathons.teamsEnabled')
    expect(await createTeam(H, A, { name: 'Slice Squad' }, 'web')).toMatchObject({ ok: false, status: 403 })
    expect(await joinTeam(T, B, 'discord')).toMatchObject({ ok: false, status: 403 })
    toggles.on = new Set(['hackathons.teamsEnabled'])
    expect(await setInterest(H, A, {}, 'web')).toMatchObject({ ok: false, status: 403 })
    expect(p.hackathonTeam.create).not.toHaveBeenCalled()
    expect(p.hackathonInterest.upsert).not.toHaveBeenCalled()
  })

  it('needs an onboarded member', async () => {
    expect(await createTeam(H, '999999999999999999', { name: 'Slice Squad' }, 'web')).toMatchObject({ ok: false, status: 403, error: expect.stringMatching(/Finish joining/) })
  })

  it('needs an approved hackathon that has not ended', async () => {
    p.hackathon.findFirst.mockResolvedValue(hk({ submissionEndsAt: past }))
    expect(await createTeam(H, A, { name: 'Slice Squad' }, 'web')).toMatchObject({ ok: false, status: 404 })
    p.hackathon.findFirst.mockResolvedValue(null)
    expect(await setInterest(H, A, {}, 'web')).toMatchObject({ ok: false, status: 404 })
  })
})

describe('interest', () => {
  it("records I'm in / looking for a team with clean skills and an audit event", async () => {
    const r = await setInterest(H, A, { lookingForTeam: true, skills: ['builder', 'hacker', 'pm', 'pm'], note: '  rust  dev ' }, 'discord')
    expect(r).toMatchObject({ ok: true, lookingForTeam: true })
    const arg = p.hackathonInterest.upsert.mock.calls[0][0]
    expect(arg.create).toMatchObject({ hackathonId: H, discordId: A, lookingForTeam: true, skills: ['builder', 'pm'], note: 'rust dev' })
    expect(p.hackathonEvent.create.mock.calls[0][0].data).toMatchObject({ kind: 'interest', via: 'discord', actor: A })
  })

  it('a member already on a team is never listed as looking for one', async () => {
    p.hackathonTeamMember.findFirst.mockResolvedValue({ teamId: T })
    expect(await setInterest(H, A, { lookingForTeam: true }, 'web')).toMatchObject({ ok: true, lookingForTeam: false })
  })

  it('cleanSkills keeps only the fixed list', () => {
    expect(cleanSkills(['any', 'x', 3, 'designer'])).toEqual(['any', 'designer'])
    expect(cleanSkills('builder')).toEqual([])
  })
})

describe('createTeam', () => {
  it('makes the starter captain, stops them looking, and asks for the thread', async () => {
    const r = await createTeam(H, A, { name: '  Slice   Squad ', pitch: 'An agent', lookingFor: ['designer'], open: false }, 'web')
    expect(r).toMatchObject({ ok: true, teamId: T, effect: { hackathonId: H, teamId: T, add: [A] } })
    const data = p.hackathonTeam.create.mock.calls[0][0].data
    expect(data).toMatchObject({ name: 'Slice Squad', captainDiscordId: A, open: false, lookingFor: ['designer'], status: 'FORMING' })
    expect(data.members.create).toEqual([{ discordId: A, hackathonId: H, status: 'ACTIVE', role: 'captain' }])
    expect(p.hackathonInterest.updateMany).toHaveBeenCalledWith({ where: { hackathonId: H, discordId: A }, data: { lookingForTeam: false } })
    expect(events()).toEqual(['team_created'])
  })

  it('one live team per member and hackathon (checked, and the unique index race is a 409)', async () => {
    p.hackathonTeamMember.findFirst.mockResolvedValue({ teamId: 'other' })
    expect(await createTeam(H, A, { name: 'Slice Squad' }, 'web')).toMatchObject({ ok: false, status: 409 })
    p.hackathonTeamMember.findFirst.mockResolvedValue(null)
    p.hackathonTeam.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }))
    expect(await createTeam(H, A, { name: 'Slice Squad' }, 'web')).toMatchObject({ ok: false, status: 409 })
  })

  it('needs a name', async () => {
    expect(await createTeam(H, A, { name: ' x ' }, 'web')).toMatchObject({ ok: false, status: 400 })
    expect(p.hackathonTeam.create).not.toHaveBeenCalled()
  })
})

describe('joinTeam', () => {
  it('an open team takes the member at once, under the team row lock', async () => {
    const r = await joinTeam(T, B, 'web')
    expect(r).toMatchObject({ ok: true, status: 'ACTIVE', teamName: 'Slice Squad', effect: { add: [B] } })
    expect(p.$executeRaw).toHaveBeenCalled()
    expect(p.hackathonTeamMember.create).toHaveBeenCalledWith({ data: { teamId: T, discordId: B, hackathonId: H, status: 'ACTIVE' } })
    expect(events()).toEqual(['joined'])
  })

  it('a captain-approves team records a request and asks the captain (no thread add)', async () => {
    p.hackathonTeam.findUnique.mockResolvedValue(team({ open: false }))
    const r = await joinTeam(T, B, 'discord')
    expect(r).toMatchObject({ ok: true, status: 'REQUESTED', effect: { requestFrom: B } })
    expect((r as { effect: { add?: string[] } }).effect.add).toBeUndefined()
    expect(events()).toEqual(['requested'])
  })

  it('enforces the team size cap (the hackathon cap first, else the setting)', async () => {
    p.hackathonTeamMember.count.mockResolvedValue(3)
    expect(await joinTeam(T, B, 'web')).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/full \(3/) })
    p.hackathon.findFirst.mockResolvedValue(hk({ teamMax: 4 }))
    expect(await joinTeam(T, B, 'web')).toMatchObject({ ok: true })
  })

  it('refuses a second live team, a repeat, a removed member and a closed team', async () => {
    p.hackathonTeamMember.findFirst.mockResolvedValue({ teamId: 'other' })
    expect(await joinTeam(T, B, 'web')).toMatchObject({ ok: false, status: 409 })
    p.hackathonTeamMember.findFirst.mockResolvedValue(null)
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'ACTIVE' })
    expect(await joinTeam(T, B, 'web')).toMatchObject({ ok: false, status: 409 })
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'REMOVED' })
    expect(await joinTeam(T, B, 'web')).toMatchObject({ ok: false, status: 403 })
    p.hackathonTeam.findUnique.mockResolvedValue(team({ status: 'SUBMITTED' }))
    expect(await joinTeam(T, B, 'web')).toMatchObject({ ok: false, status: 409 })
    expect(p.hackathonTeamMember.create).not.toHaveBeenCalled()
  })

  it('a member who left can come back (the row is reused)', async () => {
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'LEFT' })
    expect(await joinTeam(T, B, 'web')).toMatchObject({ ok: true, status: 'ACTIVE' })
    expect(p.hackathonTeamMember.update.mock.calls[0][0].data).toMatchObject({ status: 'ACTIVE', leftAt: null })
  })

  it('two joins racing for different teams: the partial unique index answers 409, not a crash', async () => {
    p.hackathonTeamMember.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }))
    expect(await joinTeam(T, B, 'web')).toMatchObject({ ok: false, status: 409 })
  })
})

describe('requests', () => {
  it('only the captain answers; accept seats the member and adds them to the thread', async () => {
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'REQUESTED' })
    expect(await respondToRequest(T, B, C, true, 'discord')).toMatchObject({ ok: false, status: 403 })
    const r = await respondToRequest(T, A, C, true, 'discord')
    expect(r).toMatchObject({ ok: true, effect: { add: [C] } })
    expect(p.hackathonTeamMember.update.mock.calls[0][0].data).toMatchObject({ status: 'ACTIVE' })
    expect(events()).toEqual(['accepted'])
  })

  it('decline marks the request removed; a second answer is a 409', async () => {
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'REQUESTED' })
    const r = await respondToRequest(T, A, C, false, 'web')
    expect(r).toMatchObject({ ok: true })
    expect((r as { effect: { add?: string[] } }).effect.add).toBeUndefined()
    expect(p.hackathonTeamMember.update.mock.calls[0][0].data).toMatchObject({ status: 'REMOVED' })
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'REMOVED' })
    expect(await respondToRequest(T, A, C, true, 'web')).toMatchObject({ ok: false, status: 409 })
  })

  it('accepting into a full team is refused', async () => {
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'REQUESTED' })
    p.hackathonTeamMember.count.mockResolvedValue(3)
    expect(await respondToRequest(T, A, C, true, 'web')).toMatchObject({ ok: false, status: 409 })
  })
})

describe('leaveTeam', () => {
  it('a member leaves and is removed from the thread', async () => {
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'ACTIVE' })
    p.hackathonTeamMember.findFirst.mockResolvedValue({ discordId: A })
    const r = await leaveTeam(T, B, 'web')
    expect(r).toMatchObject({ ok: true, withdrawn: false, newCaptain: null, effect: { remove: [B] } })
    expect(p.hackathonTeamMember.update.mock.calls[0][0].data).toMatchObject({ status: 'LEFT' })
  })

  it('a leaving captain hands over to the longest-serving member', async () => {
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'ACTIVE' })
    p.hackathonTeamMember.findFirst.mockResolvedValue({ discordId: B })
    const r = await leaveTeam(T, A, 'web')
    expect(r).toMatchObject({ ok: true, newCaptain: B, withdrawn: false })
    expect(p.hackathonTeam.update).toHaveBeenCalledWith({ where: { id: T }, data: { captainDiscordId: B } })
    expect(events()).toEqual(['captain_changed', 'left'])
  })

  it('the last member leaving withdraws the team and lapses pending requests', async () => {
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'ACTIVE' })
    p.hackathonTeamMember.findFirst.mockResolvedValue(null)
    const r = await leaveTeam(T, A, 'web')
    expect(r).toMatchObject({ ok: true, withdrawn: true })
    expect(p.hackathonTeam.update).toHaveBeenCalledWith({ where: { id: T }, data: { status: 'WITHDRAWN' } })
    expect(p.hackathonTeamMember.updateMany.mock.calls[0][0]).toMatchObject({ where: { teamId: T, status: 'REQUESTED' } })
  })

  it('taking back a request does not touch the thread; a submitted team is locked', async () => {
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'REQUESTED' })
    const r = await leaveTeam(T, B, 'web')
    expect((r as { effect: { remove?: string[] } }).effect.remove).toBeUndefined()
    p.hackathonTeam.findUnique.mockResolvedValue(team({ status: 'SUBMITTED' }))
    expect(await leaveTeam(T, B, 'web')).toMatchObject({ ok: false, status: 409 })
  })
})

describe('captain actions', () => {
  it('only the captain; remove, transfer and withdraw', async () => {
    expect(await captainAction(T, B, { kind: 'withdraw' }, 'web')).toMatchObject({ ok: false, status: 403 })
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'ACTIVE' })
    expect(await captainAction(T, A, { kind: 'remove', discordId: B }, 'web')).toMatchObject({ ok: true, effect: { remove: [B] } })
    expect(await captainAction(T, A, { kind: 'transfer', discordId: B }, 'web')).toMatchObject({ ok: true })
    expect(p.hackathonTeam.update).toHaveBeenCalledWith({ where: { id: T }, data: { captainDiscordId: B } })
    expect(await captainAction(T, A, { kind: 'remove', discordId: A }, 'web')).toMatchObject({ ok: false, status: 400 })
    p.hackathonTeamMember.findMany.mockResolvedValue([{ discordId: A, status: 'ACTIVE' }, { discordId: B, status: 'ACTIVE' }, { discordId: C, status: 'REQUESTED' }])
    expect(await captainAction(T, A, { kind: 'withdraw' }, 'web')).toMatchObject({ ok: true, effect: { remove: [B] } })
  })
})

describe('teamCounts', () => {
  it('counts people on a team or in, once each', async () => {
    p.hackathonTeam.count.mockResolvedValue(2)
    p.hackathonTeamMember.findMany.mockResolvedValue([{ discordId: A }, { discordId: B }])
    p.hackathonInterest.findMany.mockResolvedValue([{ discordId: B }, { discordId: C }])
    expect(await teamCounts(H)).toEqual({ teams: 2, hackers: 3 })
  })
})

// The pre-lock read can be stale: every decision is made on the row re-read after the lock
// (lockTeam's findUnique is the second hackathonTeam.findUnique of a call).
describe('decisions on the locked row (concurrent changes)', () => {
  it('a join loses to a withdraw or submit that committed first', async () => {
    for (const status of ['WITHDRAWN', 'SUBMITTED']) {
      p.hackathonTeam.findUnique.mockResolvedValueOnce(team()).mockResolvedValueOnce(team({ status }))
      expect(await joinTeam(T, B, 'web')).toMatchObject({ ok: false, status: 409 })
    }
    expect(p.hackathonTeamMember.create).not.toHaveBeenCalled()
  })

  it('a join honours a just-changed open flag (becomes a request)', async () => {
    p.hackathonTeam.findUnique.mockResolvedValueOnce(team({ open: true })).mockResolvedValueOnce(team({ open: false }))
    expect(await joinTeam(T, B, 'web')).toMatchObject({ ok: true, status: 'REQUESTED', effect: { requestFrom: B } })
    expect(p.hackathonTeamMember.create.mock.calls[0][0].data.status).toBe('REQUESTED')
  })

  it('an old captain cannot answer requests or act after a hand-over', async () => {
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'REQUESTED' })
    p.hackathonTeam.findUnique.mockResolvedValueOnce(team()).mockResolvedValueOnce(team({ captainDiscordId: B }))
    expect(await respondToRequest(T, A, C, true, 'web')).toMatchObject({ ok: false, status: 403 })
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'ACTIVE' })
    for (const action of [{ kind: 'remove' as const, discordId: C }, { kind: 'transfer' as const, discordId: C }, { kind: 'withdraw' as const }, { kind: 'settings' as const, open: false }]) {
      p.hackathonTeam.findUnique.mockResolvedValueOnce(team()).mockResolvedValueOnce(team({ captainDiscordId: B }))
      expect(await captainAction(T, A, action, 'web')).toMatchObject({ ok: false, status: 403 })
    }
    expect(p.hackathonTeamMember.update).not.toHaveBeenCalled()
    expect(p.hackathonTeam.update).not.toHaveBeenCalled()
  })

  it('a member who became captain meanwhile hands over when leaving (never a LEFT captain)', async () => {
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'ACTIVE' })
    p.hackathonTeamMember.findFirst.mockResolvedValue({ discordId: C })
    p.hackathonTeam.findUnique.mockResolvedValueOnce(team({ captainDiscordId: A })).mockResolvedValueOnce(team({ captainDiscordId: B }))
    const r = await leaveTeam(T, B, 'web')
    expect(r).toMatchObject({ ok: true, newCaptain: C, withdrawn: false })
    expect(p.hackathonTeam.update).toHaveBeenCalledWith({ where: { id: T }, data: { captainDiscordId: C } })
  })

  it('captain and last member leaving together: whoever goes second withdraws the team', async () => {
    // The captain already left (hand-over made B captain); now B leaves with nobody else active.
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'ACTIVE' })
    p.hackathonTeamMember.findFirst.mockResolvedValue(null)
    p.hackathonTeam.findUnique.mockResolvedValueOnce(team({ captainDiscordId: A })).mockResolvedValueOnce(team({ captainDiscordId: B }))
    expect(await leaveTeam(T, B, 'web')).toMatchObject({ ok: true, withdrawn: true })
    // Even a non-captain who turns out to be the last seat withdraws it (no team without members).
    p.hackathonTeam.findUnique.mockResolvedValue(team({ captainDiscordId: A }))
    expect(await leaveTeam(T, C, 'web')).toMatchObject({ ok: true, withdrawn: true })
    expect(p.hackathonTeam.update).toHaveBeenCalledWith({ where: { id: T }, data: { status: 'WITHDRAWN' } })
  })

  it('a leave after the team submitted (seen only after the lock) is refused', async () => {
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'ACTIVE' })
    p.hackathonTeam.findUnique.mockResolvedValueOnce(team()).mockResolvedValueOnce(team({ status: 'SUBMITTED' }))
    expect(await leaveTeam(T, B, 'web')).toMatchObject({ ok: false, status: 409 })
    expect(p.hackathonTeamMember.update).not.toHaveBeenCalled()
  })

  it('interest changes return an effect that refreshes the post counts', async () => {
    expect(await setInterest(H, A, {}, 'web')).toMatchObject({ ok: true, effect: { hackathonId: H } })
    p.hackathonInterest.deleteMany.mockResolvedValue({ count: 1 })
    const { removeInterest } = await import('./teams')
    expect(await removeInterest(H, A, 'web')).toMatchObject({ ok: true, effect: { hackathonId: H } })
  })
})
