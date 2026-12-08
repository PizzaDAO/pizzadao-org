/**
 * The PizzaDAO events sheet (events.pizzadao.xyz) as a source for the updates "events" section.
 *
 * The tab is a Google Sheets "Table", so GViz returns mangled, concatenated column labels (e.g. the date
 * column is "Events Crew Host Playbook Date", the name column "PizzaDAO Crew PizzaDAO Discord Event").
 * Columns are found by the LAST word of the label first (Status, Date, Event, Host, City), then by any
 * label containing the keyword. The fetch asks for headers=0 so GViz never guesses the header rows: the
 * labels then come back empty and the real header row (Type, Status, Date, Event...) is found in the data. Rows with Status "Skip", no date or no name are dropped.
 */
import { fetchGviz } from '@/app/lib/sheets/gviz'
import type { GvizCell, GvizTable } from '@/app/lib/types/gviz'

export const EVENTS_SHEET_ID_DEFAULT = '1QiBR-B5mNmSCliSM2-cnekx-X4_1iG3kNUFQnLG6AV8'
export const EVENTS_SHEET_TAB_DEFAULT = 'Events'
const FETCH_TIMEOUT_MS = 4000
const DAY_MS = 86_400_000

export interface SheetEvent {
  name: string
  /** Calendar day "YYYY-MM-DD" (the sheet holds dates, not times). */
  day: string
  city?: string
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`

function cellText(c: GvizCell | null | undefined): string {
  if (!c) return ''
  const f = typeof c.f === 'string' ? c.f : ''
  if (f.trim()) return f.trim()
  return c.v === null || c.v === undefined ? '' : String(c.v).trim()
}

/** A day "YYYY-MM-DD" from a GViz date cell ("Date(2026,10,4)", month 0-based), or from text like "Nov 4, 2026". */
export function cellDay(c: GvizCell | null | undefined): string | null {
  if (!c) return null
  if (typeof c.v === 'string') {
    const m = /^Date\((\d{4}),\s*(\d{1,2}),\s*(\d{1,2})/.exec(c.v)
    if (m) return ymd(+m[1], +m[2] + 1, +m[3])
  }
  const t = cellText(c)
  const m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(t)
  if (m) {
    const mi = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase())
    if (mi >= 0) return ymd(+m[3], mi + 1, +m[2])
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null
}

type Field = 'status' | 'date' | 'name' | 'host' | 'city'
const WORDS: Record<Field, string> = { status: 'status', date: 'date', name: 'event', host: 'host', city: 'city' }

/** Column index per field, from header labels (mangled or clean). */
export function detectColumns(labels: string[]): Partial<Record<Field, number>> {
  const out: Partial<Record<Field, number>> = {}
  const taken = new Set<number>()
  const lastWord = labels.map((l) => (l.trim().split(/\s+/).pop() ?? '').replace(/[^a-z]/gi, '').toLowerCase())
  for (const f of Object.keys(WORDS) as Field[]) {
    const word = WORDS[f]
    let i = lastWord.findIndex((w, j) => w === word && !taken.has(j))
    if (i < 0) i = labels.findIndex((l, j) => !taken.has(j) && new RegExp(`\\b${word}s?\\b`, 'i').test(l))
    if (i >= 0) {
      out[f] = i
      taken.add(i)
    }
  }
  return out
}

/** The dated, non-skipped events of the sheet table, in sheet order. Never throws. */
export function parseEventsTable(table: GvizTable | undefined | null): SheetEvent[] {
  const cols = table?.cols ?? []
  const rows = (table?.rows ?? []).map((r) => r.c ?? [])
  let cm = detectColumns(cols.map((c) => c.label ?? ''))
  let start = 0
  if (cm.name === undefined || cm.date === undefined) {
    // Labels were not usable: look for a header row among the first rows.
    for (let i = 0; i < Math.min(rows.length, 8); i++) {
      const found = detectColumns(rows[i].map((c) => cellText(c)))
      if (found.name !== undefined && found.date !== undefined) {
        cm = found
        start = i + 1
        break
      }
    }
  }
  if (cm.name === undefined || cm.date === undefined) return []
  const out: SheetEvent[] = []
  for (const r of rows.slice(start)) {
    const name = cellText(r[cm.name]).replace(/\s+/g, ' ')
    const day = cellDay(r[cm.date])
    if (!name || !day) continue
    if (cm.status !== undefined && cellText(r[cm.status]).toLowerCase() === 'skip') continue
    const city = cm.city !== undefined ? cellText(r[cm.city]).replace(/\s+/g, ' ') : ''
    out.push({ name, day, ...(city ? { city } : {}) })
  }
  return out
}

/** Load the events tab. Null when the sheet is off (empty id), unreachable, slow or unreadable. */
export async function fetchSheetEvents(o: { sheetId: string; tab: string; fetchImpl?: typeof fetchGviz; timeoutMs?: number }): Promise<SheetEvent[] | null> {
  const id = o.sheetId.trim()
  if (!id) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const load = (o.fetchImpl ?? fetchGviz)(id, { tab: o.tab.trim() || EVENTS_SHEET_TAB_DEFAULT, headers: 0 }, { revalidate: 300, tags: ['call-updates-events'] })
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error('timeout')), o.timeoutMs ?? FETCH_TIMEOUT_MS)
    })
    const res = await Promise.race([load, timeout])
    return parseEventsTable(res.table)
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Today's calendar day in the PizzaDAO call timezone, "YYYY-MM-DD". */
export function todayDay(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/** Whole days from `from` to `to` (both "YYYY-MM-DD"); negative when `to` is earlier. */
export function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** "today", "tomorrow", "on Thursday", "next Thursday" (7 days out), "yesterday", "N days ago" for a day `diff` days from today. */
export function sheetDayLabel(day: string, diff: number): string {
  if (diff === 0) return 'today'
  if (diff === 1) return 'tomorrow'
  if (diff === -1) return 'yesterday'
  if (diff === 7) return `next ${WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]}`
  if (diff < 0) return `${-diff} days ago`
  return `on ${WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]}`
}
