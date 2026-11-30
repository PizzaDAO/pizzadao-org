// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db', () => ({ prisma: {} }))
const getSession = vi.fn()
vi.mock('@/app/lib/session', () => ({ getSession: () => getSession() }))
const KITCHEN_TEMPLATE = '🔥 Missions are in the kitchen: {kitchen}[[ Check yours at {missions}]]'
const values: Record<string, string> = { 'calls.kitchenPostTemplate': KITCHEN_TEMPLATE, 'calls.kitchenChannelId': '123456789012345678' }
const settingsMock = { get: (k: string) => values[k], isSet: () => true, readFailed: false, invalidKeys: [] as string[] }
vi.mock('@/app/lib/settings', () => ({ loadSettings: vi.fn(async () => settingsMock) }))
const findLiveSessionById = vi.fn()
vi.mock('@/app/lib/calls/live-state', () => ({ findLiveSessionById: (...a: unknown[]) => findLiveSessionById(...a) }))
const liveAccess = vi.fn()
vi.mock('@/app/lib/calls/live-access', () => ({ liveAccess: (...a: unknown[]) => liveAccess(...a) }))
const postChat = vi.fn(async (..._a: unknown[]): Promise<string> => 'ok')
vi.mock('@/app/lib/call-updates/run', () => ({ postChatLinkChecked: (...a: unknown[]) => postChat(...a) }))
const toggle = vi.fn()
vi.mock('@/app/lib/settings/toggles', () => ({ resolveToggle: (...a: unknown[]) => toggle(...a) }))

import { POST } from './route'

const post = (body: unknown) => new Request('http://x/api/calls/live/kitchen', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('VERCEL_ENV', 'production')
  values['calls.kitchenChannelId'] = '123456789012345678'
  getSession.mockResolvedValue({ discordId: '111111111111111' })
  liveAccess.mockResolvedValue({ host: true })
  toggle.mockReturnValue(true)
  findLiveSessionById.mockResolvedValue({ sessionId: 's1', crewId: 'community_call', channelId: 'chan', hidden: false })
})

describe('POST /api/calls/live/kitchen', () => {
  it('posts the kitchen link and missions link to the call chat, built on the server', async () => {
    const res = await POST(post({ sessionId: 's1', text: 'ignored from the client' }))
    expect(res.status).toBe(200)
    expect(postChat).toHaveBeenCalledTimes(1)
    const [channel, text] = postChat.mock.calls[0] as unknown as [string, string]
    expect(channel).toBe('chan')
    expect(text).toContain('<#123456789012345678>')
    expect(text).toContain('/missions')
    expect(text).not.toContain('ignored')
  })
  it('reports a failed post as an error, not as posted', async () => {
    postChat.mockResolvedValueOnce('failed')
    expect((await POST(post({ sessionId: 's1' }))).status).toBe(502)
    postChat.mockResolvedValueOnce('no-token')
    expect((await POST(post({ sessionId: 's1' }))).status).toBe(503)
  })
  it('needs a signed-in host', async () => {
    getSession.mockResolvedValue(null)
    expect((await POST(post({ sessionId: 's1' }))).status).toBe(401)
    getSession.mockResolvedValue({ discordId: '1' })
    liveAccess.mockResolvedValue({ host: false })
    expect((await POST(post({ sessionId: 's1' }))).status).toBe(403)
    expect(postChat).not.toHaveBeenCalled()
  })
  it('does nothing when the switch is off, on previews, or with no kitchen channel', async () => {
    toggle.mockReturnValue(false)
    expect((await POST(post({ sessionId: 's1' }))).status).toBe(409)
    toggle.mockReturnValue(true)
    vi.stubEnv('VERCEL_ENV', 'preview')
    expect((await POST(post({ sessionId: 's1' }))).status).toBe(409)
    vi.stubEnv('VERCEL_ENV', 'production')
    values['calls.kitchenChannelId'] = ''
    expect((await POST(post({ sessionId: 's1' }))).status).toBe(409)
    expect(postChat).not.toHaveBeenCalled()
  })
})
