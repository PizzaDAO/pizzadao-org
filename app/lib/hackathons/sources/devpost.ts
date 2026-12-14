/**
 * Devpost's public hackathon list: the JSON the public listing page itself loads (no login, no key),
 * robots.txt honoured. Structured data, so no model is needed. Only open and upcoming hackathons tagged
 * Blockchain (plus a "web3" search) are asked for, each result is checked against WEB3_RELEVANT again, and a
 * run queues at most hackathons.maxNewCandidatesPerRun. A bot check or a robots block ends the run quietly.
 */
import { politeFetch } from '../http'
import { emptyResult, type CandidateFields, type SourceResult } from '../types'
import { WEB3_RELEVANT } from '../web3'
import { ingestOne, saveState, type SourceCtx } from './shared'

const BASE = 'https://devpost.com/api/hackathons?status[]=upcoming&status[]=open'
/** Two cheap queries: the Blockchain theme (paged, 9 a page) and a free-text web3 search. */
export const DEVPOST_QUERIES = [`${BASE}&themes[]=Blockchain`, `${BASE}&search=web3`] as const
const MAX_PAGES = 3

export interface DevpostHit {
  id?: number
  title?: string
  url?: string
  open_state?: string
  displayed_location?: { icon?: string; location?: string }
  submission_period_dates?: string
  themes?: Array<{ name?: string }>
  prize_amount?: string | null
  organization_name?: string | null
  invite_only?: boolean
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

interface Ymd {
  y: number
  m: number
  d: number
}

/** "Jan 08 - 10, 2027", "Oct 27 - Dec 22, 2026", "Nov 11, 2026 - Jan 11, 2027" or "Dec 5, 2026": start and end of the period (UTC days). */
export function parseDevpostPeriod(text: string | undefined): { start: Date | null; end: Date | null } {
  const none = { start: null, end: null }
  if (!text) return none
  const parts = text.split(/\s+-\s+/).map((s) => s.trim())
  if (parts.length > 2) return none
  const tail = parts[parts.length - 1]
  const endYear = /\b(\d{4})\s*$/.exec(tail)?.[1]
  const parse = (s: string, fallbackMonth: number | null): Ymd | null => {
    const m = /^(?:([A-Za-z]{3})[a-z]*\.?\s+)?(\d{1,2})(?:,\s*(\d{4}))?$/.exec(s)
    if (!m) return null
    const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : fallbackMonth
    const year = m[3] ?? endYear
    if (month === null || month < 0 || !year) return null
    return { y: Number(year), m: month, d: Number(m[2]) }
  }
  let end = parse(tail, null)
  if (!end && parts.length === 2) {
    // "Jan 08 - 10, 2027": the end has no month, it is the start's.
    const st = parse(parts[0], null)
    if (st) end = parse(tail, st.m)
  }
  if (!end) return none
  // A single date ("Nov 28, 2026") is a one-day event.
  const start = parts.length === 2 ? parse(parts[0], end.m) : end
  // "Dec 28 - Jan 03, 2027": the start without a year is in the year before.
  if (start && (start.m > end.m || (start.m === end.m && start.d > end.d)) && !/\d{4}/.test(parts[0] ?? '')) start.y--
  const day = (p: Ymd, last: boolean) => new Date(last ? Date.UTC(p.y, p.m, p.d, 23, 59, 59) : Date.UTC(p.y, p.m, p.d))
  return { start: start ? day(start, false) : null, end: day(end, true) }
}

const stripTags = (s: string) => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()

export function mapDevpostHit(hit: DevpostHit, now: Date): CandidateFields | null {
  const title = (hit.title ?? '').trim()
  if (!title || !hit.url || hit.invite_only) return null
  let url: URL
  try {
    url = new URL(hit.url)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || !/^(?!(www|api|info|help|secure)\.)[a-z0-9-]+\.devpost\.com$/i.test(url.hostname)) return null
  // Only open and upcoming; an ended (or unknown) state is not worth a reviewer's time.
  if (hit.open_state !== 'open' && hit.open_state !== 'upcoming') return null
  const themes = (hit.themes ?? []).map((t) => t.name ?? '').filter(Boolean)
  if (!WEB3_RELEVANT.test([title, ...themes].join(' '))) return null
  const { start, end } = parseDevpostPeriod(hit.submission_period_dates)
  if (end && end.getTime() < now.getTime()) return null
  const place = hit.displayed_location?.location?.trim()
  const online = hit.displayed_location ? hit.displayed_location.icon === 'globe' || /^online$/i.test(place ?? '') : null
  const prize = hit.prize_amount ? stripTags(hit.prize_amount) : ''
  return {
    title: title.slice(0, 160),
    url: `${url.origin}/`,
    kind: 'HACKATHON',
    organizer: hit.organization_name?.trim().slice(0, 120) || null,
    summary: null,
    online,
    location: online ? null : (place?.slice(0, 120) || null),
    startsAt: start,
    endsAt: end,
    registrationEndsAt: null,
    submissionEndsAt: end,
    prizeText: prize ? prize.slice(0, 200) : null,
    tags: themes.slice(0, 6).map((t) => t.toLowerCase()),
    confidence: 'high',
  }
}

export async function runDevpostSource(ctx: SourceCtx): Promise<SourceResult> {
  const result = emptyResult('devpost')
  const hits = new Map<string, DevpostHit>()
  // A failed page stops paging, but what was already fetched is still ingested.
  fetching: for (const query of DEVPOST_QUERIES) {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const r = await politeFetch(ctx.fetchImpl, `${query}&page=${page}`, { accept: 'application/json', maxBytes: 2 * 1024 * 1024, deadline: ctx.deadline })
      if (!r.ok) {
        result.ok = false
        result.error = `${r.error}${r.detail ? `:${r.detail}` : ''}`
        if (r.error === 'bot_check' || r.error === 'robots') result.notes = ['Devpost did not allow an automated read']
        break fetching
      }
      let list: DevpostHit[]
      let perPage = 9
      try {
        const json = JSON.parse(r.res.text) as { hackathons?: DevpostHit[]; meta?: { per_page?: number } }
        if (!Array.isArray(json.hackathons)) throw new Error('shape')
        list = json.hackathons
        perPage = json.meta?.per_page ?? perPage
      } catch {
        result.ok = false
        result.error = 'unexpected_response'
        break fetching
      }
      for (const h of list) hits.set(String(h.id ?? h.url), h)
      if (list.length < perPage) break
    }
  }
  for (const [id, hit] of hits) {
    result.seen++
    const fields = mapDevpostHit(hit, ctx.now)
    if (!fields) continue
    result.matched++
    if (result.queued >= ctx.maxNew) break
    await ingestOne(ctx, result, fields, { source: 'DEVPOST', sourceRef: `devpost:${id}`, sourceUrl: fields.url, excerpt: [fields.title, fields.organizer].filter(Boolean).join(' - ') })
  }
  await saveState(ctx, 'devpost', { error: result.error ?? null, stats: { seen: result.seen, matched: result.matched, queued: result.queued } })
  return result
}
