import { describe, it, expect } from 'vitest'
import { matchEntry, normalizeName, normalizeHandle, type MatchData } from './match'
import { THREAD_MANIFEST } from './manifest'
import { cropThreadImage, fetchThreadImage, isThreadImageUrl } from './image'
import sharp from 'sharp'

const data = (o: Partial<MatchData> = {}): MatchData => ({ members: [], xAccounts: [], socials: [], ...o })

describe('normalizeName', () => {
  it('drops emoji, accents, case, jr and aka', () => {
    expect(normalizeName('Saucy Saucier 🥫')).toBe('saucy saucier')
    expect(normalizeName('Jalapeño Pesci')).toBe('jalapeno pesci')
    expect(normalizeName('Pineapple Liotta Jr.')).toBe('pineapple liotta')
    expect(normalizeName('Don  Menta-Jengibre')).toBe('don menta jengibre')
    expect(normalizeName("Don O'Malley")).toBe('don omalley')
  })
  it('normalizes handles', () => {
    expect(normalizeHandle('@LoBo_301')).toBe('lobo_301')
    expect(normalizeHandle('https://x.com/RothmanSandy?s=1')).toBe('rothmansandy')
  })
})

describe('matchEntry', () => {
  const entry = { name: 'Saucy Saucier', handle: 'RothmanSandy' }
  const members = [
    { id: '1', name: 'Saucy Saucier 🥫', discordId: 'd1' },
    { id: '2', name: 'Someone Else', discordId: 'd2' },
    { id: '3', name: 'Another', discordId: null },
  ]

  it('prefers a linked X account over a social handle over the name, and dedupes', () => {
    const r = matchEntry(
      entry,
      data({
        members,
        xAccounts: [{ xUsername: 'rothmansandy', discordId: 'd2', memberId: null }],
        socials: [{ memberId: '3', handle: '@RothmanSandy' }],
      }),
    )
    expect(r.map((c) => [c.memberId, c.how])).toEqual([
      ['2', 'x'],
      ['3', 'social'],
      ['1', 'name'],
    ])
  })

  it('matches by name alone, ignoring emoji and case', () => {
    const r = matchEntry(entry, data({ members }))
    expect(r).toEqual([{ memberId: '1', name: 'Saucy Saucier 🥫', discordId: 'd1', how: 'name' }])
  })

  it('never returns merged members: the caller passes live members only, so an X link to a missing member finds nothing', () => {
    const r = matchEntry(entry, data({ members: [members[1]], xAccounts: [{ xUsername: 'RothmanSandy', discordId: 'gone', memberId: '99' }] }))
    expect(r).toEqual([])
  })

  it('offers fuzzy suggestions only when nothing else hits', () => {
    const r = matchEntry({ name: 'Don Snausages', handle: 'nobody' }, data({ members: [{ id: '5', name: 'Snausages McGee', discordId: null }, { id: '6', name: 'Unrelated', discordId: null }] }))
    expect(r.map((c) => [c.memberId, c.how])).toEqual([['5', 'fuzzy']])
  })
})

describe('thread manifest and image helpers', () => {
  it('has 24 unique rows', () => {
    expect(THREAD_MANIFEST).toHaveLength(24)
    expect(new Set(THREAD_MANIFEST.map((t) => t.tweetId)).size).toBe(24)
  })
  it('marks exactly the weapon images as redraw', () => {
    expect(THREAD_MANIFEST.filter((t) => t.redraw).map((t) => t.name).sort()).toEqual(['Enforcer Sardines Bufalino', 'Jalapeño Pesci', 'Queso De Palma'])
  })
  it('allows pbs.twimg.com only', () => {
    expect(isThreadImageUrl('https://pbs.twimg.com/media/x.jpg?name=orig')).toBe(true)
    expect(isThreadImageUrl('http://pbs.twimg.com/media/x.jpg')).toBe(false)
    expect(isThreadImageUrl('https://pbs.twimg.com.evil.com/x.jpg')).toBe(false)
    expect(isThreadImageUrl('https://evil.com/pbs.twimg.com/x.jpg')).toBe(false)
  })
  it('crops a 2:3 poster to a 1024 square at the chosen anchor', async () => {
    const poster = await sharp({ create: { width: 400, height: 600, channels: 3, background: '#ff0000' } })
      .composite([{ input: await sharp({ create: { width: 400, height: 200, channels: 3, background: '#0000ff' } }).png().toBuffer(), left: 0, top: 400 }])
      .png()
      .toBuffer()
    const px = async (crop: 'top' | 'bottom') => {
      const { data: d, info } = await sharp(await cropThreadImage(poster, crop)).raw().toBuffer({ resolveWithObject: true })
      expect([info.width, info.height]).toEqual([1024, 1024])
      return [d[(1000 * 1024 + 512) * info.channels], d[(1000 * 1024 + 512) * info.channels + 2]]
    }
    expect((await px('top'))[0]).toBeGreaterThan(200) // red near the bottom of a top-anchored square
    expect((await px('bottom'))[1]).toBeGreaterThan(200) // blue strip is in view
  })
})

describe('fetchThreadImage size cap', () => {
  const stream = (chunks: Uint8Array[]) =>
    new Response(new ReadableStream({ start(c) { chunks.forEach((x) => c.enqueue(x)); c.close() } }), { status: 200 })
  it('refuses a body over 10 MB even without a content-length', async () => {
    const big = new Uint8Array(6 * 1024 * 1024).fill(1)
    await expect(fetchThreadImage('https://pbs.twimg.com/media/x.jpg', (async () => stream([big, big])) as unknown as typeof fetch)).rejects.toThrow(/too large/)
  })
  it('returns a small image', async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).png().toBuffer()
    const out = await fetchThreadImage('https://pbs.twimg.com/media/x.jpg', (async () => stream([new Uint8Array(png)])) as unknown as typeof fetch)
    expect(out.length).toBe(png.length)
  })
})
