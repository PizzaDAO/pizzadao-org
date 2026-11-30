/**
 * Hackathons mentioned on recorded calls. Reads only the published summary and action items of recent
 * calls (the text a capo reviewed and published), never the transcript, and keeps nothing but a short
 * excerpt. A spoken mention usually has no link: the candidate then "needs a link" and cannot be
 * approved until a reviewer adds one.
 */
import { prisma } from '@/app/lib/db'
import { extractLinks, passesPrefilter } from '../prefilter'
import { emptyResult, type SourceResult } from '../types'
import { ingestText, saveState, shortExcerpt, type SourceCtx } from './shared'

export const CALL_LOOKBACK_DAYS = 7
const MAX_RECORDINGS = 20

/** Summary lines and action item texts, each a unit of its own. */
export function callTextUnits(summary: string | null, actionItems: unknown): string[] {
  const units: string[] = []
  for (const line of (summary ?? '').split(/\n+/)) {
    const t = line.replace(/^[\s>*•-]+/, '').trim()
    if (t.length >= 15) units.push(t)
  }
  if (Array.isArray(actionItems)) {
    for (const a of actionItems) {
      const t = typeof a === 'object' && a && typeof (a as { text?: unknown }).text === 'string' ? (a as { text: string }).text.trim() : ''
      if (t.length >= 10) units.push(t)
    }
  }
  return units
}

export async function runCallsSource(ctx: SourceCtx): Promise<SourceResult> {
  const result = emptyResult('calls')
  const since = new Date(ctx.now.getTime() - CALL_LOOKBACK_DAYS * 86_400_000)
  const recs = await prisma.callRecording.findMany({
    where: { startedAt: { gte: since }, status: 'PUBLISHED', publishedAt: { not: null }, summary: { not: null } },
    select: { id: true, summary: true, actionItems: true },
    orderBy: { startedAt: 'desc' },
    take: MAX_RECORDINGS,
  })
  const modelCalls = { n: 0 }
  for (const rec of recs) {
    const stateKey = `call:${rec.id}`
    const done = await prisma.hackathonSourceState.findUnique({ where: { key: stateKey }, select: { key: true } })
    if (done) continue
    let complete = true
    for (const [n, unit] of callTextUnits(rec.summary, rec.actionItems).entries()) {
      result.seen++
      const pf = passesPrefilter(unit)
      if (!pf.pass) continue
      result.matched++
      const links = [...new Set([...pf.links, ...extractLinks(unit)])]
      const go = await ingestText(ctx, result, { text: unit, links, source: 'CALL', sourceRef: `call:${rec.id}:${n}`, excerpt: shortExcerpt(unit) }, modelCalls)
      if (!go) {
        complete = false
        break
      }
    }
    // Mark the call as read only when every unit was handled (a cut-off run resumes on the same call).
    if (complete) await saveState(ctx, stateKey, { error: null, stats: { at: ctx.now.toISOString() } })
    else break
  }
  return result
}
