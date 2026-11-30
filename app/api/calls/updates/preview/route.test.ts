// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db', () => ({ prisma: {} }))
const getSession = vi.fn()
vi.mock('@/app/lib/session', () => ({ getSession: () => getSession() }))
const isAdmin = vi.fn()
vi.mock('@/app/lib/auth-guards', () => ({ isAdminDiscordId: (...a: unknown[]) => isAdmin(...a) }))
vi.mock('@/app/lib/settings', () => ({ loadSettings: vi.fn(async () => ({ get: (k: string) => (k === 'calls.updatesVoice' ? 'ash' : '') })) }))
const mayRun = vi.fn()
vi.mock('@/app/lib/call-updates/command', () => ({ mayRun: (...a: unknown[]) => mayRun(...a) }))
const findLive = vi.fn()
vi.mock('@/app/lib/calls/live-state', () => ({ findLiveSessionById: (...a: unknown[]) => findLive(...a) }))
const eventStart = vi.fn()
const build = vi.fn()
vi.mock('@/app/lib/call-updates/sources', () => ({ buildCrewScript: (...a: unknown[]) => build(...a), scheduledStartFor: (...a: unknown[]) => eventStart(...a) }))
const exists = vi.fn()
const sign = vi.fn()
const synth = vi.fn()
vi.mock('@/app/lib/calls/r2', () => ({
  objectExists: (...a: unknown[]) => exists(...a),
  signedAudioUrl: (...a: unknown[]) => sign(...a),
  putCallUpdatesObject: vi.fn(),
  SIGNED_URL_TTL_SEC: 900,
}))
vi.mock('openai', () => ({ default: class {} }))

import { GET } from './route'

const get = (qs: string) => new Request(`http://x/api/calls/updates/preview?${qs}`)
const SCRIPT = { kind: 'script', crewId: 'ops', crewLabel: 'Ops Crew', hash: 'h', estSeconds: 20, dropped: ['events'], text: 'Hi.\n\nBye.', sections: [{ key: 'intro', lines: ['Hi.'] }, { key: 'outro', lines: ['Bye.'] }] }

beforeEach(() => {
  vi.clearAllMocks()
  getSession.mockResolvedValue({ discordId: '111111111111111' })
  isAdmin.mockResolvedValue(false)
  mayRun.mockResolvedValue(true)
  build.mockResolvedValue(SCRIPT)
  exists.mockResolvedValue(false)
  sign.mockImplementation(async (k: string) => `https://r2.example/${k}`)
  vi.stubGlobal('fetch', synth)
})

describe('GET /api/calls/updates/preview', () => {
  it('needs a signed-in member and a crew', async () => {
    getSession.mockResolvedValue(null)
    expect((await GET(get('crew=ops'))).status).toBe(401)
    getSession.mockResolvedValue({ discordId: '1' })
    expect((await GET(get(''))).status).toBe(400)
  })

  it('refuses anyone mayRun refuses; passes the admin flag through', async () => {
    mayRun.mockResolvedValue(false)
    expect((await GET(get('crew=ops'))).status).toBe(403)
    expect(build).not.toHaveBeenCalled()
    mayRun.mockResolvedValue(true)
    isAdmin.mockResolvedValue(true)
    await GET(get('crew=Ops'))
    expect(mayRun).toHaveBeenLastCalledWith('script', { discordId: '111111111111111', admin: true }, 'ops', expect.anything())
  })

  it('returns the text and readiness; nothing cached means no audio links, and never any synthesis', async () => {
    const res = await GET(get('crew=ops&day=2026-11-30'))
    const body = await res.json()
    expect(body).toMatchObject({ kind: 'script', text: 'Hi.\n\nBye.', estSeconds: 20, dropped: ['events'], ready: 0, total: 2, audio: [] })
    expect(build).toHaveBeenCalledWith('ops', expect.anything(), undefined, { seed: 'ops:2026-11-30' })
    expect(synth).not.toHaveBeenCalled()
  })

  it('for a live call, keys on the scheduled event start (a late start across midnight UTC keeps the event day)', async () => {
    findLive.mockResolvedValue({ eventId: '123456789012345678', startedAt: new Date('2026-12-01T00:04:00Z') })
    eventStart.mockResolvedValue(new Date('2026-11-30T23:55:00Z'))
    const body = await (await GET(get('crew=ops&session=s1&day=2026-12-01'))).json()
    expect(build).toHaveBeenCalledWith('ops', expect.anything(), undefined, { seed: 'ops:2026-11-30' })
    expect(body.kind).toBe('script')
    // an event that is not near the call is ignored: the call's own start counts
    eventStart.mockResolvedValue(new Date('2026-11-23T23:55:00Z'))
    await GET(get('crew=ops&session=s1'))
    expect(build).toHaveBeenLastCalledWith('ops', expect.anything(), undefined, { seed: 'ops:2026-12-01' })
  })

  it('links only the clips that are cached', async () => {
    let n = 0
    exists.mockImplementation(async () => n++ === 0)
    const body = await (await GET(get('crew=ops&day=2026-11-30'))).json()
    expect(body.ready).toBe(1)
    expect(body.audio).toHaveLength(1)
    expect(body.audio[0].url).toContain('call-updates/2026-11-30/')
  })

  it('reports a crew with nothing to read', async () => {
    build.mockResolvedValue({ kind: 'none', reason: 'excluded' })
    expect(await (await GET(get('crew=ops'))).json()).toEqual({ kind: 'none', reason: 'excluded' })
  })
})
