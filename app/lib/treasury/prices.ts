/**
 * Prices from DefiLlama (free, no key): https://coins.llama.fi/prices/current/{chain:token,...}.
 * A token with no price, or a price older than 24 hours, comes back missing: the page then shows the amount
 * with "no price" and leaves it out of the total. Stablecoins are not pinned to $1, so a depeg shows.
 * `fetch` is injectable; tests never touch the network.
 */
export const PRICE_SOURCE = 'DefiLlama'
export const PRICE_TIMEOUT_MS = 8_000
export const MAX_IDS_PER_REQUEST = 40
export const MAX_PRICE_AGE_SECONDS = 24 * 60 * 60

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>

/** DefiLlama id -> USD price. Ids with no usable price are absent. */
export type PriceMap = Record<string, number>

export async function fetchPrices(
  ids: ReadonlyArray<string>,
  opts: { fetch?: FetchLike; now?: number; times?: Record<string, number> } = {},
): Promise<PriceMap> {
  const doFetch: FetchLike = opts.fetch ?? ((url, init) => fetch(url, { ...init, cache: 'no-store' }))
  const nowSec = Math.floor((opts.now ?? Date.now()) / 1000)
  const unique = [...new Set(ids)]
  const out: PriceMap = {}
  for (let i = 0; i < unique.length; i += MAX_IDS_PER_REQUEST) {
    const batch = unique.slice(i, i + MAX_IDS_PER_REQUEST)
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), PRICE_TIMEOUT_MS)
    try {
      const res = await doFetch(`https://coins.llama.fi/prices/current/${batch.map(encodeURIComponent).join(',')}`, { signal: ctl.signal })
      if (!res.ok) throw new Error('price request failed')
      const body = (await res.json()) as { coins?: Record<string, { price?: unknown; timestamp?: unknown }> }
      for (const [id, c] of Object.entries(body.coins ?? {})) {
        const price = c?.price
        const ts = c?.timestamp
        if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) continue
        if (typeof ts === 'number' && nowSec - ts > MAX_PRICE_AGE_SECONDS) continue
        out[id] = price
        // DefiLlama's own timestamp (epoch seconds), when it gave one.
        if (opts.times && typeof ts === 'number') opts.times[id] = ts
      }
    } finally {
      clearTimeout(timer)
    }
  }
  return out
}
