/**
 * City Telegram chats where it is daytime (plans/sausage-31207.md, A7).
 *
 * The "we're live" post goes to N cities from the pool whose local hour is inside a daytime window,
 * instead of one random city. A city's time zone comes from the public Global Pizza Party event list
 * (rsv.pizza: each party carries an IANA time zone and its city is in the party name), with the
 * calls.liveCityTimezones setting winning. Fail closed: a city with no known time zone is never picked,
 * and a failed fetch means no extra cities, never a guess. Nothing here throws.
 */
import { z } from 'zod'
import { parseCityTimezones, isValidTimezoneId } from '@/app/lib/settings/call-automation-settings'

type Env = Record<string, string | undefined>

/** rsv-pizza's key for a party's city: lower(trim(<city part of "Global Pizza Party X">)). */
export function cityKeyFromPartyName(name: string): string | null {
  const m = /^\s*global pizza party\b[\s\-–—:,]*(.*)$/i.exec(name)
  const key = (m ? m[1] : '').trim().toLowerCase()
  return key || null
}

const eventsSchema = z.object({
  events: z.array(z.object({ name: z.string().optional().nullable(), timezone: z.string().optional().nullable() }).passthrough()),
})

const FETCH_TIMEOUT_MS = 6_000
const CACHE_MS = 5 * 60_000
let cache: { at: number; map: Map<string, string> } | null = null

/** city key -> IANA time zone, from the public GPP events list (cached 5 minutes). Empty when it cannot be read. */
export async function fetchCityTimezones(env: Env = process.env, fetchImpl: typeof fetch = fetch, now: number = Date.now()): Promise<Map<string, string>> {
  if (cache && now - cache.at < CACHE_MS) return cache.map
  try {
    const base = (env.RSV_PIZZA_API_URL?.trim() || 'https://api.rsv.pizza').replace(/\/+$/, '')
    const res = await fetchImpl(`${base}/api/gpp/events?limit=2000`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json' } })
    if (!res.ok) return new Map()
    const parsed = eventsSchema.safeParse(await res.json())
    if (!parsed.success) return new Map()
    const map = new Map<string, string>()
    for (const e of parsed.data.events) {
      const key = e.name ? cityKeyFromPartyName(e.name) : null
      if (key && e.timezone && isValidTimezoneId(e.timezone) && !map.has(key)) map.set(key, e.timezone)
    }
    cache = { at: now, map }
    return map
  } catch (err) {
    console.error('[awake-cities] time zone list failed:', err instanceof Error ? err.message : err)
    return new Map()
  }
}

/** Tests only. */
export function resetCityTimezoneCache(): void {
  cache = null
}

/** The merged zones: the setting's lines win over the fetched list. */
export function mergeTimezones(fetched: ReadonlyMap<string, string>, overrides: string): Map<string, string> {
  const out = new Map(fetched)
  for (const [k, v] of parseCityTimezones(overrides)) out.set(k, v)
  return out
}

/** The local hour (0 to 23) in `tz` at `now`, or null for a bad zone. */
export function localHourIn(tz: string, now: Date): number | null {
  try {
    const h = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).formatToParts(now).find((p) => p.type === 'hour')?.value
    const n = h === undefined ? NaN : Number(h)
    return Number.isInteger(n) && n >= 0 && n <= 23 ? n : null
  } catch {
    return null
  }
}

/** Whether `hour` is in [from, to). A window with from > to wraps past midnight; from == to is empty. */
export function inWindow(hour: number, from: number, to: number): boolean {
  if (from === to) return false
  return from < to ? hour >= from && hour < to : hour >= from || hour < to
}

export interface AwakeOpts {
  pool: readonly string[]
  tzByKey: ReadonlyMap<string, string>
  now: Date
  fromHour: number
  toHour: number
  count: number
  /** City keys of the most recent calls, newest first. */
  recent: readonly string[]
  /** Groups that already get the post (never picked again). */
  fixed: readonly string[]
  /** The single-city picker (live-announce's pickRandomCity): no repeats as far as the pool allows. */
  pickOne: (pool: readonly string[], recent: readonly string[], fixed: readonly string[], random?: () => number) => string | null
  random?: () => number
}

/** Up to `count` cities from the pool where the local hour is in the window. Pure. */
export function pickAwakeCities(o: AwakeOpts): string[] {
  const norm = (k: string) => k.trim().toLowerCase()
  const awake = [...new Set(o.pool.map(norm))].filter((k) => {
    const tz = o.tzByKey.get(k)
    if (!tz) return false
    const h = localHourIn(tz, o.now)
    return h !== null && inWindow(h, o.fromHour, o.toHour)
  })
  const picks: string[] = []
  const count = Math.max(0, Math.min(10, Math.floor(o.count)))
  for (let i = 0; i < count; i++) {
    // Picks made so far are fixed for the next round, so one call never picks a city twice.
    const next = o.pickOne(awake, o.recent, [...o.fixed, ...picks], o.random)
    if (!next) break
    picks.push(next)
  }
  return picks
}
