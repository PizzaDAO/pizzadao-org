/**
 * pizza-radio's house band endpoints, for the live song vote (plans/ricotta-93158.md):
 *   GET  /status                  `band` section: the track playing now, or null
 *   GET  /songs?set=band          the band folder
 *   POST /band-next {channelId, id, trackSeq}   queue a song right after the current one
 *
 * Same rules as the spoken-updates speaker: production only, and only when PIZZA_RADIO_URL and
 * PIZZA_RADIO_API_KEY are set; otherwise every call is a no-op. Every request has a 5 s timeout and
 * nothing here throws (a failure is a null, an empty list or 'failed').
 */
import { speakerConfigured } from '@/app/lib/call-updates/speaker'

export const BAND_TIMEOUT_MS = 5_000
const SONGS_CACHE_MS = 10 * 60_000

export interface BandSnapshot {
  trackSeq: number
  trackId: string | null
  title: string | null
  elapsedMs: number
  /** null when pizza-radio could not probe the length. */
  durationMs: number | null
  endsInMs: number | null
  played: number
  /** null: plays until stopped. */
  maxSongs: number | null
  playedIds: string[]
  queuedNext: string | null
}

export interface RadioStatus {
  channelId: string | null
  kind: string | null
  /** null (or missing, with an older pizza-radio): no band is playing, or the deploy is too old. */
  band: BandSnapshot | null
}

export interface BandSong {
  id: string
  title: string
  durationMs: number | null
}

export type QueueResult = 'ok' | 'stale' | 'not-playing' | 'failed'

export interface BandRadio {
  /** True for the real adapter, false for the no-op. */
  readonly live: boolean
  status(): Promise<RadioStatus | null>
  songs(): Promise<BandSong[]>
  queueNext(o: { channelId: string; id: string; trackSeq: number }): Promise<QueueResult>
  /** Stop the music in this channel and leave it (POST /stop). True when pizza-radio answered ok. */
  stop(o: { channelId: string }): Promise<boolean>
}

export const noopBandRadio: BandRadio = {
  live: false,
  status: async () => null,
  songs: async () => [],
  queueNext: async () => 'failed',
  stop: async () => false,
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

/** Reads a /status body defensively; a missing or malformed `band` section is null (the vote stays off). */
export function parseRadioStatus(raw: unknown): RadioStatus | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const b = r.band && typeof r.band === 'object' ? (r.band as Record<string, unknown>) : null
  let band: BandSnapshot | null = null
  if (b && num(b.trackSeq) !== null && num(b.elapsedMs) !== null) {
    band = {
      trackSeq: b.trackSeq as number,
      trackId: str(b.trackId),
      title: str(b.title),
      elapsedMs: b.elapsedMs as number,
      durationMs: num(b.durationMs),
      endsInMs: num(b.endsInMs),
      played: num(b.played) ?? 0,
      maxSongs: num(b.maxSongs),
      playedIds: Array.isArray(b.playedIds) ? b.playedIds.filter((x): x is string => typeof x === 'string') : [],
      queuedNext: str(b.queuedNext),
    }
  }
  return { channelId: str(r.channelId), kind: str(r.kind), band }
}

export function pizzaRadioBand(env: Record<string, string | undefined> = process.env, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): BandRadio {
  const base = (env.PIZZA_RADIO_URL ?? '').trim().replace(/\/+$/, '')
  const key = (env.PIZZA_RADIO_API_KEY ?? '').trim()
  let cache: { at: number; songs: BandSong[] } | null = null
  const call = (method: 'GET' | 'POST', path: string, body?: unknown) =>
    fetchImpl(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(BAND_TIMEOUT_MS),
      cache: 'no-store',
    })
  return {
    live: true,
    async status() {
      try {
        const res = await call('GET', '/status')
        return res.ok ? parseRadioStatus(await res.json()) : null
      } catch (err) {
        console.warn('[song-vote] pizza-radio status failed:', err instanceof Error ? err.message : err)
        return null
      }
    },
    async songs() {
      if (cache && now() - cache.at < SONGS_CACHE_MS) return cache.songs
      try {
        const res = await call('GET', '/songs?set=band')
        if (!res.ok) return cache?.songs ?? []
        const raw = (await res.json()) as unknown
        const songs = (Array.isArray(raw) ? raw : []).flatMap((s): BandSong[] => {
          const o = s as Record<string, unknown> | null
          const id = o ? str(o.id) : null
          return o && id ? [{ id, title: str(o.title) ?? id, durationMs: num(o.durationMs) }] : []
        })
        cache = { at: now(), songs }
        return songs
      } catch (err) {
        console.warn('[song-vote] pizza-radio songs failed:', err instanceof Error ? err.message : err)
        return cache?.songs ?? []
      }
    },
    async stop(o) {
      try {
        const res = await call('POST', '/stop', { channelId: o.channelId, leave: true })
        return res.ok
      } catch (err) {
        console.warn('[song-vote] pizza-radio stop failed:', err instanceof Error ? err.message : err)
        return false
      }
    },
    async queueNext(o) {
      try {
        const res = await call('POST', '/band-next', o)
        if (res.ok) return 'ok'
        if (res.status === 409) {
          const j = (await res.json().catch(() => null)) as { error?: string } | null
          return j?.error === 'stale' ? 'stale' : 'not-playing'
        }
        return 'failed'
      } catch (err) {
        console.warn('[song-vote] pizza-radio band-next failed:', err instanceof Error ? err.message : err)
        return 'failed'
      }
    },
  }
}

/** The real adapter on a configured production deploy, otherwise the no-op. */
let shared: BandRadio | null = null
export function bandRadio(env: Record<string, string | undefined> = process.env): BandRadio {
  if (!speakerConfigured(env)) return noopBandRadio
  // One adapter per instance, so the 10 minute song list cache survives between heartbeats.
  return (shared ??= pizzaRadioBand(env))
}
