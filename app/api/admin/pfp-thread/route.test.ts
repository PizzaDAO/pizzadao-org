// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/app/lib/session', () => ({ getSession: vi.fn() }))
vi.mock('@/app/lib/mission-review-access', () => ({ isDreadPizzaRoberts: vi.fn() }))
const memberFind = vi.fn()
const pfpFind = vi.fn()
vi.mock('@/app/lib/db', () => ({ prisma: { member: { findUnique: (...a: unknown[]) => memberFind(...a) }, memberPfp: { findUnique: (...a: unknown[]) => pfpFind(...a) } } }))
const put = vi.fn()
vi.mock('@vercel/blob', () => ({ put: (...a: unknown[]) => put(...a) }))
const compose = vi.fn()
vi.mock('@/app/lib/pfp-assets/compose', () => ({ composeMemberPfp: (...a: unknown[]) => compose(...a) }))
vi.mock('@/app/lib/pfp-thread/image', () => ({
  fetchThreadImage: vi.fn(async () => Buffer.from([1])),
  cropThreadImage: vi.fn(async () => Buffer.from([2])),
}))
vi.mock('@/app/lib/pfp-thread/load', () => ({ loadThreadRows: vi.fn(async () => []) }))

import { getSession } from '@/app/lib/session'
import { isDreadPizzaRoberts } from '@/app/lib/mission-review-access'
import { GET, POST } from './route'

const m = (f: unknown) => f as ReturnType<typeof vi.fn>
const TWEET = '1965145807424020684'
const req = (method: string, body?: unknown) =>
  new Request('https://app.test/api/admin/pfp-thread', {
    method,
    headers: { 'content-type': 'application/json', host: 'app.test' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('VERCEL_ENV', 'production')
  m(getSession).mockResolvedValue({ discordId: '400000000000000001' })
  m(isDreadPizzaRoberts).mockResolvedValue(true)
  memberFind.mockResolvedValue({ id: '5', discordId: 'd5', mergedInto: null })
  pfpFind.mockResolvedValue(null)
  put.mockResolvedValue({ url: 'https://x.public.blob.vercel-storage.com/pfp-base/5/xthread-' + TWEET + '.png' })
  compose.mockResolvedValue({ composedUrl: 'https://blob/c.webp', layers: [] })
})

describe('/api/admin/pfp-thread', () => {
  it('403 for anyone but Dread Pizza Roberts, 401 without a session', async () => {
    m(isDreadPizzaRoberts).mockResolvedValue(false)
    expect((await GET(req('GET'))).status).toBe(403)
    expect((await POST(req('POST', { tweetId: TWEET, memberId: '5' }))).status).toBe(403)
    m(getSession).mockResolvedValue(null)
    expect((await POST(req('POST', { tweetId: TWEET, memberId: '5' }))).status).toBe(401)
    expect(put).not.toHaveBeenCalled()
  })

  it('400 for an unknown tweetId', async () => {
    const res = await POST(req('POST', { tweetId: '123', memberId: '5' }))
    expect(res.status).toBe(400)
    expect(put).not.toHaveBeenCalled()
  })

  it('409 when the member has their own PFP and replace is not ticked', async () => {
    pfpFind.mockResolvedValue({ composedUrl: 'https://blob/own.webp', baseUrl: 'https://blob/pfp-base/5/upload.png' })
    const res = await POST(req('POST', { tweetId: TWEET, memberId: '5' }))
    expect(res.status).toBe(409)
    expect(put).not.toHaveBeenCalled()
    expect(compose).not.toHaveBeenCalled()
  })

  it('403 off production: previews share the production database', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    const res = await POST(req('POST', { tweetId: TWEET, memberId: '5' }))
    expect(res.status).toBe(403)
    expect(put).not.toHaveBeenCalled()
  })

  it('happy path: puts the cropped image under pfp-base and composes with no layers', async () => {
    const res = await POST(req('POST', { tweetId: TWEET, memberId: '5', crop: 'below-title' }))
    expect(res.status).toBe(200)
    expect(put.mock.calls[0][0]).toBe(`pfp-base/5/xthread-${TWEET}.png`)
    expect(put.mock.calls[0][2]).toMatchObject({ allowOverwrite: true, addRandomSuffix: false })
    expect(compose).toHaveBeenCalledTimes(1)
    expect(compose.mock.calls[0][0]).toMatchObject({ memberId: '5', discordId: 'd5', layers: [], base: { kind: 'upload' } })
  })

  it('replace overrides the guard, and a member without a discordId still works', async () => {
    pfpFind.mockResolvedValue({ composedUrl: 'https://blob/own.webp', baseUrl: 'https://blob/pfp-base/5/upload.png' })
    memberFind.mockResolvedValue({ id: '5', discordId: null, mergedInto: null })
    const res = await POST(req('POST', { tweetId: TWEET, memberId: '5', replace: true }))
    expect(res.status).toBe(200)
    expect(compose.mock.calls[0][0].discordId).toBe('')
  })

  it('re-running the same image needs no replace (idempotent)', async () => {
    pfpFind.mockResolvedValue({ composedUrl: 'https://blob/c.webp', baseUrl: `https://blob/pfp-base/5/xthread-${TWEET}.png`, layers: [] })
    expect((await POST(req('POST', { tweetId: TWEET, memberId: '5' }))).status).toBe(200)
  })

  it('the same image with layers on top needs Replace, like any own PFP', async () => {
    pfpFind.mockResolvedValue({ composedUrl: 'https://blob/c.webp', baseUrl: `https://blob/pfp-base/5/xthread-${TWEET}.png`, layers: [{ assetId: 1 }] })
    expect((await POST(req('POST', { tweetId: TWEET, memberId: '5' }))).status).toBe(409)
    expect((await POST(req('POST', { tweetId: TWEET, memberId: '5', replace: true }))).status).toBe(200)
  })

  it('refuses rows whose image shows a weapon, even with replace', async () => {
    for (const tweetId of ['1965145109126881406', '1965165738714693882', '1975648495395578228']) {
      const res = await POST(req('POST', { tweetId, memberId: '5', replace: true }))
      expect(res.status).toBe(400)
    }
    expect(put).not.toHaveBeenCalled()
    expect(compose).not.toHaveBeenCalled()
  })

  it('404 for a missing or merged member', async () => {
    memberFind.mockResolvedValue({ id: '5', discordId: null, mergedInto: '9' })
    expect((await POST(req('POST', { tweetId: TWEET, memberId: '5' }))).status).toBe(404)
  })
})
