/** What every source run shares: the clock, the switches, the fetch, and the "text in, candidate out" step. */
import type { HackathonSource, Prisma } from '@prisma/client'
import { prisma } from '@/app/lib/db'
import { extractHackathon } from '../extract'
import { recordCandidate } from '../ingest'
import type { Fetch } from '../http'
import type { CandidateFields, SightingInput, SourceResult } from '../types'

export interface SourceCtx {
  now: Date
  /** Read and report only: no rows are written (the admin "run now" on a preview). */
  dryRun: boolean
  fetchImpl: Fetch
  /** Extraction model ('' = the default). */
  model: string
  /** Most new candidates this run may queue. */
  maxNew: number
  /** Epoch ms after which the source stops and reports what it has. */
  deadline: number
  extract?: typeof extractHackathon
}

export const timeLeft = (ctx: SourceCtx) => ctx.deadline - Date.now()

/** Dry runs call the model at most this often (it costs money and writes nothing). */
export const DRY_RUN_MODEL_CALLS = 5

export async function loadCursor(key: string): Promise<string | null> {
  const row = await prisma.hackathonSourceState.findUnique({ where: { key }, select: { cursor: true } })
  return row?.cursor ?? null
}

export async function saveState(ctx: SourceCtx, key: string, patch: { cursor?: string | null; error?: string | null; stats?: Record<string, unknown> }): Promise<void> {
  if (ctx.dryRun) return
  const data = {
    lastRunAt: ctx.now,
    lastError: patch.error ? patch.error.slice(0, 300) : null,
    ...(patch.cursor !== undefined ? { cursor: patch.cursor } : {}),
    ...(patch.stats ? { stats: patch.stats as Prisma.InputJsonValue } : {}),
  }
  await prisma.hackathonSourceState.upsert({ where: { key }, create: { key, ...data }, update: data })
}

/** Tally one ingest into the result. */
export async function ingestOne(ctx: SourceCtx, result: SourceResult, fields: CandidateFields, sighting: SightingInput): Promise<void> {
  const r = await recordCandidate(fields, sighting, { dryRun: ctx.dryRun })
  if (r.outcome === 'created') result.queued++
  else if (r.outcome === 'attached') result.attached++
  else if (r.outcome === 'would_create') {
    result.queued++
    ;(result.wouldQueue ??= []).push({ title: fields.title, url: fields.url, kind: fields.kind })
  } else result.skipped++
}

/**
 * The text path (Discord, calls, Telegram, RSS): extract with the model, then ingest. Stops at the run's
 * cap of new candidates. Returns false when the cap or the time budget is spent (the caller stops).
 */
export async function ingestText(
  ctx: SourceCtx,
  result: SourceResult,
  input: { text: string; links: string[]; source: HackathonSource; sourceRef: string; sourceUrl?: string | null; excerpt: string; byDiscordId?: string | null },
  modelCalls: { n: number },
): Promise<boolean> {
  if (result.queued >= ctx.maxNew) return false
  if (timeLeft(ctx) < 20_000) {
    result.notes = [...(result.notes ?? []), 'stopped: out of time']
    return false
  }
  if (ctx.dryRun && modelCalls.n >= DRY_RUN_MODEL_CALLS) return false
  // Already seen (a cheap check before paying for a model call).
  const seen = await prisma.hackathonSighting.findUnique({ where: { source_sourceRef: { source: input.source, sourceRef: input.sourceRef.slice(0, 200) } }, select: { id: true } })
  if (seen) {
    result.skipped++
    return true
  }
  modelCalls.n++
  const fields = await (ctx.extract ?? extractHackathon)({ text: input.text, links: input.links, model: ctx.model, now: ctx.now })
  if (!fields) {
    result.skipped++
    return true
  }
  await ingestOne(ctx, result, fields, {
    source: input.source,
    sourceRef: input.sourceRef,
    sourceUrl: input.sourceUrl ?? null,
    excerpt: input.excerpt,
    byDiscordId: input.byDiscordId ?? null,
    extracted: { kind: fields.kind, confidence: fields.confidence ?? null },
  })
  return true
}

export const shortExcerpt = (text: string, n = 300) => text.replace(/\s+/g, ' ').trim().slice(0, n)
