/**
 * Devfolio's public hackathon list: the same search endpoint the public listing page uses (no login, no
 * key), robots.txt honoured. Structured data, so no model is needed; only web3 / AI related events are
 * queued (the list is full of campus events) and a run queues at most hackathons.maxNewCandidatesPerRun.
 */
import { politeFetch } from '../http'
import { emptyResult, type CandidateFields, type SourceResult } from '../types'
import { ingestOne, saveState, type SourceCtx } from './shared'

export const DEVFOLIO_SEARCH = 'https://api.devfolio.co/api/search/hackathons'

export const WEB3_RELEVANT = /\b(web3|blockchain|crypto|ethereum|eth|solana|onchain|on-chain|defi|dao|nft|zk|zero[- ]knowledge|base|polygon|bitcoin|stablecoin|ai agents?|agentic|decentrali[sz]ed)\b/i

interface DevfolioHit {
  uuid?: string
  name?: string
  slug?: string
  tagline?: string
  type?: string
  starts_at?: string | null
  ends_at?: string | null
  is_online?: boolean
  city?: string | null
  state?: string | null
  country?: string | null
  location?: string | null
  themes?: Array<string | { name?: string }>
  prizes?: Array<{ name?: string; desc?: string; is_sponsor_prize?: boolean }>
  hackathon_setting?: { subdomain?: string | null; reg_ends_at?: string | null; site?: string | null }
}

const toDate = (s: string | null | undefined): Date | null => {
  if (!s) return null
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

export function mapDevfolioHit(hit: DevfolioHit, now: Date): CandidateFields | null {
  const name = (hit.name ?? '').trim()
  const sub = hit.hackathon_setting?.subdomain?.trim()
  if (!name || !sub || !/^[a-z0-9-]+$/i.test(sub)) return null
  if ((hit.type ?? 'HACKATHON').toUpperCase() !== 'HACKATHON') return null
  const themes = (hit.themes ?? []).map((t) => (typeof t === 'string' ? t : (t.name ?? ''))).filter(Boolean)
  if (!WEB3_RELEVANT.test([name, hit.tagline ?? '', ...themes].join(' '))) return null
  const endsAt = toDate(hit.ends_at)
  // Already over: not worth a reviewer's time.
  if (endsAt && endsAt.getTime() < now.getTime()) return null
  const prize = (hit.prizes ?? []).find((p) => !p.is_sponsor_prize && p.desc)?.desc ?? (hit.prizes ?? [])[0]?.desc ?? null
  const place = [hit.city, hit.state, hit.country].filter(Boolean).join(', ')
  return {
    title: name.slice(0, 160),
    url: `https://${sub.toLowerCase()}.devfolio.co/`,
    kind: 'HACKATHON',
    organizer: null,
    summary: hit.tagline?.slice(0, 300) ?? null,
    online: hit.is_online ?? null,
    location: hit.is_online ? null : (place || null)?.slice(0, 120) ?? null,
    startsAt: toDate(hit.starts_at),
    endsAt,
    registrationEndsAt: toDate(hit.hackathon_setting?.reg_ends_at),
    submissionEndsAt: null,
    prizeText: prize ? prize.replace(/\s+/g, ' ').slice(0, 200) : null,
    tags: themes.slice(0, 6).map((t) => t.toLowerCase()),
    confidence: 'high',
  }
}

export async function runDevfolioSource(ctx: SourceCtx): Promise<SourceResult> {
  const result = emptyResult('devfolio')
  const r = await politeFetch(ctx.fetchImpl, DEVFOLIO_SEARCH, { method: 'POST', body: { type: 'application_open', from: 0, size: 50 }, accept: 'application/json', maxBytes: 4 * 1024 * 1024, deadline: ctx.deadline })
  if (!r.ok) {
    result.ok = false
    result.error = `${r.error}${r.detail ? `:${r.detail}` : ''}`
    await saveState(ctx, 'devfolio', { error: result.error })
    return result
  }
  let hits: DevfolioHit[] = []
  try {
    const json = JSON.parse(r.res.text) as { hits?: { hits?: Array<{ _source?: DevfolioHit }> } }
    hits = (json.hits?.hits ?? []).map((h) => h._source).filter((h): h is DevfolioHit => !!h)
  } catch {
    result.ok = false
    result.error = 'unexpected_response'
    await saveState(ctx, 'devfolio', { error: result.error })
    return result
  }
  for (const hit of hits) {
    result.seen++
    const fields = mapDevfolioHit(hit, ctx.now)
    if (!fields) continue
    result.matched++
    if (result.queued >= ctx.maxNew) break
    await ingestOne(ctx, result, fields, { source: 'DEVFOLIO', sourceRef: `devfolio:${hit.uuid ?? hit.slug ?? fields.url}`, sourceUrl: fields.url, excerpt: [fields.title, fields.summary].filter(Boolean).join(' - ') })
  }
  await saveState(ctx, 'devfolio', { error: null, stats: { seen: result.seen, matched: result.matched, queued: result.queued } })
  return result
}
