// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { buildHackathonReply, runHackathonJob, teamListComponents, type HackathonActionDeps } from './discord-actions'
import type { HackathonJob } from '@/app/lib/discord-interactions/hackathon'
import type { TeamView } from './teams'

const H = 'hackathon0000000001'
const T = 'team00000000000001'
const U = '111111111111111111'
const V = '222222222222222222'
const summary = { id: H, slug: 'pizza-hack', title: 'Pizza Hack', submissionEndsAt: new Date('2027-02-01T00:00:00Z') }
const teamView = (over: Partial<TeamView> = {}): TeamView => ({ id: T, name: 'Slice Squad', pitch: null, open: true, lookingFor: [], status: 'FORMING', captainDiscordId: U, members: [{ discordId: U, role: 'captain', status: 'ACTIVE' }], ...over })
const effect = { hackathonId: H, teamId: T, add: [U] }

function makeDeps(over: Partial<HackathonActionDeps> = {}): HackathonActionDeps {
  return {
    teamsOn: vi.fn(async () => true),
    commandOn: vi.fn(async () => true),
    rateLimit: vi.fn(async () => null),
    hackathon: vi.fn(async () => summary),
    upcoming: vi.fn(async () => [summary]),
    setInterest: vi.fn(async () => ({ ok: true as const, lookingForTeam: false, effect: { hackathonId: H } })),
    createTeam: vi.fn(async () => ({ ok: true as const, teamId: T, effect })),
    joinTeam: vi.fn(async () => ({ ok: true as const, status: 'ACTIVE' as const, teamName: 'Slice Squad', effect })),
    leaveTeam: vi.fn(async () => ({ ok: true as const, teamName: 'Slice Squad', withdrawn: false, newCaptain: null, effect: { hackathonId: H, teamId: T, remove: [U] } })),
    respond: vi.fn(async () => ({ ok: true as const, teamName: 'Slice Squad', effect: { hackathonId: H, teamId: T, add: [V] } })),
    listTeams: vi.fn(async () => [teamView()]),
    myTeamOn: vi.fn(async () => null),
    effect: vi.fn(async () => undefined),
    appUrl: 'https://site.test',
    ...over,
  }
}
const job = (action: HackathonJob['action'], command = false): HackathonJob => ({ action, discordId: U, command, applicationId: 'app', token: 'tok' })
const text = (r: { reply: { embed: { description?: string } } }) => r.reply.embed.description ?? ''

describe('buildHackathonReply', () => {
  it('teams off: refuses before the rate limit or any write', async () => {
    const d = makeDeps({ teamsOn: vi.fn(async () => false) })
    const r = await buildHackathonReply(job({ kind: 'interest', hackathonId: H, looking: true }), d)
    expect(text(r)).toMatch(/aren't open yet/)
    expect(d.rateLimit).not.toHaveBeenCalled()
    expect(d.setInterest).not.toHaveBeenCalled()
  })

  it('/hackathon also needs its own switch; the buttons do not', async () => {
    const d = makeDeps({ commandOn: vi.fn(async () => false) })
    expect(text(await buildHackathonReply(job({ kind: 'list' }, true), d))).toMatch(/isn't enabled yet/)
    expect(text(await buildHackathonReply(job({ kind: 'teams', hackathonId: H }), d))).toMatch(/Teams for Pizza Hack/)
  })

  it('rate limited: a cooldown, nothing written', async () => {
    const d = makeDeps({ rateLimit: vi.fn(async () => new Date(Date.now() + 30_000)) })
    const r = await buildHackathonReply(job({ kind: 'join', teamId: T }), d)
    expect(text(r)).toMatch(/Slow down/)
    expect(d.joinTeam).not.toHaveBeenCalled()
  })

  it("I'm in and Looking for a team call the shared service; looking shows Join buttons", async () => {
    const d = makeDeps({ setInterest: vi.fn(async () => ({ ok: true as const, lookingForTeam: true, effect: { hackathonId: H } })) })
    const r = await buildHackathonReply(job({ kind: 'interest', hackathonId: H, looking: true }), d)
    expect(d.setInterest).toHaveBeenCalledWith(H, U, true)
    expect(text(r)).toMatch(/looking for a team/)
    expect(JSON.stringify(r.reply.components)).toContain(`hk:join:${T}`)
  })

  it('create, join, leave and answer return the effect to run after the reply', async () => {
    const d = makeDeps()
    expect((await buildHackathonReply(job({ kind: 'create', hackathonId: H, name: 'Slice Squad', pitch: null }), d)).effect).toEqual(effect)
    expect((await buildHackathonReply(job({ kind: 'join', teamId: T }), d)).effect).toEqual(effect)
    expect((await buildHackathonReply(job({ kind: 'leave', teamId: T }), d)).effect).toMatchObject({ remove: [U] })
    const a = await buildHackathonReply(job({ kind: 'answer', teamId: T, discordId: V, accept: true }), d)
    expect(d.respond).toHaveBeenCalledWith(T, U, V, true)
    expect(a.effect).toMatchObject({ add: [V] })
  })

  it('a service refusal is shown as is, with no effect', async () => {
    const d = makeDeps({ joinTeam: vi.fn(async () => ({ ok: false as const, status: 409, error: 'This team is full (6 people)' })) })
    const r = await buildHackathonReply(job({ kind: 'join', teamId: T }), d)
    expect(text(r)).toContain('This team is full')
    expect(r.effect).toBeUndefined()
  })

  it('/hackathon team leave finds the member’s team first', async () => {
    const d = makeDeps()
    expect(text(await buildHackathonReply(job({ kind: 'leaveOn', hackathonId: H }, true), d))).toMatch(/not on a team/)
    d.myTeamOn = vi.fn(async () => ({ teamId: T, status: 'ACTIVE' }))
    await buildHackathonReply(job({ kind: 'leaveOn', hackathonId: H }, true), d)
    expect(d.leaveTeam).toHaveBeenCalledWith(T, U)
  })

  it('team names are plain text (no markdown, no pings)', async () => {
    const d = makeDeps({ listTeams: vi.fn(async () => [teamView({ name: '@everyone **x**', pitch: '<@123>' })]) })
    const r = await buildHackathonReply(job({ kind: 'teams', hackathonId: H }), d)
    expect(text(r)).not.toContain('@everyone')
    expect(text(r)).not.toContain('<@123>')
  })
})

describe('teamListComponents', () => {
  it('Join for open teams, Ask to join otherwise; never your own team or a submitted one; 5 per row', () => {
    const teams = [teamView({ id: 'a'.repeat(12) }), teamView({ id: 'b'.repeat(12), open: false }), teamView({ id: 'c'.repeat(12), status: 'SUBMITTED' }), ...Array.from({ length: 6 }, (_, k) => teamView({ id: `d${k}`.padEnd(12, 'x') }))]
    const rows = teamListComponents(teams, 'a'.repeat(12)) as Array<{ components: Array<{ label: string; custom_id: string }> }>
    const buttons = rows.flatMap((r) => r.components)
    expect(buttons.map((b) => b.custom_id)).not.toContain(`hk:join:${'a'.repeat(12)}`)
    expect(buttons.map((b) => b.custom_id)).not.toContain(`hk:join:${'c'.repeat(12)}`)
    expect(buttons.find((b) => b.custom_id === `hk:join:${'b'.repeat(12)}`)?.label).toMatch(/^Ask to join/)
    expect(rows.every((r) => r.components.length <= 5)).toBe(true)
  })
})

describe('runHackathonJob', () => {
  it('edits the deferred reply without pings, then runs the effect', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const d = makeDeps({ fetchImpl: fetchImpl as never })
    await runHackathonJob(job({ kind: 'join', teamId: T }), d)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://discord.com/api/v10/webhooks/app/tok/messages/@original')
    expect(JSON.parse(init.body as string).allowed_mentions).toEqual({ parse: [] })
    expect(d.effect).toHaveBeenCalledWith(effect)
  })

  it('never throws: an error is answered with a generic reply', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const d = makeDeps({ fetchImpl: fetchImpl as never, joinTeam: vi.fn(async () => { throw new Error('db down') }) })
    await expect(runHackathonJob(job({ kind: 'join', teamId: T }), d)).resolves.toBeUndefined()
    expect(JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).embeds[0].description).toMatch(/Something went wrong/)
    expect(d.effect).not.toHaveBeenCalled()
  })

  it('a change that was saved still syncs Discord when the reply edit fails', async () => {
    const fetchImpl = vi.fn(async () => new Response('gone', { status: 404 }))
    const d = makeDeps({ fetchImpl: fetchImpl as never })
    await runHackathonJob(job({ kind: 'join', teamId: T }), d)
    expect(d.effect).toHaveBeenCalledWith(effect)
  })
})
