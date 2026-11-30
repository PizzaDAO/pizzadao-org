// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/app/lib/session', () => ({ getSession: vi.fn() }))
vi.mock('@/app/lib/mission-review-access', () => ({ isDreadPizzaRoberts: vi.fn() }))
const draw = vi.fn()
const setPfp = vi.fn()
vi.mock('@/app/lib/mafia-portrait/admin', () => ({
  drawPortraitForMember: (...a: unknown[]) => draw(...a),
  setPortraitAsPfp: (...a: unknown[]) => setPfp(...a),
}))
vi.mock('@/app/lib/mafia-portrait/admin-list', () => ({
  listRecentCalls: vi.fn(async () => [{ id: 'c1', label: 'x' }]),
  listPfpMembers: vi.fn(async () => []),
}))

import { getSession } from '@/app/lib/session'
import { isDreadPizzaRoberts } from '@/app/lib/mission-review-access'
import { ConflictError } from '@/app/lib/errors/api-errors'
import { GET } from './route'
import { POST as DRAW } from './portrait/route'
import { POST as SET } from './set/route'

const m = (f: unknown) => f as ReturnType<typeof vi.fn>
const req = (method: string, body?: unknown) =>
  new Request('https://app.test/api/admin/pfp-members', {
    method,
    headers: { 'content-type': 'application/json', host: 'app.test' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('VERCEL_ENV', 'production')
  m(getSession).mockResolvedValue({ discordId: '400000000000000001' })
  m(isDreadPizzaRoberts).mockResolvedValue(true)
  draw.mockResolvedValue({ portraitId: 'p1', url: 'https://blob/p.webp', variant: 0, remainingVariants: 4 })
  setPfp.mockResolvedValue({ composedUrl: 'https://blob/c.webp' })
})

describe('/api/admin/pfp-members', () => {
  it('403 for non-DPR on every route, and nothing is drawn or set', async () => {
    m(isDreadPizzaRoberts).mockResolvedValue(false)
    expect((await GET(req('GET'))).status).toBe(403)
    expect((await DRAW(req('POST', { memberId: '5' }))).status).toBe(403)
    expect((await SET(req('POST', { memberId: '5', portraitId: 'p1' }))).status).toBe(403)
    expect(draw).not.toHaveBeenCalled()
    expect(setPfp).not.toHaveBeenCalled()
  })

  it('draw: 400 without a member id, 403 off production, 409 when the cap is reached, 200 otherwise', async () => {
    expect((await DRAW(req('POST', {}))).status).toBe(400)
    vi.stubEnv('VERCEL_ENV', 'preview')
    expect((await DRAW(req('POST', { memberId: '5' }))).status).toBe(403)
    expect(draw).not.toHaveBeenCalled()
    vi.stubEnv('VERCEL_ENV', 'production')
    draw.mockRejectedValueOnce(new ConflictError('The daily admin draw limit is used up'))
    expect((await DRAW(req('POST', { memberId: '5' }))).status).toBe(409)
    const ok = await DRAW(req('POST', { memberId: '5' }))
    expect(ok.status).toBe(200)
    expect(await ok.json()).toMatchObject({ portraitId: 'p1' })
    expect(draw).toHaveBeenLastCalledWith('5')
  })

  it('set: 400 on missing ids, 403 off production, 200 on the happy path', async () => {
    expect((await SET(req('POST', { memberId: '5' }))).status).toBe(400)
    vi.stubEnv('VERCEL_ENV', 'preview')
    expect((await SET(req('POST', { memberId: '5', portraitId: 'p1' }))).status).toBe(403)
    vi.stubEnv('VERCEL_ENV', 'production')
    const ok = await SET(req('POST', { memberId: '5', portraitId: 'p1' }))
    expect(ok.status).toBe(200)
    expect(setPfp).toHaveBeenCalledWith('5', 'p1', false)
    await SET(req('POST', { memberId: '5', portraitId: 'p1', replace: true }))
    expect(setPfp).toHaveBeenLastCalledWith('5', 'p1', true)
  })
})
