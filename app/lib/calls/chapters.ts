/**
 * Chapter timestamps for call summaries. The model returns each chapter start as the clock string it
 * sees in the transcript ("mm:ss" or "h:mm:ss"); code turns that into milliseconds (LLMs get that
 * arithmetic wrong). Stored format stays `{ startMs, title }`.
 */

export interface Chapter {
  startMs: number
  title: string
}

/** "mm:ss" or "h:mm:ss" (optionally in [brackets]) to milliseconds; null when it is not a clock. */
export function parseClockToMs(input: unknown): number | null {
  if (typeof input !== 'string') return null
  const m = /^\s*\[?\s*(\d{1,3}):(\d{1,2})(?::(\d{1,2}))?\s*\]?\s*$/.exec(input)
  if (!m) return null
  const hasHours = m[3] !== undefined
  const h = hasHours ? Number(m[1]) : 0
  const min = hasHours ? Number(m[2]) : Number(m[1])
  const sec = hasHours ? Number(m[3]) : Number(m[2])
  if (sec > 59 || (hasHours && min > 59)) return null
  return ((h * 60 + min) * 60 + sec) * 1000
}

/**
 * Model chapters to stored chapters: parse `start` (clock string; an older-format number is taken as
 * milliseconds), clamp to [0, durationMs], drop chapters starting after the end, sort ascending and
 * drop duplicate start times. Unreadable entries are dropped. durationMs null/0 means no upper bound.
 */
export function normalizeChapters(raw: unknown, durationMs?: number | null): Chapter[] {
  if (!Array.isArray(raw)) return []
  const max = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : null
  const out: Chapter[] = []
  for (const c of raw) {
    if (!c || typeof c !== 'object') continue
    const { start, startMs, title } = c as { start?: unknown; startMs?: unknown; title?: unknown }
    const t = typeof title === 'string' ? title.trim() : ''
    if (!t) continue
    const v = start ?? startMs
    let ms: number | null = null
    if (typeof v === 'number') ms = Number.isFinite(v) ? Math.round(v) : null
    else ms = parseClockToMs(v)
    if (ms === null) continue
    if (max !== null && ms > max) continue
    out.push({ startMs: Math.max(0, ms), title: t })
  }
  out.sort((a, b) => a.startMs - b.startMs)
  return out.filter((c, i) => i === 0 || c.startMs !== out[i - 1].startMs)
}
