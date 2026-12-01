import { describe, expect, it, vi } from 'vitest'
import { fetchPrices, MAX_IDS_PER_REQUEST } from './prices'

const res = (coins: object, ok = true) => ({ ok, json: async () => ({ coins }) })
const NOW = 1_800_000_000_000

describe('fetchPrices', () => {
  it('returns prices, dropping missing, bad and stale ones', async () => {
    const f = vi.fn(async () =>
      res({
        'a:1': { price: 2.5, timestamp: NOW / 1000 - 60 },
        'a:2': { price: 'x', timestamp: NOW / 1000 },
        'a:3': { price: 9, timestamp: NOW / 1000 - 25 * 3600 },
        'a:4': { price: -1, timestamp: NOW / 1000 },
      }),
    )
    const p = await fetchPrices(['a:1', 'a:2', 'a:3', 'a:4', 'a:5'], { fetch: f, now: NOW })
    expect(p).toEqual({ 'a:1': 2.5 })
  })

  it('batches ids, dedupes, and calls nothing for an empty list', async () => {
    const f = vi.fn(async () => res({}))
    await fetchPrices([], { fetch: f })
    expect(f).not.toHaveBeenCalled()
    const ids = Array.from({ length: MAX_IDS_PER_REQUEST + 5 }, (_, i) => `c:0x${i}`)
    await fetchPrices([...ids, ...ids], { fetch: f })
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('throws on a failed response so the caller can fall back', async () => {
    await expect(fetchPrices(['a:1'], { fetch: async () => res({}, false) })).rejects.toThrow()
  })
})
