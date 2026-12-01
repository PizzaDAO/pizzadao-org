// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getTreasurySnapshot, configHash, type SnapshotDeps } from './snapshot'
import { builtInTokens } from './tokens'
import { fakeClientFactory, memoryCache } from './testing'
import { parseWallets } from './config'

const MAIN = '0xBA5E28a2D1C8cF67Ac9E0dfc850DC8b7b21A4DE2' as const
const OPS = '0x8A14d56bbb30f0aaCBFae81F66CC651E92e90420' as const
const OWNER = '0x7d2e0000000000000000000000000000000000aa'
const USDC_BASE = builtInTokens('base').find((t) => t.symbol === 'USDC')!.address
const ETH = BigInt('1000000000000000000')

const wallets = parseWallets(`Main | ${MAIN} | ethereum,polygon | note\nOps | ${OPS} | base`).items
const config = { wallets, extraTokens: [], minUsd: 1, cacheMinutes: 30 }

const prices = vi.fn(async (ids: ReadonlyArray<string>) => {
  const all: Record<string, number> = { 'coingecko:ethereum': 2000, 'coingecko:polygon-ecosystem-token': 0.1, [`base:${USDC_BASE}`]: 1 }
  return Object.fromEntries(ids.filter((i) => i in all).map((i) => [i, all[i]]))
})

const clients = fakeClientFactory({
  ethereum: { wallets: { [MAIN]: { native: ETH, safe: { threshold: 4, owners: [OWNER, OWNER, OWNER, OWNER, OWNER, OWNER, OWNER] } } } },
  polygon: { wallets: { [MAIN]: { native: BigInt('50000000000000000000') } } },
  base: { wallets: { [OPS]: { native: BigInt(0), tokens: { [USDC_BASE]: BigInt(311_870_000) } } } },
})

const deps = (over: Partial<SnapshotDeps> = {}): SnapshotDeps => ({ config, clientFactory: clients, fetchPrices: prices, cache: memoryCache(), now: () => Date.UTC(2026, 10, 30, 12, 0), ...over })

afterEach(() => vi.clearAllMocks())

describe('getTreasurySnapshot', () => {
  it('totals by wallet, chain and asset, shows Safe N of M, and caches the snapshot', async () => {
    const cache = memoryCache()
    const s = (await getTreasurySnapshot(deps({ cache })))!
    expect(s.totalUsd).toBe(2000 + 5 + 311.87)
    expect(s.asOf).toBe('2026-11-30T12:00:00.000Z')
    expect(s.priceSource).toBe('DefiLlama')
    expect(s.partial).toBe(false)
    const main = s.wallets[0]
    expect(main.usd).toBe(2005)
    expect(main.chains.map((c) => [c.chain, c.safe?.threshold, c.safe?.owners])).toEqual([
      ['ethereum', 4, 7],
      ['polygon', undefined, undefined],
    ])
    expect(main.chains[0].safe?.appUrl).toBe(`https://app.safe.global/home?safe=eth:${MAIN}`)
    expect(s.assets.map((a) => a.symbol)).toEqual(['ETH', 'USDC', 'POL'])
    // Second call is served from the cache: no new reads.
    await getTreasurySnapshot(deps({ cache }))
    expect(prices).toHaveBeenCalledTimes(1)
    const keys = [...cache.store.keys()]
    expect(keys).toContain(`treasury:snapshot:v1:${configHash(config)}`)
    expect(cache.store.get('treasury:lastgood:v1')?.ttl).toBe(0)
    expect(cache.store.get(`treasury:snapshot:v1:${configHash(config)}`)?.ttl).toBe(1800)
  })

  it('hides dust, and keeps an unpriced token listed but out of the total', async () => {
    const dust = await getTreasurySnapshot(deps({ config: { ...config, minUsd: 10 }, cache: memoryCache() }))
    expect(dust!.wallets[0].chains.find((c) => c.chain === 'polygon')!.holdings).toEqual([]) // $5 < $10
    const noPoly = await getTreasurySnapshot(
      deps({ cache: memoryCache(), fetchPrices: async (ids) => Object.fromEntries(ids.filter((i) => i !== 'coingecko:polygon-ecosystem-token').map((i) => [i, i.startsWith('coingecko:eth') ? 2000 : 1])) }),
    )
    const pol = noPoly!.wallets[0].chains.find((c) => c.chain === 'polygon')!.holdings[0]
    expect(pol).toMatchObject({ symbol: 'POL', usd: null, priceUsd: null })
    expect(noPoly!.unpricedCount).toBe(1)
    expect(noPoly!.totalUsd).toBe(2311.87)
  })

  it('a failing chain falls back to last-good figures, marked stale', async () => {
    const cache = memoryCache()
    await getTreasurySnapshot(deps({ cache }))
    cache.store.delete(`treasury:snapshot:v1:${configHash(config)}`)
    const down = fakeClientFactory({
      ethereum: { wallets: {}, throws: true },
      polygon: { wallets: { [MAIN]: { native: BigInt('50000000000000000000') } } },
      base: { wallets: { [OPS]: { tokens: { [USDC_BASE]: BigInt(311_870_000) } } } },
    })
    const s = (await getTreasurySnapshot(deps({ cache, clientFactory: down, now: () => Date.UTC(2026, 10, 30, 13, 0) })))!
    const eth = s.wallets[0].chains.find((c) => c.chain === 'ethereum')!
    expect(eth.stale).toBe(true)
    expect(eth.asOf).toBe('2026-11-30T12:00:00.000Z')
    expect(eth.usd).toBe(2000)
    expect(s.partial).toBe(true)
  })

  it('uses earlier prices when the price call fails, and flags it', async () => {
    const cache = memoryCache()
    await getTreasurySnapshot(deps({ cache }))
    cache.store.delete(`treasury:snapshot:v1:${configHash(config)}`)
    const s = (await getTreasurySnapshot(deps({ cache, fetchPrices: async () => { throw new Error('llama down') } })))!
    expect(s.pricesStale).toBe(true)
    expect(s.totalUsd).toBe(2316.87)
  })

  it('is null (never $0) when everything failed and nothing was ever good', async () => {
    const cache = memoryCache()
    const dead = fakeClientFactory({ ethereum: { wallets: {}, throws: true }, polygon: { wallets: {}, throws: true }, base: { wallets: {}, throws: true } })
    expect(await getTreasurySnapshot(deps({ cache, clientFactory: dead }))).toBeNull()
    expect(cache.store.size).toBe(0)
  })

  it('has no total (not $0) when holdings exist but nothing can be priced', async () => {
    const s = await getTreasurySnapshot(deps({ cache: memoryCache(), fetchPrices: async () => ({}) }))
    expect(s!.totalUsd).toBeNull()
  })

  it('is null for an empty wallet list', async () => {
    expect(await getTreasurySnapshot(deps({ config: { ...config, wallets: [] } }))).toBeNull()
  })

  it('never exposes the API key, RPC URLs or Safe owner addresses', async () => {
    vi.stubEnv('ALCHEMY_API_KEY', 'SECRET-ALCHEMY-KEY-123')
    const s = await getTreasurySnapshot(deps({ cache: memoryCache() }))
    const json = JSON.stringify(s)
    vi.unstubAllEnvs()
    expect(json).not.toContain('SECRET-ALCHEMY-KEY-123')
    expect(json).not.toMatch(/alchemy|g\.alchemy|rpc|publicnode/i)
    expect(json).not.toContain(OWNER)
    expect(json).not.toContain('0x7d2e')
    expect(json).not.toMatch(/owners":\[/)
  })
})

describe('resilience', () => {
  it('a hung cache does not hang the render', async () => {
    vi.useFakeTimers()
    const hung = { get: () => new Promise<never>(() => undefined), set: () => new Promise<never>(() => undefined) }
    const p = getTreasurySnapshot(deps({ cache: hung }))
    await vi.advanceTimersByTimeAsync(10_000)
    const s = await p
    vi.useRealTimers()
    expect(s?.totalUsd).toBe(2316.87)
  })

  it('on a build timeout, shows last-good figures all marked stale', async () => {
    const cache = memoryCache()
    await getTreasurySnapshot(deps({ cache }))
    cache.store.delete(`treasury:snapshot:v1:${configHash(config)}`)
    vi.useFakeTimers()
    const hungClients = () => ({ multicall: () => new Promise<never>(() => undefined) })
    const p = getTreasurySnapshot(deps({ cache, clientFactory: hungClients as never, fetchPrices: () => new Promise<never>(() => undefined) }))
    await vi.advanceTimersByTimeAsync(30_000)
    const s = (await p)!
    vi.useRealTimers()
    expect(s.pricesStale).toBe(true)
    expect(s.totalUsd).toBe(2316.87)
    expect(s.wallets.flatMap((w) => w.chains).every((c) => c.stale)).toBe(true)
  })

  it('null on a build timeout with no last-good data', async () => {
    vi.useFakeTimers()
    const hungClients = () => ({ multicall: () => new Promise<never>(() => undefined) })
    const p = getTreasurySnapshot(deps({ cache: memoryCache(), clientFactory: hungClients as never }))
    await vi.advanceTimersByTimeAsync(30_000)
    const s = await p
    vi.useRealTimers()
    expect(s).toBeNull()
  })

  it('fills a price the service omitted from the earlier prices and flags it', async () => {
    const cache = memoryCache()
    await getTreasurySnapshot(deps({ cache }))
    cache.store.delete(`treasury:snapshot:v1:${configHash(config)}`)
    const s = (await getTreasurySnapshot(deps({ cache, fetchPrices: async (ids) => Object.fromEntries(ids.filter((i) => i !== 'coingecko:polygon-ecosystem-token').map((i) => [i, i.startsWith('coingecko:eth') ? 2000 : 1])) })))!
    expect(s.pricesStale).toBe(true)
    expect(s.pricesAsOf).toBe('2026-11-30T12:00:00.000Z')
    expect(s.totalUsd).toBe(2316.87)
  })

  it('flags an asset whose amount is partly unpriced, and counts hidden dust', async () => {
    const USDC_POLY = builtInTokens('polygon').find((t) => t.symbol === 'USDC')!.address
    const cfg = { ...config, wallets: parseWallets(`A | ${MAIN} | base,polygon,ethereum`).items }
    const cl = fakeClientFactory({
      base: { wallets: { [MAIN]: { tokens: { [USDC_BASE]: BigInt(10_000_000) } } } },
      polygon: { wallets: { [MAIN]: { tokens: { [USDC_POLY]: BigInt(5_000_000) } } } },
      ethereum: { wallets: { [MAIN]: { native: BigInt('100000000000000') } } }, // 0.0001 ETH = $0.20 (dust)
    })
    const s = (await getTreasurySnapshot(deps({ config: cfg, clientFactory: cl, cache: memoryCache() })))!
    const usdc = s.assets.find((a) => a.symbol === 'USDC')!
    expect(usdc.partlyUnpriced).toBe(true)
    expect(usdc.usd).toBe(10)
    const eth = s.wallets[0].chains.find((c) => c.chain === 'ethereum')!
    expect(eth.holdings).toEqual([])
    expect(eth.hiddenDust).toBe(1)
  })

  const T0 = Date.UTC(2026, 10, 30, 12, 0)
  const H = 3600_000
  const noPol = async (ids: ReadonlyArray<string>) =>
    Object.fromEntries(ids.filter((i) => i !== 'coingecko:polygon-ecosystem-token').map((i) => [i, i.startsWith('coingecko:eth') ? 2000 : 1]))
  const clearSnap = (cache: ReturnType<typeof memoryCache>) => cache.store.delete(`treasury:snapshot:v1:${configHash(config)}`)

  it('reuses an earlier price only while it is under 24 h old, and never re-stamps it', async () => {
    const cache = memoryCache()
    await getTreasurySnapshot(deps({ cache, now: () => T0 }))
    clearSnap(cache)
    const young = (await getTreasurySnapshot(deps({ cache, fetchPrices: noPol, now: () => T0 + 23 * H })))!
    expect(young.totalUsd).toBe(2316.87)
    expect(young.pricesStale).toBe(true)
    expect(young.pricesAsOf).toBe(new Date(T0).toISOString())
    const stored = cache.store.get('treasury:lastgood:v1')!.value as { prices: Record<string, { at: string }> }
    expect(stored.prices['coingecko:polygon-ecosystem-token'].at).toBe(new Date(T0).toISOString())
    expect(stored.prices['coingecko:ethereum'].at).toBe(new Date(T0 + 23 * H).toISOString())
    clearSnap(cache)
    const old = (await getTreasurySnapshot(deps({ cache, fetchPrices: noPol, now: () => T0 + 25 * H })))!
    expect(old.wallets[0].chains.find((c) => c.chain === 'polygon')!.holdings[0].usd).toBeNull()
  })

  it('does not reuse earlier prices older than 24 h when the whole price call fails', async () => {
    const cache = memoryCache()
    await getTreasurySnapshot(deps({ cache, now: () => T0 }))
    clearSnap(cache)
    const fail = async () => {
      throw new Error('down')
    }
    const ok = (await getTreasurySnapshot(deps({ cache, fetchPrices: fail, now: () => T0 + 2 * H })))!
    expect(ok.totalUsd).toBe(2316.87)
    clearSnap(cache)
    const old = (await getTreasurySnapshot(deps({ cache, fetchPrices: fail, now: () => T0 + 30 * H })))!
    expect(old.totalUsd).toBeNull()
    expect(old.pricesStale).toBe(true)
  })

  it('never reuses an old-shape last-good price (a plain number has no time)', async () => {
    const cache = memoryCache()
    await getTreasurySnapshot(deps({ cache, now: () => T0 }))
    const lg = cache.store.get('treasury:lastgood:v1')!.value as { prices: Record<string, unknown> }
    for (const id of Object.keys(lg.prices)) lg.prices[id] = (lg.prices[id] as { usd: number }).usd
    clearSnap(cache)
    const s = (await getTreasurySnapshot(deps({ cache, fetchPrices: noPol, now: () => T0 + H })))!
    expect(s.wallets[0].chains.find((c) => c.chain === 'polygon')!.holdings[0].usd).toBeNull()
  })

  it('caches a clean snapshot for the configured time, a stale or partial one for at most 5 minutes', async () => {
    const clean = memoryCache()
    await getTreasurySnapshot(deps({ cache: clean }))
    expect(clean.store.get(`treasury:snapshot:v1:${configHash(config)}`)?.ttl).toBe(1800)
    const stale = memoryCache()
    await getTreasurySnapshot(deps({ cache: stale, fetchPrices: noPol }))
    expect(stale.store.get(`treasury:snapshot:v1:${configHash(config)}`)?.ttl).toBe(300)
  })
})
