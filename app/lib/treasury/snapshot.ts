/**
 * The treasury snapshot (plans/artichoke-82046.md): balances (balances.ts) plus prices (prices.ts) combined
 * into totals by wallet and by asset, with a cache and a last-good fallback.
 *
 * - snapshot cached in KV under treasury:snapshot:v1:<configHash> for treasury.cacheMinutes;
 * - treasury:lastgood:v1 (no expiry) always holds the latest successful reads, per wallet and chain;
 * - a chain that fails (or answers incompletely) shows its last good figures, marked stale with their own
 *   "as of"; with none, it is listed as unavailable. If nothing at all could be read the result is null and
 *   the page says so: it never shows a fake $0.
 * - the snapshot never carries RPC URLs, API keys or Safe owner addresses (only "N of M").
 */
import { createHash } from 'node:crypto'
import { formatUnits } from 'viem'
import { cacheGet, cacheSet } from '@/app/api/lib/cache'
import { loadSettings } from '@/app/lib/settings'
import { resolveToggle } from '@/app/lib/settings/toggles'
import { defaultClientFactory, readChain, readTokenMeta, type ClientFactory, type RawHolding, type WalletChainData } from './balances'
import { CHAIN_KEYS, CHAINS, type ChainKey } from './chains'
import { parseExtraTokens, parseWallets, type ExtraToken, type TreasuryConfig, type WalletConfig } from './config'
import { fetchPrices, MAX_PRICE_AGE_SECONDS, PRICE_SOURCE, type PriceMap } from './prices'
import { builtInTokens, type TokenDef } from './tokens'

export const CHAIN_BUDGET_MS = 8_000
export const BUILD_BUDGET_MS = 20_000
const LASTGOOD_KEY = 'treasury:lastgood:v1'

export interface SnapshotHolding {
  symbol: string
  token: string | null
  /** Decimal amount, at most 6 decimals. */
  amount: string
  priceUsd: number | null
  /** null while unpriced. */
  usd: number | null
}

export interface SnapshotChain {
  chain: ChainKey
  label: string
  explorerUrl: string
  safe: { threshold: number; owners: number; appUrl: string } | null
  usd: number
  holdings: SnapshotHolding[]
  /** Holdings hidden because they are below the dust line. */
  hiddenDust: number
  /** True when these are last-good figures from `asOf` because a fresh read failed. */
  stale: boolean
  asOf: string
}

export interface SnapshotWallet {
  label: string
  address: string
  note: string
  usd: number
  chains: SnapshotChain[]
  /** Configured chains with neither a fresh nor a last-good read. */
  unavailableChains: ChainKey[]
}

export interface SnapshotAsset {
  symbol: string
  amount: string
  /** Sum of the priced part; null while nothing is priced. */
  usd: number | null
  /** True when some of the amount has no price, so `usd` covers only part of it. */
  partlyUnpriced: boolean
  parts: Array<{ chain: ChainKey; label: string; amount: string }>
}

export interface TreasurySnapshot {
  asOf: string
  priceSource: string
  /** True when prices come from an earlier snapshot because the price call failed. */
  pricesStale: boolean
  /** When the prices in use were fetched (null if unknown). */
  pricesAsOf: string | null
  /** Sum of priced holdings above the dust line. null when holdings exist but none could be priced. */
  totalUsd: number | null
  unpricedCount: number
  wallets: SnapshotWallet[]
  assets: SnapshotAsset[]
  /** True when any chain is stale or unavailable. */
  partial: boolean
}

interface LastGood {
  chains: Record<string, { asOf: string; data: WalletChainData }>
  /** Per price: when it was fetched or quoted. An old-shape plain number has no time and is never reused. */
  prices: Record<string, { usd: number; at: string } | number>
  pricesAsOf: string | null
}

/** The last-good prices that are young enough to reuse (restricted to `ids` when given), and the oldest `at` among them. */
function reusablePrices(stored: LastGood['prices'], ids: Iterable<string> | null, nowMs: number): { prices: PriceMap; oldestAt: string | null } {
  const prices: PriceMap = {}
  let oldest: number | null = null
  for (const id of ids ?? Object.keys(stored)) {
    const p = stored[id]
    if (!p || typeof p !== 'object') continue
    const at = Date.parse(p.at)
    if (!Number.isFinite(at) || nowMs - at > MAX_PRICE_AGE_SECONDS * 1000) continue
    prices[id] = p.usd
    if (oldest === null || at < oldest) oldest = at
  }
  return { prices, oldestAt: oldest === null ? null : new Date(oldest).toISOString() }
}

export interface TreasuryCache {
  get<T>(key: string): Promise<T | null>
  set<T>(key: string, value: T, ttlSeconds: number): Promise<void>
}

export interface SnapshotDeps {
  config?: TreasuryConfig
  clientFactory?: ClientFactory
  fetchPrices?: typeof fetchPrices
  cache?: TreasuryCache
  now?: () => number
}

const defaultCache: TreasuryCache = { get: cacheGet, set: cacheSet }

/** Reads the toggles and lists. Throws only if the settings themselves cannot be loaded. */
export async function loadTreasuryConfig(): Promise<{ publicEnabled: boolean; navLinkEnabled: boolean; introText: string; config: TreasuryConfig }> {
  const s = await loadSettings()
  return {
    publicEnabled: resolveToggle('treasury.publicEnabled', s),
    navLinkEnabled: resolveToggle('treasury.navLinkEnabled', s),
    introText: s.get('treasury.introText'),
    config: {
      wallets: parseWallets(s.get('treasury.wallets')).items,
      extraTokens: parseExtraTokens(s.get('treasury.extraAssets')).items,
      minUsd: s.get('treasury.minUsd'),
      cacheMinutes: s.get('treasury.cacheMinutes'),
    },
  }
}

export function configHash(c: Pick<TreasuryConfig, 'wallets' | 'extraTokens' | 'minUsd'>): string {
  return createHash('sha256').update(JSON.stringify([c.wallets, c.extraTokens, c.minUsd])).digest('hex').slice(0, 12)
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const t = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error('timed out')), ms)
  })
  return Promise.race([p, t]).finally(() => clearTimeout(timer))
}

function amountOf(h: RawHolding): string {
  const s = formatUnits(BigInt(h.raw), h.decimals)
  const [whole, frac = ''] = s.split('.')
  const f = frac.slice(0, 6).replace(/0+$/, '')
  return f ? `${whole}.${f}` : whole
}

const round2 = (n: number) => Math.round(n * 100) / 100

function priceId(chain: ChainKey, h: RawHolding): string {
  return h.token ? `${CHAINS[chain].llama}:${h.token}` : CHAINS[chain].nativePriceId
}

type ChainEntry = { data: WalletChainData; asOf: string; stale: boolean }

/** Pure: combines chain reads and prices into the public shape. */
export function buildSnapshot(input: {
  wallets: WalletConfig[]
  entries: Map<string, ChainEntry>
  prices: PriceMap
  pricesStale: boolean
  pricesAsOf?: string | null
  minUsd: number
  now: Date
}): TreasurySnapshot {
  const { wallets, entries, prices, minUsd } = input
  const assets = new Map<string, { symbol: string; amount: number; usd: number | null; priced: number; unpriced: number; parts: SnapshotAsset['parts'] }>()
  let total = 0
  let anyHolding = false
  let anyPriced = false
  let unpriced = 0
  let partial = false

  const outWallets: SnapshotWallet[] = wallets.map((w) => {
    const chains: SnapshotChain[] = []
    const unavailable: ChainKey[] = []
    let walletUsd = 0
    for (const chain of CHAIN_KEYS.filter((c) => w.chains.includes(c))) {
      const entry = entries.get(`${chain}:${w.address}`)
      if (!entry) {
        unavailable.push(chain)
        partial = true
        continue
      }
      if (entry.stale) partial = true
      const def = CHAINS[chain]
      const holdings: SnapshotHolding[] = []
      let chainUsd = 0
      let hiddenDust = 0
      for (const h of entry.data.holdings) {
        const amount = amountOf(h)
        const price = prices[priceId(chain, h)]
        const hasPrice = typeof price === 'number'
        const usd = hasPrice ? round2(Number(amount) * price) : null
        if (hasPrice && usd! < minUsd) {
          hiddenDust++
          continue
        }
        anyHolding = true
        holdings.push({ symbol: h.symbol, token: h.token, amount, priceUsd: hasPrice ? price : null, usd })
        const a = assets.get(h.symbol) ?? { symbol: h.symbol, amount: 0, usd: null, priced: 0, unpriced: 0, parts: [] }
        a.amount += Number(amount)
        a.parts.push({ chain, label: def.label, amount })
        if (usd === null) {
          unpriced++
          a.unpriced++
        } else {
          anyPriced = true
          a.priced++
          chainUsd += usd
          a.usd = (a.usd ?? 0) + usd
        }
        assets.set(h.symbol, a)
      }
      holdings.sort((x, y) => (y.usd ?? -1) - (x.usd ?? -1))
      chainUsd = round2(chainUsd)
      walletUsd += chainUsd
      chains.push({
        chain,
        label: def.label,
        explorerUrl: `${def.explorer}/address/${w.address}`,
        safe: entry.data.safe
          ? { ...entry.data.safe, appUrl: `https://app.safe.global/home?safe=${def.safePrefix}:${w.address}` }
          : null,
        usd: chainUsd,
        holdings,
        hiddenDust,
        stale: entry.stale,
        asOf: entry.asOf,
      })
    }
    total += walletUsd
    return { label: w.label, address: w.address, note: w.note, usd: round2(walletUsd), chains, unavailableChains: unavailable }
  })

  const outAssets: SnapshotAsset[] = [...assets.values()]
    .map((a) => ({
      symbol: a.symbol,
      amount: String(Math.round(a.amount * 1e6) / 1e6),
      usd: a.usd === null ? null : round2(a.usd),
      partlyUnpriced: a.unpriced > 0 && a.priced > 0,
      parts: a.parts,
    }))
    .sort((x, y) => (y.usd ?? -1) - (x.usd ?? -1))

  return {
    asOf: input.now.toISOString(),
    priceSource: PRICE_SOURCE,
    pricesStale: input.pricesStale,
    pricesAsOf: input.pricesAsOf ?? null,
    totalUsd: anyHolding && !anyPriced ? null : round2(total),
    unpricedCount: unpriced,
    wallets: outWallets,
    assets: outAssets,
    partial,
  }
}

/** Reads every chain and prices, falling back to last-good. Null when nothing could be read at all. */
async function buildFresh(config: TreasuryConfig, deps: Required<Pick<SnapshotDeps, 'clientFactory' | 'fetchPrices'>>, cache: TreasuryCache, nowMs: number): Promise<TreasurySnapshot | null> {
  const last = (await cache.get<LastGood>(LASTGOOD_KEY)) ?? { chains: {}, prices: {}, pricesAsOf: null }
  const nowIso = new Date(nowMs).toISOString()
  const entries = new Map<string, ChainEntry>()
  const freshChains: LastGood['chains'] = {}
  let anyFresh = false

  await Promise.all(
    CHAIN_KEYS.map(async (chain) => {
      const onChain = config.wallets.filter((w) => w.chains.includes(chain))
      if (onChain.length === 0) return
      const def = CHAINS[chain]
      let results: WalletChainData[] = []
      try {
        results = await withTimeout(
          (async () => {
            const client = deps.clientFactory(def)
            const extras: ExtraToken[] = config.extraTokens.filter((t) => t.chain === chain)
            const meta = await readTokenMeta(client, extras.map((t) => t.address))
            const known = new Set(builtInTokens(chain).map((t) => t.address))
            const extraDefs: TokenDef[] = extras.flatMap((t) => {
              const m = meta.get(t.address)
              return m && !known.has(t.address) ? [{ chain, address: t.address, symbol: m.symbol, decimals: m.decimals }] : []
            })
            return readChain(client, def, onChain.map((w) => w.address), [...builtInTokens(chain), ...extraDefs])
          })(),
          CHAIN_BUDGET_MS,
        )
      } catch {
        results = []
      }
      for (const w of onChain) {
        const id = `${chain}:${w.address}`
        const r = results.find((x) => x.wallet === w.address)
        if (r?.complete) {
          entries.set(id, { data: r, asOf: nowIso, stale: false })
          freshChains[id] = { asOf: nowIso, data: r }
          anyFresh = true
        } else if (last.chains[id]) {
          entries.set(id, { data: last.chains[id].data, asOf: last.chains[id].asOf, stale: true })
        }
      }
    }),
  )
  if (entries.size === 0) return null

  const ids = new Set<string>()
  for (const [id, e] of entries) for (const h of e.data.holdings) ids.add(priceId(id.split(':')[0] as ChainKey, h))
  let prices: PriceMap = {}
  let fetched: PriceMap = {}
  const times: Record<string, number> = {}
  let pricesStale = false
  let pricesAsOf: string | null = null
  try {
    fetched = await deps.fetchPrices([...ids], { times })
    prices = { ...fetched }
    // An id the price service omitted: use an earlier price only while it is under 24 h old, and say so.
    const missing = [...ids].filter((id) => !(id in fetched))
    const reuse = reusablePrices(last.prices, missing, nowMs)
    prices = { ...prices, ...reuse.prices }
    pricesStale = missing.length > 0
    pricesAsOf = reuse.oldestAt ?? nowIso
  } catch {
    const reuse = reusablePrices(last.prices, ids, nowMs)
    prices = reuse.prices
    pricesStale = ids.size > 0
    pricesAsOf = reuse.oldestAt
  }

  const snapshot = buildSnapshot({ wallets: config.wallets, entries, prices, pricesStale, pricesAsOf, minUsd: config.minUsd, now: new Date(nowMs) })
  const fetchedIds = Object.keys(fetched)
  if (anyFresh || fetchedIds.length > 0) {
    // Write back only prices that were actually fetched, each with its real time. Filled prices keep their old time.
    const stored: LastGood['prices'] = { ...last.prices }
    for (const id of fetchedIds) stored[id] = { usd: fetched[id], at: times[id] ? new Date(times[id] * 1000).toISOString() : nowIso }
    const next: LastGood = {
      chains: { ...last.chains, ...freshChains },
      prices: stored,
      pricesAsOf: fetchedIds.length > 0 ? nowIso : last.pricesAsOf,
    }
    await cache.set(LASTGOOD_KEY, next, 0)
  }
  return snapshot
}

export const CACHE_TIMEOUT_MS = 2_000

/** A hung or failing KV must not hang the render: reads become null, writes are dropped. */
function guardCache(c: TreasuryCache): TreasuryCache {
  return {
    get: <T,>(key: string) => withTimeout(c.get<T>(key), CACHE_TIMEOUT_MS).catch(() => null),
    set: async <T,>(key: string, value: T, ttl: number) => {
      await withTimeout(c.set(key, value, ttl), CACHE_TIMEOUT_MS).catch(() => undefined)
    },
  }
}

/** The build ran out of time: show the last good reads, all marked stale. Null when there are none. */
async function buildFromLastGood(config: TreasuryConfig, cache: TreasuryCache, nowMs: number): Promise<TreasurySnapshot | null> {
  const last = await cache.get<LastGood>(LASTGOOD_KEY)
  if (!last) return null
  const entries = new Map<string, ChainEntry>()
  for (const w of config.wallets) {
    for (const chain of w.chains) {
      const id = `${chain}:${w.address}`
      if (last.chains[id]) entries.set(id, { data: last.chains[id].data, asOf: last.chains[id].asOf, stale: true })
    }
  }
  if (entries.size === 0) return null
  const reuse = reusablePrices(last.prices, null, nowMs)
  return buildSnapshot({ wallets: config.wallets, entries, prices: reuse.prices, pricesStale: true, pricesAsOf: reuse.oldestAt, minUsd: config.minUsd, now: new Date(nowMs) })
}

export async function getTreasurySnapshot(deps: SnapshotDeps = {}): Promise<TreasurySnapshot | null> {
  const config = deps.config ?? (await loadTreasuryConfig()).config
  if (config.wallets.length === 0) return null
  const cache = guardCache(deps.cache ?? defaultCache)
  const key = `treasury:snapshot:v1:${configHash(config)}`
  const cached = await cache.get<TreasurySnapshot>(key)
  if (cached) return cached
  const nowMs = (deps.now ?? Date.now)()
  let snap: TreasurySnapshot | null = null
  try {
    snap = await withTimeout(
      buildFresh(config, { clientFactory: deps.clientFactory ?? defaultClientFactory, fetchPrices: deps.fetchPrices ?? fetchPrices }, cache, nowMs),
      BUILD_BUDGET_MS,
    )
  } catch {
    snap = await buildFromLastGood(config, cache, nowMs).catch(() => null)
  }
  // A stale or partial snapshot is retried sooner than a clean one.
  if (snap) await cache.set(key, snap, snap.partial || snap.pricesStale ? Math.min(config.cacheMinutes * 60, 300) : config.cacheMinutes * 60)
  return snap
}
