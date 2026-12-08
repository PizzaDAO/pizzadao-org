// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db')
const toggles = vi.hoisted(() => ({ on: true }))
vi.mock('@/app/lib/settings/toggles', () => ({ toggleEnabled: vi.fn(async () => toggles.on) }))
vi.mock('@/app/lib/settings', () => ({ getSetting: vi.fn(async () => 6) }))
const session = vi.hoisted(() => ({ value: null as null | { discordId: string } }))
vi.mock('@/app/lib/session', () => ({ getSession: vi.fn(async () => session.value) }))
vi.mock('@/app/lib/auth-guards', async () => {
  const { NextResponse } = await import('next/server')
  return { requireSession: vi.fn(async () => (session.value ? { ok: true, session: session.value } : { ok: false, response: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) })) }
})
vi.mock('@/app/lib/member-utils', () => ({ findMemberIdByDiscordId: vi.fn(async (id: string) => (id.startsWith('9') ? null : `m-${id}`)) }))
vi.mock('@/app/lib/member-names', () => ({ memberNamesByDiscordId: vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, { name: `Name ${id.slice(0, 1)}`, memberId: `m-${id}` }]))) }))
vi.mock('@/app/lib/rate-limit', () => ({ checkKeyedRateLimit: vi.fn(async () => ({ success: true, reset: 0 })), rateLimitResponse: vi.fn() }))
const effect = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@/app/lib/hackathons/team-threads', () => ({ runTeamEffect: effect }))
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: vi.fn((fn: () => unknown) => void fn()) }))

import { prisma } from '@/app/lib/db'
import { GET, POST } from './route'

const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>
const A = '111111111111111111'
const B = '222222222222222222'
const C = '333333333333333333'
const ctx = { params: Promise.resolve({ slug: 'pizza-hack' }) }
const future = new Date(Date.now() + 10 * 86_400_000)

beforeEach(() => {
  vi.clearAllMocks()
  toggles.on = true
  session.value = null
  p.hackathon.findFirst.mockResolvedValue({ id: 'hackathon0000000001', title: 'Pizza Hack', slug: 'pizza-hack', teamMax: null, startsAt: null, endsAt: null, submissionEndsAt: future })
  p.hackathonTeam.findMany.mockResolvedValue([
    { id: 'team00000000000001', name: 'Slice Squad', pitch: 'agents', open: false, lookingFor: ['designer'], status: 'FORMING', captainDiscordId: A, members: [{ discordId: A, role: 'captain', status: 'ACTIVE' }, { discordId: C, role: null, status: 'REQUESTED' }] },
  ])
  p.hackathonInterest.findMany.mockResolvedValue([{ discordId: B, skills: ['builder'], note: 'hi' }])
  p.hackathonInterest.findUnique.mockResolvedValue(null)
  p.hackathonTeamMember.findFirst.mockResolvedValue(null)
  p.hackathonTeam.create.mockResolvedValue({ id: 'team00000000000002' })
  p.hackathonEvent.create.mockResolvedValue({})
  p.hackathonInterest.updateMany.mockResolvedValue({ count: 0 })
})

describe('GET /api/hackathons/[slug]/teams', () => {
  it('404 while teams are off, without reading teams', async () => {
    toggles.on = false
    expect((await GET(new Request('http://x'), ctx)).status).toBe(404)
    expect(p.hackathonTeam.findMany).not.toHaveBeenCalled()
  })

  it('logged out: team names and counts only, no people and no Discord ids', async () => {
    const body = await (await GET(new Request('http://x'), ctx)).json()
    expect(body.signedIn).toBe(false)
    expect(body.teams[0]).toEqual({ id: 'team00000000000001', name: 'Slice Squad', pitch: 'agents', open: false, lookingFor: ['designer'], status: 'FORMING', size: 1 })
    expect(body.looking).toBeUndefined()
    expect(JSON.stringify(body)).not.toMatch(/\d{18}/)
  })

  it('signed in without a member record: the logged-out view (no names, notes or profile links)', async () => {
    session.value = { discordId: '999999999999999999' }
    const body = await (await GET(new Request('http://x'), ctx)).json()
    expect(body).toMatchObject({ signedIn: true, member: false })
    expect(body.teams[0].members).toBeUndefined()
    expect(body.looking).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('Name ')
    expect(JSON.stringify(body)).not.toContain('hi')
  })

  it('a member sees names but not Discord ids; the captain sees their own roster ids and requests', async () => {
    session.value = { discordId: B }
    const member = await (await GET(new Request('http://x'), ctx)).json()
    expect(member.teams[0].members).toEqual([{ name: 'Name 1', memberId: `m-${A}`, captain: true }])
    expect(member.teams[0].requests).toBeUndefined()
    expect(member.looking).toEqual([{ name: 'Name 2', memberId: `m-${B}`, skills: ['builder'], note: 'hi' }])
    expect(JSON.stringify(member)).not.toContain(`"${A}"`)
    session.value = { discordId: A }
    const captain = await (await GET(new Request('http://x'), ctx)).json()
    expect(captain.me.captainOf).toBe('team00000000000001')
    expect(captain.teams[0].requests).toEqual([{ name: 'Name 3', memberId: `m-${C}`, discordId: C }])
  })
})

describe('POST /api/hackathons/[slug]/teams', () => {
  it('needs a session', async () => {
    expect((await POST(new Request('http://x', { method: 'POST', body: '{}' }), ctx)).status).toBe(401)
  })

  it('starts a team for the session user (never a body-supplied id) and runs the Discord side after', async () => {
    session.value = { discordId: A }
    const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ name: 'Crust', discordId: B, captainDiscordId: B }) }), ctx)
    expect(res.status).toBe(200)
    expect(p.hackathonTeam.create.mock.calls[0][0].data.captainDiscordId).toBe(A)
    expect(effect).toHaveBeenCalledWith(expect.objectContaining({ teamId: 'team00000000000002', add: [A] }))
  })
})
