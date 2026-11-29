// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db', () => ({ prisma: {} }))
const getSession = vi.fn()
vi.mock('@/app/lib/session', () => ({ getSession: () => getSession() }))
vi.mock('@/app/lib/settings', () => ({ loadSettings: vi.fn(async () => ({ get: () => 10 })) }))
const findLiveSessionById = vi.fn()
vi.mock('@/app/lib/calls/live-state', () => ({ findLiveSessionById: (...a: unknown[]) => findLiveSessionById(...a) }))
const liveAccess = vi.fn()
vi.mock('@/app/lib/calls/live-access', () => ({ liveAccess: (...a: unknown[]) => liveAccess(...a) }))
const startUpdates = vi.fn()
vi.mock('@/app/lib/call-updates/run', () => ({ startUpdates: (...a: unknown[]) => startUpdates(...a) }))

import { POST } from './route'

const startedAt = new Date('2026-11-29T18:00:00Z')
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('http://x/api/calls/live/updates', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

beforeEach(() => {
  vi.clearAllMocks()
  getSession.mockResolvedValue({ discordId: '111111111111111', nick: 'Ann' })
  liveAccess.mockResolvedValue({ host: true })
  findLiveSessionById.mockResolvedValue({ sessionId: 'evt-1', eventId: 'e1', crewId: 'Ops', channelId: 'chan-1', startedAt, hidden: false })
  startUpdates.mockResolvedValue({ status: 'playing', estSeconds: 90 })
})

describe('POST /api/calls/live/updates', () => {
  it('needs a signed-in member and a valid body', async () => {
    getSession.mockResolvedValue(null)
    expect((await POST(post({ sessionId: 'evt-1' }))).status).toBe(401)
    getSession.mockResolvedValue({ discordId: '111111111111111' })
    expect((await POST(post({}))).status).toBe(400)
    expect(startUpdates).not.toHaveBeenCalled()
  })
  it('rejects a non-JSON body (415) and a cross-origin request (403)', async () => {
    const plain = new Request('http://x/api/calls/live/updates', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })
    expect((await POST(plain)).status).toBe(415)
    expect((await POST(post({ sessionId: 'evt-1' }, { origin: 'https://evil.example', host: 'x' }))).status).toBe(403)
    expect(startUpdates).not.toHaveBeenCalled()
  })
  it('refuses non-hosts', async () => {
    liveAccess.mockResolvedValue({ host: false })
    expect((await POST(post({ sessionId: 'evt-1' }))).status).toBe(403)
    expect(startUpdates).not.toHaveBeenCalled()
  })
  it('says not-live when the call is gone or has no channel', async () => {
    findLiveSessionById.mockResolvedValue(null)
    expect((await POST(post({ sessionId: 'evt-1' }))).status).toBe(409)
    findLiveSessionById.mockResolvedValue({ sessionId: 'evt-1', crewId: 'Ops', channelId: null })
    expect((await POST(post({ sessionId: 'evt-1' }))).status).toBe(409)
    expect(startUpdates).not.toHaveBeenCalled()
  })
  it('starts the updates for the live session with the button trigger', async () => {
    const res = await POST(post({ sessionId: 'evt-1' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, status: 'playing', estSeconds: 90 })
    expect(startUpdates).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'evt-1', eventId: 'e1', channelId: 'chan-1', startedAt, hidden: false }),
      { trigger: 'button', startedBy: '111111111111111' },
    )
  })
  it('reports a queued run as success', async () => {
    startUpdates.mockResolvedValue({ status: 'queued' })
    expect(await (await POST(post({ sessionId: 'evt-1' }))).json()).toEqual({ ok: true, status: 'queued', estSeconds: null })
  })
  it('maps refusal reasons to statuses', async () => {
    for (const [reason, status] of [['disabled', 409], ['cap', 429], ['preview', 409], ['hidden', 409], ['empty', 409], ['busy-elsewhere', 409], ['tts-failed', 502]] as const) {
      startUpdates.mockResolvedValue({ status: 'skipped', reason })
      const res = await POST(post({ sessionId: 'evt-1' }))
      expect(res.status).toBe(status)
      expect((await res.json()).error).toBe(reason)
    }
  })
})
