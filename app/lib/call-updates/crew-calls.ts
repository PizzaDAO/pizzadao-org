/**
 * "What the crews did this week" for the Community Call's spoken updates (plans/garlic-48812.md, phase 2).
 *
 * Pure selection over PUBLISHED calls of the past 7 days. It reuses the newsletter's rules (excluded
 * crews, blocked terms in the crew label or event name, imported calls, stale redactions) and reads no
 * transcript: only the title, the first summary sentence when the title is unusable, and an optional
 * action item count. Owners and action item text are never spoken here.
 */
import { skipReason, type CallRow } from '@/app/lib/calls/call-skip'
import { mentionsBlockedTerm, type PostFilter } from '@/app/lib/calls/post-filters'
import { recapBullets } from '@/app/lib/calls/recap'
import { normalizeCrewId } from '@/app/lib/crew-id'

export const MAX_CREW_CALLS = 6
export const WEEK_MS = 7 * 24 * 3_600_000

export interface WeekCall extends CallRow {
  startedAt: Date
  title: string | null
}

export interface CrewCallOptions {
  filter: PostFilter
  importedOk: boolean
  /** The crew whose call this is: its own calls are left out. */
  ownCrewId: string
  now: Date
  /** Add "3 action items, 1 done." to each crew's line. */
  counts: boolean
  /** Text to speech cleaning (clips, strips links and markup). */
  say: (s: string | null | undefined) => string
  /** Weekday label for a call time ("Tuesday"); injectable for tests. */
  weekday?: (d: Date) => string
}

const defaultWeekday = (d: Date) => new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'America/New_York' }).format(d)
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const sentence = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`)

/** Calls inside [now - 7 days, now), whatever the order they came in. */
export function inWeekWindow(startedAt: Date, now: Date): boolean {
  const t = startedAt.getTime()
  return t >= now.getTime() - WEEK_MS && t < now.getTime()
}

function actionCounts(raw: unknown): { total: number; done: number } {
  if (!Array.isArray(raw)) return { total: 0, done: 0 }
  let total = 0
  let done = 0
  for (const it of raw) {
    if (typeof it === 'string') {
      if (it.trim()) total++
    } else if (it && typeof it === 'object' && typeof (it as { text?: unknown }).text === 'string' && (it as { text: string }).text.trim()) {
      total++
      if ((it as { done?: unknown }).done === true) done++
    }
  }
  return { total, done }
}

/** One spoken line per crew (its newest call), oldest crew call first, at most MAX_CREW_CALLS. */
export function crewCallLines(rows: WeekCall[], o: CrewCallOptions): string[] {
  const own = normalizeCrewId(o.ownCrewId)
  const weekday = o.weekday ?? defaultWeekday
  const groups = new Map<string, WeekCall[]>()
  for (const row of rows) {
    if (!inWeekWindow(row.startedAt, o.now)) continue
    if (row.crewId && normalizeCrewId(row.crewId) === own) continue
    if (skipReason(row, o)) continue
    const key = row.crewId || row.crewLabel || row.eventName
    if (!key || !(row.crewLabel || row.eventName)) continue
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  const lines: Array<{ at: number; text: string }> = []
  for (const calls of groups.values()) {
    const sorted = [...calls].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
    const newest = sorted[0]
    const label = o.say(newest.crewLabel || newest.eventName)
    if (!label || mentionsBlockedTerm(label, o.filter)) continue
    const title = o.say(newest.title)
    let what = title && !mentionsBlockedTerm(newest.title, o.filter) ? title : ''
    if (!what) {
      const first = recapBullets(newest.summary, newest.chapters, o.filter, { bullets: 1, actions: 0, chars: 400 })[0] // say() does the spoken clip, at a natural break
      what = first ? o.say(first) : ''
    }
    let text = `${label} met on ${weekday(newest.startedAt)}${what ? `: ${what.replace(/[.!?…]+$/, '')}` : ''}.`
    if (sorted.length > 1) text += sorted.length === 2 ? ' They met twice this week.' : ` They met ${sorted.length} times this week.`
    if (o.counts) {
      const c = actionCounts(newest.actionItems)
      if (c.total > 0) text += ` ${plural(c.total, 'action item', 'action items')}${c.done > 0 ? `, ${c.done} done` : ''}.`
    }
    lines.push({ at: newest.startedAt.getTime(), text })
  }
  return lines
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_CREW_CALLS)
    .map((l) => sentence(l.text))
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine']

/** The count-only line for calls still in review (names no crew). Empty string for zero. */
export function pendingLine(n: number): string {
  if (n <= 0) return ''
  const word = n < WORDS.length ? WORDS[n] : String(n)
  return n === 1 ? `${word} more crew call is still being reviewed.` : `${word} more crew calls are still being reviewed.`
}

/** Crew ids from the calls.updatesCrewCallsOn setting. */
export function parseCrewList(raw: string): string[] {
  return raw.split(/[,\n]/).map((s) => normalizeCrewId(s)).filter(Boolean)
}
