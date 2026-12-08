/**
 * Global Pizza Party timeline for the live-call host checklist: how many days are left until the party
 * (guide.gppDate) and where the timeline sheet says we should be (calls.gppTimelineSheetId / Tab).
 * The parser is pure; the fetch wrapper never throws (null on any error, short timeout).
 */
import { fetchGviz } from '@/app/lib/sheets/gviz'
import type { GvizCell } from '@/app/lib/gviz-parser'

export interface TimelineItem {
  /** ISO YYYY-MM-DD. */
  date: string
  item: string
  crew: string
  status: string
}

export interface GppTimeline {
  /** Calendar days until the party in America/New_York; null when guide.gppDate is unset. Negative once past. */
  daysLeft: number | null
  /** ISO party date, or null. */
  partyDate: string | null
  /** Latest dated item on or before today. */
  current: TimelineItem | null
  /** Earliest dated item after today. */
  next: TimelineItem | null
  /** Items dated before today whose status is not Complete. */
  incompleteCount: number
  /** Link to the sheet, or null when none is set. */
  sheetUrl: string | null
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

const pad = (n: number) => String(n).padStart(2, '0')

function validIso(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null
  return `${y}-${pad(m)}-${pad(d)}`
}

/** "Sep 1, 2026", "September 1 2026", "2026-09-01" or GViz "Date(2026,8,1)" to ISO; null when it is not a date. */
export function parseTimelineDate(raw: unknown): string | null {
  const s = String(raw ?? '').trim()
  if (!s) return null
  let m = /^Date\((\d{4}),\s*(\d{1,2}),\s*(\d{1,2})/.exec(s)
  if (m) return validIso(+m[1], +m[2] + 1, +m[3])
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s)
  if (m) return validIso(+m[1], +m[2], +m[3])
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(s)
  if (m) {
    const mon = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase())
    return mon >= 0 ? validIso(+m[3], mon + 1, +m[2]) : null
  }
  return null
}

/**
 * Rows of cell text (a title row, the header, then the data) to dated items, sorted by date (ties keep
 * sheet order). Finds the header row (a row naming Date and Item), so a "223,days from Bitcoin Pizza Day"
 * row above it is ignored. Rows without a parsable date or an item are skipped.
 */
export function parseTimelineRows(rows: ReadonlyArray<ReadonlyArray<unknown>>, dateColHint?: number): TimelineItem[] {
  const cell = (r: ReadonlyArray<unknown>, i: number) => (i >= 0 ? String(r[i] ?? '').trim() : '')
  let h = -1
  let cols = { date: -1, item: -1, crew: -1, status: -1 }
  for (let i = 0; i < rows.length && h < 0; i++) {
    const names = rows[i].map((c) => String(c ?? '').trim().toLowerCase())
    const item = names.indexOf('item')
    if (item < 0) continue
    // The header may have no "Date" label (GViz types column A as a date and returns it blank).
    let date = names.indexOf('date')
    if (date < 0) {
      if (dateColHint !== undefined && dateColHint >= 0 && dateColHint !== item) date = dateColHint
      else {
        const width = Math.max(...rows.slice(i + 1).map((r) => r.length), 0)
        for (let c = 0; c < width && date < 0; c++) if (c !== item && rows.slice(i + 1).some((r) => parseTimelineDate(r[c]))) date = c
      }
    }
    if (date < 0) continue
    h = i
    cols = { date, item, crew: names.indexOf('crew'), status: names.indexOf('status') }
  }
  if (h < 0) return []
  const out: Array<TimelineItem & { idx: number }> = []
  rows.slice(h + 1).forEach((r, idx) => {
    const date = parseTimelineDate(r[cols.date])
    const item = cell(r, cols.item)
    if (!date || !item) return
    out.push({ date, item, crew: cell(r, cols.crew), status: cell(r, cols.status), idx })
  })
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.idx - b.idx).map(({ date, item, crew, status }) => ({ date, item, crew, status }))
}

/** Today's calendar date in America/New_York as ISO. */
export function todayNewYork(now: number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now))
}

/** Whole calendar days from `today` to `target` (both ISO). Negative when `target` has passed. */
export function daysBetween(today: string, target: string): number {
  return Math.round((Date.parse(`${target}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
}

/** Days until guide.gppDate (YYYY-MM-DD) in New York calendar days; null when unset or invalid. */
export function daysUntilParty(gppDate: string, now: number = Date.now()): number | null {
  const d = gppDate.trim()
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && parseTimelineDate(d) ? daysBetween(todayNewYork(now), d) : null
}

const isComplete = (status: string) => /^complete/i.test(status.trim())

/** Where the timeline says we are on `today` (ISO). Items must be sorted by date. */
export function timelineStage(items: readonly TimelineItem[], today: string): { current: TimelineItem | null; next: TimelineItem | null; incompleteCount: number } {
  let current: TimelineItem | null = null
  let next: TimelineItem | null = null
  let incomplete = 0
  for (const it of items) {
    if (it.date <= today) current = it
    else if (!next) next = it
    if (it.date < today && !isComplete(it.status)) incomplete++
  }
  return { current, next, incompleteCount: incomplete }
}

const cellText = (c: GvizCell | undefined): string => {
  if (!c || c.v === null || c.v === undefined) return ''
  // A date cell: the raw value is "Date(y,m,d)"; prefer it over the formatted text.
  if (typeof c.v === 'string' && c.v.startsWith('Date(')) return c.v
  return String(c.f ?? c.v)
}

const FETCH_TIMEOUT_MS = 2500

/**
 * Days left plus the timeline stage; null when there is nothing to show (no date and no sheet data).
 * Never throws: a sheet that cannot be read just leaves the stage out.
 */
export async function loadGppTimeline(
  opts: { gppDate: string; sheetId: string; tab: string },
  now: number = Date.now(),
  fetcher: typeof fetchGviz = fetchGviz,
): Promise<GppTimeline | null> {
  const daysLeft = daysUntilParty(opts.gppDate, now)
  const partyDate = daysLeft === null ? null : opts.gppDate.trim()
  const sheetId = opts.sheetId.trim()
  let items: TimelineItem[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  if (sheetId) {
    try {
      const data = await Promise.race([
        fetcher(sheetId, { tab: opts.tab.trim() || undefined, headers: 0 }, { revalidate: 300, tags: ['gpp-timeline'] }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), FETCH_TIMEOUT_MS)
        }),
      ])
      const dateCol = (data.table?.cols ?? []).findIndex((c) => c.type === 'date' || c.type === 'datetime')
      items = parseTimelineRows((data.table?.rows ?? []).map((r) => (r.c ?? []).map(cellText)), dateCol)
    } catch {
      items = []
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  if (daysLeft === null && items.length === 0) return null
  const stage = timelineStage(items, todayNewYork(now))
  return {
    daysLeft,
    partyDate,
    ...stage,
    sheetUrl: sheetId ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}` : null,
  }
}
