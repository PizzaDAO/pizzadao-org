// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db', () => ({ prisma: {} }))
const getSession = vi.fn()
vi.mock('@/app/lib/session', () => ({ getSession: () => getSession() }))
const settingsMock = { get: (k: string) => (k === 'calls.updatesCalendarUrl' ? 'https://calendar.pizzadao.xyz' : undefined), isSet: () => true, readFailed: false, invalidKeys: [] as string[] }
vi.mock('@/app/lib/settings', () => ({ loadSettings: vi.fn(async () => settingsMock) }))
const findLiveSessionById = vi.fn()
vi.mock('@/app/lib/calls/live-state', () => ({ findLiveSessionById: (...a: unknown[]) => findLiveSessionById(...a) }))
const liveAccess = vi.fn()
vi.mock('@/app/lib/calls/live-access', () => ({ liveAccess: (...a: unknown[]) => liveAccess(...a) }))
const updatesEnabled = vi.fn()
const postChatLink = vi.fn(async (..._a: unknown[]): Promise<string> => 'ok')
vi.mock('@/app/lib/call-updates/run', () => ({ updatesEnabled: (...a: unknown[]) => updatesEnabled(...a), postChatLinkChecked: (...a: unknown[]) => postChatLink(...a) }))
const weekSchedule = vi.fn()
vi.mock('@/app/lib/call-updates/sources', () => ({ weekSchedule: (...a: unknown[]) => weekSchedule(...a) }))
vi.mock('@/app/lib/calls/post-filters', async (orig) => ({ ...(await orig<typeof import('@/app/lib/calls/post-filters')>()), loadPostFilter: vi.fn(async () => ({ excludedCrewIds: ['hidden'], excludedCrewLabelTerms: [], blockedTerms: [] })) }))
const toggle = vi.fn()
vi.mock('@/app/lib/settings/toggles', () => ({ resolveToggle: (...a: unknown[]) => toggle(...a) }))

import { POST } from './route'

const post = (body: unknown) => new Request('http://x/api/calls/live/schedule', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const soon = (h: number) => new Date(Date.now() + h * 3_600_000)

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('VERCEL_ENV', 'production')
  getSession.mockResolvedValue({ discordId: '111111111111111' })
  liveAccess.mockResolvedValue({ host: true })
  updatesEnabled.mockReturnValue(true)
  toggle.mockReturnValue(true)
  findLiveSessionById.mockResolvedValue({ sessionId: 's1', crewId: 'community_call', channelId: 'chan', hidden: false })
  weekSchedule.mockResolvedValue([
    { crewId: 'ops', crewLabel: 'Ops Crew', startsAt: soon(24) },
    { crewId: 'hidden', crewLabel: 'Hidden Crew', startsAt: soon(30) },
    { crewId: 'community_call', crewLabel: 'Community Call', startsAt: soon(100) },
  ])
})

describe('POST /api/calls/live/schedule', () => {
  it('posts the week to the call chat: other crews, no excluded crew, with the calendar link', async () => {
    const res = await POST(post({ sessionId: 's1' }))
    expect(res.status).toBe(200)
    expect(postChatLink).toHaveBeenCalledTimes(1)
    const [channel, text] = postChatLink.mock.calls[0] as unknown as [string, string]
    expect(channel).toBe('chan')
    expect(text).toContain('Ops Crew')
    expect(text).not.toContain('Hidden Crew')
    expect(text).not.toContain('Community Call')
    expect(text).toContain('Calendar: https://calendar.pizzadao.xyz/')
  })
  it('reports a failed post as an error, not as posted', async () => {
    postChatLink.mockResolvedValueOnce('failed')
    expect((await POST(post({ sessionId: 's1' }))).status).toBe(502)
    postChatLink.mockResolvedValueOnce('no-token')
    const res = await POST(post({ sessionId: 's1' }))
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'no-token' })
  })
  it('needs a signed-in host', async () => {
    getSession.mockResolvedValue(null)
    expect((await POST(post({ sessionId: 's1' }))).status).toBe(401)
    getSession.mockResolvedValue({ discordId: '1' })
    liveAccess.mockResolvedValue({ host: false })
    expect((await POST(post({ sessionId: 's1' }))).status).toBe(403)
    expect(postChatLink).not.toHaveBeenCalled()
  })
  it('does nothing when the switch is off, on previews, or with nothing to post', async () => {
    toggle.mockReturnValue(false)
    expect((await POST(post({ sessionId: 's1' }))).status).toBe(409)
    toggle.mockReturnValue(true)
    vi.stubEnv('VERCEL_ENV', 'preview')
    expect((await POST(post({ sessionId: 's1' }))).status).toBe(409)
    vi.stubEnv('VERCEL_ENV', 'production')
    weekSchedule.mockResolvedValue([])
    expect((await POST(post({ sessionId: 's1' }))).status).toBe(409)
    expect(postChatLink).not.toHaveBeenCalled()
  })
})
