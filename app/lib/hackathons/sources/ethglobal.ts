/**
 * ETHGlobal's public events page. It sits behind a bot check for most non-browser clients; this source
 * never tries to get past one: robots.txt is read first, and a challenge page or an unreachable robots.txt
 * ends the run quietly with the reason in the Sources tab. When the page does load, events come from its
 * structured data (JSON-LD) or its /events/<slug> links.
 */
import * as cheerio from 'cheerio'
import { politeFetch } from '../http'
import { emptyResult, type CandidateFields, type SourceResult } from '../types'
import { normalizeHackathonUrl } from '../url-key'
import { ingestOne, saveState, type SourceCtx } from './shared'

export const ETHGLOBAL_EVENTS = 'https://ethglobal.com/events'

const toDate = (s: unknown): Date | null => {
  if (typeof s !== 'string') return null
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

/** Events from a page: JSON-LD Event objects first, then plain /events/<slug> links with a title. */
export function parseEthglobalEvents(html: string, now: Date): CandidateFields[] {
  const $ = cheerio.load(html)
  const out = new Map<string, CandidateFields>()
  const add = (f: CandidateFields) => {
    const n = normalizeHackathonUrl(f.url)
    if (!n || !n.key.startsWith('ethglobal.com/events/')) return
    if (f.endsAt && f.endsAt.getTime() < now.getTime()) return
    if (!out.has(n.key)) out.set(n.key, { ...f, url: n.url })
  }
  $('script[type="application/ld+json"]').each((_, el) => {
    let data: unknown
    try {
      data = JSON.parse($(el).text())
    } catch {
      return
    }
    const nodes = Array.isArray(data) ? data : [data]
    const walk = (n: unknown) => {
      if (!n || typeof n !== 'object') return
      const o = n as Record<string, unknown>
      if (Array.isArray(o['@graph'])) o['@graph'].forEach(walk)
      if (Array.isArray(o.itemListElement)) o.itemListElement.forEach((i) => walk((i as { item?: unknown })?.item ?? i))
      if (typeof o['@type'] === 'string' && /event/i.test(o['@type']) && typeof o.name === 'string' && typeof o.url === 'string') {
        const loc = o.location as { name?: unknown } | undefined
        add({
          title: o.name.slice(0, 160),
          url: o.url,
          kind: 'HACKATHON',
          organizer: 'ETHGlobal',
          startsAt: toDate(o.startDate),
          endsAt: toDate(o.endDate),
          online: /online|virtual/i.test(JSON.stringify(o.eventAttendanceMode ?? '')) ? true : null,
          location: typeof loc?.name === 'string' ? loc.name.slice(0, 120) : null,
          confidence: 'high',
        })
      }
    }
    nodes.forEach(walk)
  })
  if (out.size === 0) {
    $('a[href^="/events/"], a[href^="https://ethglobal.com/events/"]').each((_, el) => {
      const a = $(el)
      const href = a.attr('href') ?? ''
      const url = href.startsWith('/') ? `https://ethglobal.com${href}` : href
      const title = (a.find('h2, h3, h4').first().text() || a.attr('aria-label') || a.text()).replace(/\s+/g, ' ').trim()
      const time = a.find('time[datetime]').first().attr('datetime')
      if (title.length >= 3 && title.length <= 160) add({ title, url, kind: 'HACKATHON', organizer: 'ETHGlobal', startsAt: toDate(time), confidence: 'medium' })
    })
  }
  return [...out.values()]
}

export async function runEthglobalSource(ctx: SourceCtx): Promise<SourceResult> {
  const result = emptyResult('ethglobal')
  const r = await politeFetch(ctx.fetchImpl, ETHGLOBAL_EVENTS, { deadline: ctx.deadline })
  if (!r.ok) {
    // Not a failure of ours: the site declines automated readers, and we respect that.
    result.ok = false
    result.error = `${r.error}${r.detail ? `:${r.detail}` : ''}`
    result.notes = ['ETHGlobal did not allow an automated read; nothing was fetched']
    await saveState(ctx, 'ethglobal', { error: result.error })
    return result
  }
  const events = parseEthglobalEvents(r.res.text, ctx.now)
  if (events.length === 0) {
    result.ok = false
    result.error = 'no_events_found_page_changed'
    await saveState(ctx, 'ethglobal', { error: result.error })
    return result
  }
  for (const f of events) {
    result.seen++
    result.matched++
    if (result.queued >= ctx.maxNew) break
    const n = normalizeHackathonUrl(f.url)
    await ingestOne(ctx, result, f, { source: 'ETHGLOBAL', sourceRef: `ethglobal:${n?.key.replace('ethglobal.com/events/', '') ?? f.title}`, sourceUrl: f.url, excerpt: f.title })
  }
  await saveState(ctx, 'ethglobal', { error: null, stats: { seen: result.seen, queued: result.queued } })
  return result
}
