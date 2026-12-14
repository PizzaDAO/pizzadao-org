/** What every source run shares: the clock, the switches, the fetch, and the "text in, candidate out" step. */
import type { HackathonSource, Prisma } from '@prisma/client'
import { prisma } from '@/app/lib/db'
import { MIN_CALL_MS } from '@/app/lib/ai/structured'
import { extractHackathon } from '../extract'
import { errorCount, recordCandidate } from '../ingest'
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

/** generateStructured refuses a budget under this (see app/lib/ai/structured.ts). */
export const MIN_MODEL_MS = MIN_CALL_MS + 1_000
/** After this many model failures on the same post it is given up on (recorded as "no hackathon") so it cannot block its source. */
export const MAX_MODEL_ERRORS = 3
/** Kept back from a source's own deadline so a call that runs to its limit still finishes inside it. */
export const MODEL_MARGIN_MS = 3_000
export const MAX_MODEL_MS = 45_000

/** How long the next model call may take, or null when there is not enough time left for one. */
export function modelBudget(ctx: SourceCtx): number | null {
  const ms = Math.min(MAX_MODEL_MS, timeLeft(ctx) - MODEL_MARGIN_MS)
  return ms >= MIN_MODEL_MS ? ms : null
}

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
    // lastError is only touched when the caller says something about it (a mid-run cursor save leaves it alone).
    ...('error' in patch ? { lastError: patch.error ? patch.error.slice(0, 300) : null } : {}),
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
  input: { text: string; links: string[]; source: HackathonSource; sourceRef: string; sourceUrl?: string | null; excerpt: string; byDiscordId?: string | null; private?: boolean },
  modelCalls: { n: number },
): Promise<boolean> {
  if (result.queued >= ctx.maxNew) return false
  const budgetMs = modelBudget(ctx)
  if (budgetMs === null) {
    result.notes = [...(result.notes ?? []), 'stopped: out of time']
    return false
  }
  if (ctx.dryRun && modelCalls.n >= DRY_RUN_MODEL_CALLS) return false
  // Already seen (a cheap check before paying for a model call).
  const ref = { source: input.source, sourceRef: input.sourceRef.slice(0, 200) }
  const seen = await prisma.hackathonSighting.findUnique({ where: { source_sourceRef: ref }, select: { id: true, extracted: true } })
  // A marker that only counts earlier model failures is not "seen": the post is still to be tried.
  const errorsBefore = errorCount(seen?.extracted)
  if (seen && errorsBefore === null) {
    result.skipped++
    return true
  }
  modelCalls.n++
  const raw = await (ctx.extract ?? extractHackathon)({ text: input.text, links: input.links, model: ctx.model, now: ctx.now, budgetMs, private: input.private })
  const fields = raw !== 'error' && raw && input.private ? publicFieldsOnly(raw) : raw
  if (fields === 'error') {
    // The model failed: leave the post unmarked and STOP, so the caller keeps its cursor before this post and the
    // next run tries it again (nothing after it is read past it).
    result.skipped++
    if (ctx.dryRun) return false
    const errors = (errorsBefore ?? 0) + 1
    const gaveUp = errors >= MAX_MODEL_ERRORS
    const extracted = gaveUp ? { noHackathon: true, errors, note: `gave up after ${errors} model errors` } : { errors }
    await prisma.hackathonSighting.upsert({
      where: { source_sourceRef: ref },
      create: { ...ref, sourceUrl: input.sourceUrl ?? null, excerpt: null, extracted },
      update: { extracted },
    })
    if (gaveUp) {
      // Treated as read: the caller moves on and its cursor passes this post.
      result.notes = [...(result.notes ?? []), `gave up on ${input.sourceRef} after ${errors} model errors`]
      return true
    }
    result.notes = [...(result.notes ?? []), 'stopped: model error']
    return false
  }
  if (!fields) {
    // Looked like a hackathon to the prefilter but is not one: remember that, so it is not sent to the model every run.
    result.skipped++
    if (!ctx.dryRun) {
      await prisma.hackathonSighting
        .upsert({ where: { source_sourceRef: ref }, create: { ...ref, sourceUrl: input.sourceUrl ?? null, excerpt: null, extracted: { noHackathon: true } }, update: { extracted: { noHackathon: true } } })
    }
    return true
  }
  await ingestOne(ctx, result, fields, {
    source: input.source,
    sourceRef: input.sourceRef,
    sourceUrl: input.sourceUrl ?? null,
    excerpt: input.private ? null : input.excerpt,
    byDiscordId: input.private ? null : (input.byDiscordId ?? null),
    extracted: { kind: fields.kind, confidence: fields.confidence ?? null },
  })
  return true
}

const PRIVATE_TITLE_MAX = 80

/** From a private post only the link, title, dates and kind survive: free text the model took from the message is dropped, and the title is kept short. */
export function publicFieldsOnly(f: CandidateFields): CandidateFields {
  return { title: f.title.slice(0, PRIVATE_TITLE_MAX), url: f.url, kind: f.kind, startsAt: f.startsAt ?? null, endsAt: f.endsAt ?? null, registrationEndsAt: f.registrationEndsAt ?? null, submissionEndsAt: f.submissionEndsAt ?? null, confidence: f.confidence ?? null }
}

export const shortExcerpt = (text: string, n = 300) => text.replace(/\s+/g, ' ').trim().slice(0, n)
