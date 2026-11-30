// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

const memberFind = vi.fn()
const portraitFindMany = vi.fn()
const portraitFind = vi.fn()
const portraitCreate = vi.fn()
const pfpFind = vi.fn()
vi.mock('@/app/lib/db', () => ({
  prisma: {
    member: { findUnique: (...a: unknown[]) => memberFind(...a) },
    memberPfp: { findUnique: (...a: unknown[]) => pfpFind(...a) },
    mafiaPortrait: { findMany: (...a: unknown[]) => portraitFindMany(...a), findUnique: (...a: unknown[]) => portraitFind(...a), create: (...a: unknown[]) => portraitCreate(...a) },
  },
}))
vi.mock('@/app/lib/settings/toggles', () => ({ toggleEnabled: vi.fn(async () => true) }))
vi.mock('@/app/lib/settings', () => ({ loadSettings: vi.fn(async () => ({ get: () => undefined })) }))
vi.mock('@/app/lib/settings/numbers', () => ({ effectiveInt: (_k: string, _s: unknown, d: number) => d }))
const limit = vi.fn()
vi.mock('@/app/lib/rate-limit', () => ({
  RATE_LIMITS: { 'mafia-portrait-admin': { limit: 40, windowSec: 1 }, 'mafia-portrait-global': { limit: 300, windowSec: 1 } },
  checkKeyedRateLimit: (...a: unknown[]) => limit(...a),
  isUpstashConfigured: () => true,
}))
vi.mock('@/app/lib/sheets/member-repository', () => ({ fetchMemberById: vi.fn(async () => ({ Turtles: 'Leonardo, Raphael', Crews: 'Comms' })) }))
const compose = vi.fn()
vi.mock('@/app/lib/pfp-assets/compose', () => ({ composeMemberPfp: (...a: unknown[]) => compose(...a), fetchImageBytes: vi.fn(async () => Buffer.from([1])) }))
const put = vi.fn()
vi.mock('@vercel/blob', () => ({ put: (...a: unknown[]) => put(...a) }))
const generate = vi.fn()
vi.mock('./generate', () => ({
  generatePortrait: (...a: unknown[]) => generate(...a),
  PortraitUnavailable: class PortraitUnavailable extends Error {},
}))

import { Prisma } from '@prisma/client'
import { drawPortraitForMember, setPortraitAsPfp } from './admin'

beforeEach(() => {
  vi.clearAllMocks()
  process.env.OPENAI_API_KEY = 'k'
  memberFind.mockResolvedValue({ id: '5', name: 'Don Tony 🍕', discordId: 'd5', mergedInto: null })
  portraitFindMany.mockResolvedValue([])
  pfpFind.mockResolvedValue(null)
  limit.mockResolvedValue({ success: true, limit: 40, remaining: 39, reset: 0 })
  generate.mockResolvedValue({ url: 'https://blob/p.webp', model: 'gpt-image-1.5' })
  portraitCreate.mockImplementation(async ({ data }: { data: { url: string } }) => ({ id: 'p1', url: data.url }))
})

describe('drawPortraitForMember', () => {
  it('draws with the member name (no emoji), turtles and crews, and stores an admin-keyed row', async () => {
    const r = await drawPortraitForMember('5')
    expect(generate).toHaveBeenCalledWith({ name: 'Don Tony', turtles: ['Leonardo', 'Raphael'], crews: ['comms'] })
    const data = portraitCreate.mock.calls[0][0].data
    expect(data.cacheKey.endsWith(':m5')).toBe(true)
    expect(data.discordId).toBe('d5')
    expect(r).toMatchObject({ portraitId: 'p1', variant: 0, remainingVariants: 4 })
  })

  it('uses the next free variant', async () => {
    const first = await drawPortraitForMember('5')
    portraitFindMany.mockResolvedValue([{ cacheKey: portraitCreate.mock.calls[0][0].data.cacheKey }])
    const second = await drawPortraitForMember('5')
    expect(first.variant).toBe(0)
    expect(second.variant).toBe(1)
  })

  it('refuses without spending when the admin cap is reached', async () => {
    limit.mockResolvedValueOnce({ success: true, limit: 300, remaining: 299, reset: 0 }).mockResolvedValueOnce({ success: false, limit: 40, remaining: 0, reset: 0 })
    await expect(drawPortraitForMember('5')).rejects.toThrow(/admin draw limit/)
    expect(generate).not.toHaveBeenCalled()
  })

  it('refuses after five portraits for the member', async () => {
    portraitFindMany.mockImplementation(async ({ where }: { where: { cacheKey: { in: string[] } } }) => where.cacheKey.in.map((cacheKey) => ({ cacheKey })))
    await expect(drawPortraitForMember('5')).rejects.toThrow(/Already drew 5/)
    expect(generate).not.toHaveBeenCalled()
  })
})

describe('caps and races', () => {
  it('checks the global cap first, so a global refusal does not burn the admin sub-cap', async () => {
    limit.mockResolvedValueOnce({ success: false, limit: 300, remaining: 0, reset: 0 })
    await expect(drawPortraitForMember('5')).rejects.toThrow(/daily portrait limit/)
    expect(limit).toHaveBeenCalledTimes(1)
    expect(limit.mock.calls[0][0]).toBe('mafia-portrait-global')
  })

  it('a concurrent draw that loses the unique key is a 409, not a 500', async () => {
    portraitCreate.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }))
    await expect(drawPortraitForMember('5')).rejects.toMatchObject({ statusCode: 409 })
  })
})

describe('setPortraitAsPfp', () => {
  it('copies the portrait under pfp-base and composes with no layers', async () => {
    portraitFind.mockResolvedValue({ id: 'p1', cacheKey: 'abc:m5', discordId: 'd5', url: 'https://x.public.blob.vercel-storage.com/mafia-portraits/p.webp' })
    put.mockResolvedValue({ url: 'https://x.public.blob.vercel-storage.com/pfp-base/5/portrait-p1.webp' })
    compose.mockResolvedValue({ composedUrl: 'https://blob/c.webp', layers: [] })
    const r = await setPortraitAsPfp('5', 'p1')
    expect(put.mock.calls[0][0]).toBe('pfp-base/5/portrait-p1.webp')
    expect(compose.mock.calls[0][0]).toMatchObject({ memberId: '5', layers: [], base: { kind: 'upload' } })
    expect(r.composedUrl).toBe('https://blob/c.webp')
  })

  it('409 when the member has their own PFP and replace is not set, and nothing is written', async () => {
    portraitFind.mockResolvedValue({ id: 'p1', cacheKey: 'abc:m5', discordId: 'd5', url: 'https://x.public.blob.vercel-storage.com/a.webp' })
    pfpFind.mockResolvedValue({ composedUrl: 'https://blob/own.webp' })
    await expect(setPortraitAsPfp('5', 'p1')).rejects.toMatchObject({ statusCode: 409 })
    expect(put).not.toHaveBeenCalled()
    expect(compose).not.toHaveBeenCalled()
    put.mockResolvedValue({ url: 'https://x.public.blob.vercel-storage.com/pfp-base/5/portrait-p1.webp' })
    compose.mockResolvedValue({ composedUrl: 'https://blob/c.webp', layers: [] })
    await expect(setPortraitAsPfp('5', 'p1', true)).resolves.toMatchObject({ composedUrl: 'https://blob/c.webp' })
  })

  it("refuses someone else's portrait", async () => {
    portraitFind.mockResolvedValue({ id: 'p1', cacheKey: 'abc:m9', discordId: 'd9', url: 'https://x.public.blob.vercel-storage.com/a.webp' })
    await expect(setPortraitAsPfp('5', 'p1')).rejects.toThrow(/someone else/)
    expect(compose).not.toHaveBeenCalled()
  })
})
