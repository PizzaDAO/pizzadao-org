/**
 * Call recordings: ingest (worker), review queries (/admin/calls).
 * Audio is private and kept forever; the app never writes or deletes in R2 (see r2.ts).
 */
import { Prisma } from '@prisma/client'
import { prisma } from '@/app/lib/db'
import { getCrewMappings } from '@/app/lib/crew-mappings'
import { resolveCrewForEvent, type CrewRef } from './crew-map'
import type { IngestPayload, TranscriptSegment } from './ingest-schema'
import { chatOnlyAuthors, mergeChat, publicChatText, segmentKey } from './chat'
import { buildSpeakerNames, DEFAULT_SUMMARY_BUDGET_MS, generateCallSummary } from './summarize'
import { mergeLiveActionItems, visibleLiveItems } from './live-items'
import { actionRulesConfigFrom } from './action-rules'
import { DEFAULT_EXTRACT_BUDGET_MS, MIN_EXTRACT_MS, defaultRunner, extractActionItems, extractModel, type ExtractedItem } from './action-extract'
import { loadSettings } from '@/app/lib/settings'
import { resolveMemberNames } from './live-members'
import { assignActionKeys } from './action-keys'
import { readEvidence } from './evidence'
import { requestRecapRefresh } from './recap-refresh'
import { cardVersion, queueCallReviewCardSync } from './review-cards'

/**
 * Crew list for event -> crew mapping. A sheet outage must not lose a
 * recording, so failures fall back to "no crew" (the review page still shows
 * the event name).
 */
async function loadCrews(): Promise<CrewRef[]> {
  try {
    const { crews } = await getCrewMappings()
    return crews.map((c) => ({ id: c.id, label: c.label, event: c.event }))
  } catch (err) {
    console.error('[calls/ingest] crew mappings unavailable:', err)
    return []
  }
}

/**
 * Store a recording. Idempotent on sessionId: a retry of an already-stored
 * session returns the existing row untouched (so a reviewer's status changes
 * are never clobbered by a worker retry).
 */
export async function ingestRecording(p: IngestPayload): Promise<{ id: string; duplicate: boolean; keys: string[]; summarize: boolean; transcribe: boolean }> {
  const existing = await prisma.callRecording.findUnique({
    where: { sessionId: p.sessionId },
    select: { id: true, status: true, mixKey: true, speakers: { select: { trackKey: true } } },
  })
  // Everyone in the call is recorded and transcribed (no opt-out since 2026-10-25); reviewers hide speakers per call.
  // Voice-channel chat lines are stored in the same JSON (kind: 'chat'), so chat alone also counts as content.
  const segments: TranscriptSegment[] = mergeChat(p.transcript?.segments ?? [], p.chat)
  const hasTranscript = segments.length > 0
  // Chat authors who never spoke still get a speaker row (no audio) so a reviewer can hide them.
  const chatAuthors = chatOnlyAuthors(p.chat, p.speakers.map((s) => s.discordId))
  // The worker deletes any R2 object under the session prefix that is NOT in `keys`
  // (leftovers of earlier attempts), so `keys` is always what the stored row references.
  if (existing) {
    // A retry may carry a transcript the first ingest lacked (e.g. Deepgram was down). Fill it in only
    // while the row is still untouched (RECORDED, no transcript); anything else stays as the reviewer left it.
    let filled = false
    if (hasTranscript && existing.status === 'RECORDED') {
      // One transaction: the transcript and the chat-only speaker rows land together or not at all.
      filled = await prisma.$transaction(async (tx) => {
        const res = await tx.callRecording.updateMany({
          where: { id: existing.id, status: 'RECORDED', transcript: { equals: Prisma.DbNull } },
          data: {
            transcript: segments as unknown as Prisma.InputJsonValue,
            transcriptLanguage: p.transcript?.language ?? null,
            status: 'PROCESSING',
            // A worker-provided spoken transcript must never be replaced by server-side transcription.
            ...((p.transcript?.segments.length ?? 0) > 0 ? { transcribedAt: new Date() } : {}),
          },
        })
        if (res.count === 1 && chatAuthors.length > 0) {
          await tx.callSpeaker.createMany({
            data: chatAuthors.map((a) => ({ recordingId: existing.id, discordId: a.discordId, displayName: a.displayName, talkTimeSec: 0 })),
            skipDuplicates: true,
          })
        }
        return res.count === 1
      })
    }
    return { id: existing.id, duplicate: true, keys: storedKeys(existing), summarize: filled, transcribe: false }
  }
  const hasSpeech = (p.transcript?.segments.length ?? 0) > 0
  // No spoken transcript from the worker but there are speaker tracks: the app transcribes them (cron + after()).
  const needsTranscription = !hasSpeech && p.speakers.some((sp) => sp.trackKey && sp.talkTimeSec > 0)
  const crew = resolveCrewForEvent(await loadCrews(), { eventId: p.eventId, eventName: p.eventName })
  const created = await prisma.callRecording.create({
    data: {
      sessionId: p.sessionId,
      discordEventId: p.eventId,
      eventName: p.eventName,
      crewId: crew?.crewId ?? null,
      crewLabel: crew?.crewLabel ?? null,
      channelId: p.channelId,
      startedAt: p.startedAt,
      endedAt: p.endedAt,
      durationSec: Math.max(0, Math.round((p.endedAt.getTime() - p.startedAt.getTime()) / 1000)),
      endReason: p.endReason,
      partial: p.partial,
      participantIds: p.participantIds,
      scheduledSec: p.scheduledSec,
      ...(p.presence.length
        ? {
            presence: {
              create: p.presence.map((x) => ({
                discordId: x.discordId,
                displayName: p.speakers.find((sp) => sp.discordId === x.discordId)?.displayName ?? null,
                presentSec: x.presentSec,
                firstSeenMs: x.firstSeenMs,
                lastSeenMs: x.lastSeenMs,
              })),
            },
          }
        : {}),
      mixKey: p.mix?.key ?? null,
      mixBytes: p.mix?.bytes ?? null,
      ...(hasSpeech ? { transcribedAt: new Date() } : {}),
      ...(hasTranscript
        ? { transcript: segments as unknown as Prisma.InputJsonValue, transcriptLanguage: p.transcript?.language ?? null, status: 'PROCESSING' as const }
        : {}),
      speakers: {
        create: [
          ...p.speakers.map((s) => ({
            discordId: s.discordId,
            displayName: s.displayName,
            talkTimeSec: s.talkTimeSec,
            trackKey: s.trackKey,
            trackBytes: s.trackBytes,
          })),
          ...chatAuthors.map((a) => ({ discordId: a.discordId, displayName: a.displayName, talkTimeSec: 0, trackKey: null, trackBytes: null })),
        ],
      },
    },
    select: { id: true },
  })
  return {
    id: created.id,
    duplicate: false,
    keys: storedKeys({ mixKey: p.mix?.key ?? null, speakers: p.speakers.map((s) => ({ trackKey: s.trackKey })) }),
    summarize: hasTranscript,
    transcribe: needsTranscription,
  }
}

function storedKeys(r: { mixKey: string | null; speakers: Array<{ trackKey: string | null }> }): string[] {
  return [r.mixKey, ...r.speakers.map((s) => s.trackKey)].filter((k): k is string => !!k)
}

export type SourceFilter = 'all' | 'discord' | 'imported'
export const ADMIN_PAGE_SIZE = 100

export interface ListRecordingsOpts {
  take?: number
  source?: SourceFilter
  status?: 'RECORDED' | 'PROCESSING' | 'IN_REVIEW' | 'PUBLISHED' | 'REJECTED'
  /** Id of the last row of the previous page. */
  cursor?: string | null
  /** Leave out calls on a manual owner hold (a capo's list). Auto-held calls are dropped by the caller (hold.ts dropAutoHeld). */
  excludeHeld?: boolean
  /** A capo's list: only calls in review or published that already have a summary (never removed, recorded or processing ones). */
  capoScope?: boolean
}

/** One page of the review list, newest first, with an id cursor for the next page (null on the last page). */
export async function listRecordingsPage(opts: ListRecordingsOpts = {}) {
  const take = Math.min(Math.max(opts.take ?? ADMIN_PAGE_SIZE, 1), 500)
  // Keyset paging on (startedAt desc, id desc): the rows strictly after the cursor row, however many share its time.
  const cursorRow = opts.cursor ? await prisma.callRecording.findUnique({ where: { id: opts.cursor }, select: { startedAt: true } }) : null
  const where: Prisma.CallRecordingWhereInput = {
    ...(opts.cursor && cursorRow
      ? { OR: [{ startedAt: { lt: cursorRow.startedAt } }, { startedAt: cursorRow.startedAt, id: { lt: opts.cursor } }] }
      : {}),
    ...(opts.source === 'discord' ? { source: 'DISCORD' as const } : opts.source === 'imported' ? { source: { not: 'DISCORD' as const } } : {}),
    ...(opts.status ? { status: opts.status } : {}),
    ...(opts.excludeHeld ? { reviewHoldAt: null } : {}),
    ...(opts.capoScope ? { status: opts.status === 'PUBLISHED' ? ('PUBLISHED' as const) : opts.status === 'IN_REVIEW' ? ('IN_REVIEW' as const) : { in: ['IN_REVIEW' as const, 'PUBLISHED' as const] }, summary: { not: '' } } : {}),
  }
  const rows = await prisma.callRecording.findMany({
    where,
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    take: take + 1,
    select: {
      id: true,
      status: true,
      source: true,
      eventName: true,
      crewId: true,
      crewLabel: true,
      startedAt: true,
      durationSec: true,
      partial: true,
      audioDeletedAt: true,
      _count: { select: { speakers: true } },
    },
  })
  const page = rows.slice(0, take)
  return { rows: page, nextCursor: rows.length > take ? page[page.length - 1].id : null }
}

export async function listRecordings(take = ADMIN_PAGE_SIZE) {
  return (await listRecordingsPage({ take })).rows
}

export async function getRecording(id: string) {
  return prisma.callRecording.findUnique({
    where: { id },
    include: { speakers: { orderBy: { talkTimeSec: 'desc' } } },
  })
}

/**
 * Reject (hide) a recording: status REJECTED with who/when, in one update. The
 * row, speakers, metadata and audio are all kept; R2 is never touched.
 * Returns false when the recording is unknown.
 */
export async function rejectRecording(id: string, reviewerDiscordId: string, now = new Date()): Promise<boolean> {
  const rec = await prisma.callRecording.findUnique({ where: { id }, select: { id: true, sessionId: true } })
  if (!rec) return false
  await prisma.callRecording.update({
    where: { id: rec.id },
    data: { status: 'REJECTED', reviewedBy: reviewerDiscordId, reviewedAt: now, publishedAt: null },
  })
  queueCallReviewCardSync(rec.id)
  // Action items confirmed during a removed call go too (the cron sweep catches a failure here).
  if (rec.sessionId) {
    try {
      await prisma.callLiveItem.deleteMany({ where: { sessionId: rec.sessionId } })
    } catch {
      // the cron sweep deletes them later
    }
  }
  return true
}

// ---- Phase 2: summary, review edits, publish ----

/** Public view of a call: summary + transcript only. Never any R2 key, audio or per-speaker track. */
const PUBLIC_SELECT = {
  id: true,
  crewId: true,
  crewLabel: true,
  eventName: true,
  startedAt: true,
  durationSec: true,
  title: true,
  summary: true,
  actionItems: true,
  chapters: true,
  transcript: true,
  transcriptLanguage: true,
  publishedAt: true,
  // Only the origin kind (for a small note); never sourceUrl, importMeta or linkedDiscordId.
  source: true,
  speakers: { select: { discordId: true, displayName: true } },
} as const

const PUBLIC_LIST_SELECT = {
  id: true,
  crewLabel: true,
  eventName: true,
  startedAt: true,
  durationSec: true,
  title: true,
  summary: true,
} as const

export async function listPublishedRecordings(take = 100) {
  return prisma.callRecording.findMany({
    where: { status: 'PUBLISHED' },
    orderBy: { startedAt: 'desc' },
    take,
    select: PUBLIC_LIST_SELECT,
  })
}

/** Null unless the call is PUBLISHED: in-review, recorded and rejected calls are not public. */
export async function getPublishedRecording(id: string) {
  const rec = await prisma.callRecording.findFirst({
    where: { id, status: 'PUBLISHED' },
    select: { ...PUBLIC_SELECT, redactedSpeakerIds: true, redactedSegmentIds: true },
  })
  if (!rec) return null
  // Redaction is applied here, server-side: redacted lines and speakers never reach the page.
  const { redactedSpeakerIds, redactedSegmentIds, ...pub } = rec
  const hidden = new Set(redactedSpeakerIds ?? [])
  return {
    ...pub,
    transcript: visibleSegments(rec.transcript, redactedSpeakerIds, redactedSegmentIds).map((seg) =>
      seg.kind === 'chat' ? { ...seg, text: publicChatText(seg.text) } : seg,
    ),
    speakers: rec.speakers.filter((s) => !hidden.has(s.discordId)),
  }
}

export function asSegments(v: unknown): TranscriptSegment[] {
  return Array.isArray(v) ? (v as TranscriptSegment[]) : []
}

/** The transcript without redacted speakers' lines (what the public page and the model may see). */
export function visibleSegments(
  transcript: unknown,
  redactedSpeakerIds: readonly string[] | null | undefined,
  redactedSegmentIds?: readonly string[] | null,
): TranscriptSegment[] {
  const hidden = new Set(redactedSpeakerIds ?? [])
  const hiddenLines = new Set(redactedSegmentIds ?? [])
  return asSegments(transcript).filter((seg) => !hidden.has(seg.discordId) && !hiddenLines.has(segmentKey(seg)))
}

/** Error text safe to store and show: URLs removed, one line, at most 300 characters. */
export function sanitizeSummaryError(message: string): string {
  return message
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/Bearer\s+\S+/gi, '')
    .replace(/sk-[A-Za-z0-9_*.-]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 300) || 'summary generation failed'
}

/**
 * Generate (or regenerate) the AI title/summary/chapters/action items from the
 * stored transcript. The result always goes back to IN_REVIEW with publishedAt
 * cleared (a regenerated PUBLISHED call is not public until a reviewer
 * publishes it again); REJECTED calls are left alone. `onlyIfEmpty` (the
 * automatic run after ingest) writes only while the row still has no summary,
 * so it never overwrites a reviewer's work. A model failure keeps the transcript
 * and moves a fresh call to review so a human can retry.
 */
export type SummaryResult = 'ok' | 'skipped' | 'failed'

export async function generateAndStoreSummary(id: string, opts: SummaryOptions = {}): Promise<boolean> {
  return (await generateAndStoreSummaryResult(id, opts)) === 'ok'
}

export interface SummaryOptions {
  onlyIfEmpty?: boolean
  unlessEdited?: boolean
  /** Time left in the surrounding function run; the model calls are aborted to fit (default 180 s). */
  budgetMs?: number
}

/** Like generateAndStoreSummary, but tells a deliberate skip (nothing to write, guarded write matched nothing) from a failure. */
export async function generateAndStoreSummaryResult(id: string, opts: SummaryOptions = {}): Promise<SummaryResult> {
  // Taken BEFORE the row is read: a redaction made while the model runs is stamped later than this, so it still counts as newer than the summary.
  const startedAt = new Date()
  const rec = await prisma.callRecording.findUnique({
    where: { id },
    select: { id: true, sessionId: true, status: true, durationSec: true, actionItems: true, transcript: true, transcriptLanguage: true, redactedSpeakerIds: true, redactedSegmentIds: true, speakers: { select: { discordId: true, displayName: true } } },
  })
  if (!rec || rec.status === 'REJECTED') return 'skipped'
  // Never leave a fresh row stuck in PROCESSING/RECORDED; never touch a row rejected meanwhile.
  const toReview = () => prisma.callRecording.updateMany({ where: { id, status: { in: ['PROCESSING', 'RECORDED'] } }, data: { status: 'IN_REVIEW' } })
  const segments = visibleSegments(rec.transcript, rec.redactedSpeakerIds, rec.redactedSegmentIds)
  if (segments.length === 0) {
    // Nothing to summarize: count it as an attempt so the retry sweep gives up instead of looking at this row forever.
    await prisma.callRecording.updateMany({ where: { id, summary: null, summaryEditedAt: null }, data: { summaryError: 'no transcript text to summarize', summaryAttempts: { increment: 1 } } }).catch(() => {})
    await toReview()
    return 'failed'
  }
  // Claim an attempt BEFORE the model call: if the function is killed mid-call, the attempt is still counted and the sweep cannot loop forever.
  await prisma.callRecording.updateMany({ where: { id, summary: null, summaryEditedAt: null }, data: { summaryAttempts: { increment: 1 } } }).catch(() => {})
  try {
    const out = await generateCallSummary(segments, buildSpeakerNames(rec.speakers, segments), undefined, { budgetMs: opts.budgetMs ?? DEFAULT_SUMMARY_BUDGET_MS, language: rec.transcriptLanguage, durationMs: rec.durationSec > 0 ? rec.durationSec * 1000 : null })
    const data = {
      title: out.title,
      summary: out.summary,
      actionItems: assignActionKeys(rec.actionItems, carryDone(rec.actionItems, await withLiveItems(out.actionItems, rec.sessionId, segments, rec.redactedSpeakerIds, buildSpeakerNames(rec.speakers, segments)))) as unknown as Prisma.InputJsonValue,
      chapters: out.chapters as unknown as Prisma.InputJsonValue,
      status: 'IN_REVIEW' as const,
      publishedAt: null,
      summaryGeneratedAt: startedAt,
      summaryEditedAt: null,
      summaryError: null,
    }
    // REJECTED is excluded in the WHERE, so a reject that lands during generation stays rejected.
    // unlessEdited: automatic runs never replace text a reviewer edited (summaryEditedAt), even if the edit landed mid-generation.
    const where = {
      id,
      // Automatic runs (unlessEdited) also leave PUBLISHED rows alone: publishing a call freezes its public text.
      status: opts.unlessEdited ? { notIn: ['REJECTED' as const, 'PUBLISHED' as const] } : { not: 'REJECTED' as const },
      ...(opts.onlyIfEmpty ? { summary: null } : {}),
      ...(opts.unlessEdited ? { summaryEditedAt: null } : {}),
    }
    const res = await prisma.callRecording.updateMany({ where, data })
    if (res.count === 1) {
      queueCallReviewCardSync(id) // best effort: the capo review card (calls.reviewCardsEnabled)
      return 'ok'
    }
    // Matched nothing (a summary appeared meanwhile, a reviewer edited, or the call was rejected/published): a deliberate skip, not a failure. Still unstick a fresh row.
    console.log('[calls/summary] skipped: guarded write matched nothing')
    await toReview()
    return 'skipped'
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[calls/summary] generation failed:', message)
    // Remember why (and how often) so the admin page shows it and the cron sweep can retry with a cap. Never touches a row that already has a summary.
    await prisma.callRecording
      .updateMany({ where: { id, summary: null, summaryEditedAt: null }, data: { summaryError: sanitizeSummaryError(message) } })
      .catch(() => {})
    await toReview()
    return 'failed'
  }
}

/**
 * The two-pass action items (action-extract.ts) when `calls.actionExtractEnabled` is on, else null. Also null
 * (and logged, never an error on the row) when it fails, times out or has too little time left, so the
 * caller keeps the summary's own items. `leftMs` is what remains of the surrounding time budget.
 */
export async function extractV2Items(
  rec: { sessionId: string | null; redactedSpeakerIds: string[] | null; transcriptLanguage: string | null; speakers: Array<{ discordId: string; displayName: string | null }> },
  segments: TranscriptSegment[],
  leftMs: number,
): Promise<ExtractedItem[] | null> {
  try {
    const settings = await loadSettings()
    const config = actionRulesConfigFrom(settings)
    if (!config.v2) return null
    if (leftMs < MIN_EXTRACT_MS) {
      console.warn('[calls/actions] v2 skipped: not enough time left')
      return null
    }
    const names = buildSpeakerNames(rec.speakers, segments)
    let live: Array<{ text: string; owner: string | null; source: string; speakerIds: string[] }> = []
    if (rec.sessionId) {
      const rows = await prisma.callLiveItem.findMany({
        where: { sessionId: rec.sessionId },
        orderBy: { createdAt: 'asc' },
        select: { text: true, owner: true, source: true, speakerIds: true, messageId: true, startMs: true, endMs: true },
      })
      live = visibleLiveItems(rows, segments, rec.redactedSpeakerIds).map((l) => ({ text: l.text, owner: l.owner, source: l.source, speakerIds: l.speakerIds }))
    }
    const budget = Math.min(DEFAULT_EXTRACT_BUDGET_MS, leftMs)
    const deadline = Date.now() + budget
    const result = await extractActionItems({ segments, names, live, language: rec.transcriptLanguage, config, settings }, defaultRunner(extractModel(config, settings), process.env, deadline), Date.now, deadline)
    if (result.items.length === 0 && segments.length > 0) {
      console.warn('[calls/actions] v2 returned no items; keeping the summary items')
      return null
    }
    console.log(`[calls/actions] v2 ok: ${result.items.length} items from ${result.candidates} candidates, ${result.dropped.length} not merged`)
    return result.items
  } catch (err) {
    console.warn('[calls/actions] v2 failed:', err instanceof Error ? err.message : err)
    return null
  }
}

/** A separate step after the summary (and after follow-ups and task proposals on ingest): the two-pass items get their own time. */
export const EXTRACT_STEP_MAX_MS = 120_000
export type ExtractStepResult = 'off' | 'written' | 'kept' | 'skipped'

/**
 * Runs the two-pass extraction (`calls.actionExtractEnabled`) for a call that already has a stored summary
 * and writes only its action items. Never throws. The summary, title and chapters are not touched, and
 * nothing is written when the call is rejected, published, edited by a reviewer, or its summary was
 * regenerated meanwhile (the write is guarded on `summaryGeneratedAt`). `budgetMs` is what the caller has
 * left; the step takes at most 120 s and is skipped with under 30 s.
 */
export async function extractActionItemsForRecording(id: string, opts: { budgetMs: number }): Promise<ExtractStepResult> {
  try {
    const settings = await loadSettings()
    if (!actionRulesConfigFrom(settings).v2) return 'off'
    if (opts.budgetMs < MIN_EXTRACT_MS) {
      console.warn('[calls/actions] v2 skipped: not enough time left')
      return 'skipped'
    }
    const rec = await prisma.callRecording.findUnique({
      where: { id },
      select: { id: true, sessionId: true, status: true, actionItems: true, transcript: true, transcriptLanguage: true, redactedSpeakerIds: true, redactedSegmentIds: true, summary: true, summaryEditedAt: true, summaryGeneratedAt: true, speakers: { select: { discordId: true, displayName: true } } },
    })
    if (!rec || !rec.summary || rec.summaryEditedAt || rec.status === 'REJECTED' || rec.status === 'PUBLISHED') return 'skipped'
    const segments = visibleSegments(rec.transcript, rec.redactedSpeakerIds, rec.redactedSegmentIds)
    if (segments.length === 0) return 'skipped'
    const items = await extractV2Items(rec, segments, Math.min(opts.budgetMs, EXTRACT_STEP_MAX_MS))
    if (!items) return 'kept'
    // Written under the per-call action-key lock, from a fresh read: a done toggle or evidence link made while the
    // model ran is carried over (by item text) instead of being undone, and a reviewer edit, a publish, a reject or a
    // regenerated summary since the first read all leave the stored items alone.
    const wrote = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'action-keys:' + id}))`
      const fresh = await tx.callRecording.findUnique({ where: { id }, select: { status: true, summaryEditedAt: true, summaryGeneratedAt: true, actionItems: true } })
      if (!fresh || fresh.summaryEditedAt || fresh.status === 'REJECTED' || fresh.status === 'PUBLISHED') return false
      if ((fresh.summaryGeneratedAt?.getTime() ?? null) !== (rec.summaryGeneratedAt?.getTime() ?? null)) return false
      await tx.callRecording.update({ where: { id }, data: { actionItems: assignActionKeys(fresh.actionItems, carryDone(fresh.actionItems, items)) as unknown as Prisma.InputJsonValue } })
      return true
    })
    if (!wrote) return 'skipped'
    queueCallReviewCardSync(id)
    return 'written'
  } catch (err) {
    console.warn('[calls/actions] v2 step failed:', err instanceof Error ? err.message : err)
    return 'kept'
  }
}

/** Keeps `done` on regenerated action items whose text is unchanged (case/whitespace-insensitive); everything else stays open. */
export function carryDone<T extends { text: string }>(prev: unknown, next: T[]): Array<T & { done?: boolean; evidence?: Array<{ url: string; label?: string }> }> {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()
  const done = new Map<string, Array<{ url: string; label?: string }>>()
  for (const a of Array.isArray(prev) ? prev : []) {
    const o = a as { text?: unknown; done?: unknown; evidence?: unknown }
    if (o?.done === true && typeof o.text === 'string') done.set(norm(o.text), Array.isArray(o.evidence) ? (o.evidence as Array<{ url: string; label?: string }>) : [])
  }
  return next.map((a) => {
    const ev = done.get(norm(a.text))
    return ev ? { ...a, done: true, ...(ev.length ? { evidence: ev } : {}) } : a
  })
}

/**
 * The summary's action items plus those confirmed during the call (live-items.ts), without duplicates
 * and respecting redactions. Any failure keeps the summary's own list.
 */
export async function withLiveItems(
  base: Array<{ text: string; owner: string | null; suggestedBy?: string | null }>,
  sessionId: string | null | undefined,
  segments: TranscriptSegment[],
  redactedSpeakerIds: readonly string[] | null | undefined,
  names: Record<string, string> = {},
): Promise<Array<{ text: string; owner: string | null; suggestedBy?: string | null }>> {
  if (!sessionId) return base
  try {
    const live = await prisma.callLiveItem.findMany({
      where: { sessionId },
      orderBy: { createdAt: 'asc' },
      select: { text: true, owner: true, source: true, speakerIds: true, messageId: true, startMs: true, endMs: true },
    })
    if (!live.length) return base
    // Speakers the transcript has no name for: use the member's name.
    const lacking = live.map((l) => l.speakerIds[0]).filter((id): id is string => !!id && (!names[id] || /^Speaker \d+$/.test(names[id])))
    const filled = { ...names }
    if (lacking.length) for (const [id, n] of await resolveMemberNames(lacking)) filled[id] = n
    return mergeLiveActionItems(base, live, segments, redactedSpeakerIds, undefined, filled)
  } catch (err) {
    console.warn('[calls/summary] live action items not merged:', err instanceof Error ? err.message : err)
    return base
  }
}

/** How far back the transcription cron looks (rows reset by the re-transcribe tool are picked up whatever their age). */
export const PENDING_WINDOW_DAYS = 14

export type PublishResult = 'ok' | 'already' | 'not-found' | 'not-allowed' | 'incomplete' | 'transcribing' | 'conflict' | 'stale-redactions'

/** IN_REVIEW -> PUBLISHED (needs a transcript and a summary). Rejected calls cannot be published. */
export async function publishRecording(id: string, reviewerDiscordId: string, now = new Date(), opts: { refuseStaleRedactions?: boolean; expectVersion?: string; requireNotHeld?: boolean } = {}): Promise<PublishResult> {
  const rec = await prisma.callRecording.findUnique({ where: { id }, select: { title: true, reviewHoldAt: true, redactionsUpdatedAt: true, summaryGeneratedAt: true, summaryEditedAt: true, id: true, status: true, summary: true, transcript: true, redactedSpeakerIds: true, redactedSegmentIds: true, transcribedAt: true, transcribeAttempts: true, startedAt: true, retranscribeRequestedAt: true, updatedAt: true, speakers: { select: { discordId: true, trackKey: true, talkTimeSec: true } } } })
  if (!rec) return 'not-found'
  if (rec.status === 'PUBLISHED') return 'already'
  if (rec.status !== 'IN_REVIEW') return 'not-allowed'
  // Not while a (re-)transcription is still due: the public text would be a partial or stale transcript. A call automatic transcription gave up on (3 attempts) can still be published by hand.
  const hidden = new Set(rec.redactedSpeakerIds ?? [])
  const transcribable = (rec.speakers ?? []).some((sp) => !!sp.trackKey && sp.talkTimeSec > 0 && !hidden.has(sp.discordId))
  const hasSpeech = asSegments(rec.transcript).some((s) => s.kind !== 'chat')
  // Only when the cron will really pick the row up (inside its window or flagged by the tool, and OpenAI configured); otherwise waiting would block publishing forever.
  const cronWillRun = !!process.env.OPENAI_API_KEY?.trim() && (!!rec.retranscribeRequestedAt || (rec.startedAt?.getTime() ?? 0) >= now.getTime() - PENDING_WINDOW_DAYS * 86_400_000)
  if (!rec.transcribedAt && transcribable && !hasSpeech && (rec.transcribeAttempts ?? 0) < 3 && cronWillRun) return 'transcribing'
  // A capo may not publish text that lines hidden after the summary have outdated. Checked on this same row, which the guarded write below pins by updatedAt, so a hide that lands meanwhile makes it a conflict.
  if (opts.refuseStaleRedactions && rec.redactionsUpdatedAt && rec.redactionsUpdatedAt.getTime() > Math.max(rec.summaryGeneratedAt?.getTime() ?? 0, rec.summaryEditedAt?.getTime() ?? 0)) return 'stale-redactions'
  if (!rec.summary?.trim() || visibleSegments(rec.transcript, rec.redactedSpeakerIds, rec.redactedSegmentIds).length === 0) return 'incomplete'
  // Discord Confirm: publish only the text the reviewer saw (an edit, a new title or a hide since is a conflict), and a capo's never a held call. The write below pins this same row by updatedAt.
  if (opts.expectVersion && opts.expectVersion !== cardVersion(rec)) return 'conflict'
  if (opts.requireNotHeld && rec.reviewHoldAt) return 'conflict'
  // Guarded on the row we just checked: if anything changed meanwhile (a redaction, a regenerated summary, a transcript), nothing is published.
  const res = await prisma.callRecording.updateMany({
    where: { id, status: 'IN_REVIEW', updatedAt: rec.updatedAt, ...(opts.requireNotHeld ? { reviewHoldAt: null } : {}) },
    data: { status: 'PUBLISHED', reviewedBy: reviewerDiscordId, reviewedAt: now, publishedAt: now },
  })
  if (res.count === 1) queueCallReviewCardSync(id)
  return res.count === 1 ? 'ok' : 'conflict'
}

/** PUBLISHED -> IN_REVIEW. Nothing is deleted. */
export async function unpublishRecording(id: string, reviewerDiscordId: string, now = new Date()): Promise<PublishResult> {
  const rec = await prisma.callRecording.findUnique({ where: { id }, select: { id: true, status: true } })
  if (!rec) return 'not-found'
  if (rec.status !== 'PUBLISHED') return 'not-allowed'
  await prisma.callRecording.update({
    where: { id },
    data: { status: 'IN_REVIEW', reviewedBy: reviewerDiscordId, reviewedAt: now, publishedAt: null },
  })
  queueCallReviewCardSync(id)
  return 'ok'
}

const EXTRA_FIELDS = ['details', 'atMs', 'kind', 'confidence'] as const

/**
 * Items that kept their key (matched by key, not by text, so a reworded item counts) also keep the stored
 * steps, time, kind and confidence when the edit does not set them. An explicit empty `details` list is the
 * reviewer removing every step: it is dropped, not restored.
 */
export function keepItemExtras<T extends { key: string }>(prev: unknown, next: T[]): T[] {
  const before = new Map<string, Record<string, unknown>>()
  for (const p of Array.isArray(prev) ? prev : []) {
    const o = p as { key?: unknown }
    if (typeof o?.key === 'string') before.set(o.key, p as Record<string, unknown>)
  }
  return next.map((n) => {
    const old = before.get(n.key)
    const out: Record<string, unknown> = { ...n }
    for (const f of EXTRA_FIELDS) if (out[f] === undefined && old?.[f] !== undefined) out[f] = old[f]
    if (Array.isArray(out.details) && out.details.length === 0) delete out.details
    return out as T
  })
}

/** The reviewer's steps for an item, by its key: they replace whatever was stored or sent with the item (an empty list removes all). */
export function applySteps<T extends { key: string }>(items: T[], steps: Record<string, string[]> | undefined): T[] {
  if (!steps) return items
  return items.map((it) => {
    const own = steps[it.key]
    if (!own) return it
    const out: Record<string, unknown> = { ...it }
    if (own.length) out.details = own
    else delete out.details
    return out as T
  })
}

export interface RecordingTextEdit {
  title?: string | null
  summary?: string | null
  actionItems?: Array<{ text: string; owner?: string; suggestedBy?: string; done?: boolean; evidence?: Array<{ url: string; label?: string }>; key?: string; details?: string[]; atMs?: number; kind?: 'task' | 'build'; confidence?: 'high' | 'medium' | 'low' }>
  chapters?: Array<{ startMs: number; title: string }>
  /** The reviewer's steps by item key; applied by the key the item ends up with, whatever happened to its text. */
  steps?: Record<string, string[]>
}

export type EditResult = 'ok' | 'not-found' | 'invalid'

/**
 * Reviewer edits. Only the fields present are written. Not allowed on a rejected
 * call; a PUBLISHED call may not lose its title or summary.
 */
export async function updateRecordingText(id: string, edit: RecordingTextEdit): Promise<EditResult> {
  // Action items carry keys that ensureActionKeys may be handing out: serialize with it on the same per-call lock.
  const out =
    edit.actionItems !== undefined
      ? await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'action-keys:' + id}))`
          return updateRecordingTextIn(tx as unknown as typeof prisma, id, edit)
        })
      : await updateRecordingTextIn(prisma, id, edit)
  // Only done / links changed on a published call: the posted recap follows by itself (live status on). Text edits keep using the "Update recap" button.
  if (out.refresh) await requestRecapRefresh(id, 'review-status')
  return out.result
}

async function updateRecordingTextIn(db: typeof prisma, id: string, edit: RecordingTextEdit): Promise<{ result: EditResult; refresh: boolean }> {
  const rec = await db.callRecording.findUnique({ where: { id }, select: { id: true, status: true, title: true, summary: true, actionItems: true, chapters: true } })
  if (!rec || rec.status === 'REJECTED') return { result: 'not-found', refresh: false }
  if (rec.status === 'PROCESSING') return { result: 'invalid', refresh: false }
  if (rec.status === 'PUBLISHED' && (edit.title === null || edit.summary === null)) return { result: 'invalid', refresh: false }
  const data: Prisma.CallRecordingUpdateInput = {}
  // A reviewer's words: automatic transcription/summary runs must never overwrite them.
  // Only a real change of the summary / action items / chapters text counts (a title-only or no-op save does not).
  // `done` and its evidence links are status, not reviewer text: toggling it alone does not freeze the summary against automatic reruns.
  // The item `key` (action-keys.ts) is bookkeeping too: key churn never counts as a text edit.
  const stripDone = (v: unknown) => (Array.isArray(v) ? v.map((x) => { if (!x || typeof x !== 'object') return x; const { done: _d, evidence: _e, key: _k, ...rest } = x as Record<string, unknown>; return rest }) : v)
  const statusOf = (v: unknown) => (Array.isArray(v) ? v.map((x) => { const o = (x && typeof x === 'object' ? x : {}) as { done?: unknown; evidence?: unknown }; return [o.done === true, readEvidence(o.evidence).map((e) => e.url)] }) : v)
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  // The server decides the keys (a key from the client is kept only when this call already had it), and an item that
  // keeps its key keeps the fields the editor cannot show (steps, time, kind, confidence) unless the edit sets them.
  const nextItems = edit.actionItems !== undefined ? applySteps(keepItemExtras(rec.actionItems, assignActionKeys(rec.actionItems, edit.actionItems)), edit.steps) : undefined
  const textChanged =
    (edit.summary !== undefined && !same(rec.summary, edit.summary)) ||
    (nextItems !== undefined && !same(stripDone(rec.actionItems ?? []), stripDone(nextItems))) ||
    (edit.chapters !== undefined && !same(rec.chapters ?? [], edit.chapters))
  if (textChanged) data.summaryEditedAt = new Date()
  if (edit.title !== undefined) data.title = edit.title
  if (edit.summary !== undefined) data.summary = edit.summary
  if (nextItems !== undefined) data.actionItems = nextItems as unknown as Prisma.InputJsonValue
  if (edit.chapters !== undefined) data.chapters = edit.chapters as unknown as Prisma.InputJsonValue
  if (Object.keys(data).length === 0) return { result: 'ok', refresh: false }
  await db.callRecording.update({ where: { id }, data })
  queueCallReviewCardSync(id)
  const textOnlyEdit = textChanged || (edit.title !== undefined && edit.title !== rec.title)
  return { result: 'ok', refresh: rec.status === 'PUBLISHED' && edit.actionItems !== undefined && !textOnlyEdit && !same(statusOf(rec.actionItems ?? []), statusOf(edit.actionItems)) }
}

/**
 * Hide (or restore) one speaker's lines. Non-destructive: the stored transcript, audio and speaker
 * rows are untouched; the id is added to / removed from `redactedSpeakerIds`, which the public page
 * and the summary model respect. Returns how many lines the speaker has, or null if the call is
 * unknown, rejected or still processing.
 */
export async function setSpeakerRedacted(id: string, discordId: string, redacted: boolean): Promise<number | null> {
  const rec = await prisma.callRecording.findUnique({ where: { id }, select: { id: true, status: true, transcript: true, redactedSpeakerIds: true } })
  if (!rec || rec.status === 'REJECTED' || rec.status === 'PROCESSING') return null
  const current = rec.redactedSpeakerIds ?? []
  const next = redacted ? (current.includes(discordId) ? current : [...current, discordId]) : current.filter((x) => x !== discordId)
  if (next.length !== current.length) {
    // On a PUBLISHED call the public text changes, so it goes back to review before it can be republished.
    await prisma.callRecording.update({
      where: { id },
      data: { redactedSpeakerIds: next, redactionsUpdatedAt: new Date(), ...(rec.status === 'PUBLISHED' ? { status: 'IN_REVIEW' as const, publishedAt: null } : {}) },
    })
    queueCallReviewCardSync(id)
  }
  return asSegments(rec.transcript).filter((seg) => seg.discordId === discordId).length
}

/**
 * Hide (or restore) ONE transcript line (a chat message or a spoken turn) by its segment key.
 * Non-destructive like speaker redaction: the key goes into `redactedSegmentIds`. A PUBLISHED call goes
 * back to review. Returns false when the call or the line is unknown, rejected or processing.
 */
export async function setSegmentRedacted(id: string, key: string, redacted: boolean): Promise<boolean> {
  const rec = await prisma.callRecording.findUnique({ where: { id }, select: { id: true, status: true, transcript: true, redactedSegmentIds: true } })
  if (!rec || rec.status === 'REJECTED' || rec.status === 'PROCESSING') return false
  if (!asSegments(rec.transcript).some((seg) => segmentKey(seg) === key)) return false
  const current = rec.redactedSegmentIds ?? []
  const next = redacted ? (current.includes(key) ? current : [...current, key]) : current.filter((x) => x !== key)
  if (next.length !== current.length) {
    await prisma.callRecording.update({
      where: { id },
      data: { redactedSegmentIds: next, redactionsUpdatedAt: new Date(), ...(rec.status === 'PUBLISHED' ? { status: 'IN_REVIEW' as const, publishedAt: null } : {}) },
    })
    queueCallReviewCardSync(id)
  }
  return true
}
