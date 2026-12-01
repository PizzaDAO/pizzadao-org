/**
 * Imported calls (old X live broadcasts): validate what the operator tool built locally and store it as an
 * IN_REVIEW call. Called by scripts/calls/x-import.mjs; nothing on the website calls it.
 *
 * Idempotent on sessionId (`x-broadcast-<id>`). A re-run never overwrites a call a human has touched: a
 * PUBLISHED or REJECTED call is never replaced (not even with force), and a reviewer's edits, redactions or
 * speaker labels block a replace unless force is set. The summary code is not run here (import --apply then
 * summarize is a separate step), so importing costs no model usage.
 */
import { createHash } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '@/app/lib/db'
import { getCrewMappings } from '@/app/lib/crew-mappings'
import { ValidationError } from '@/app/lib/errors/api-errors'
import { MAX_SPEAKERS, MAX_TRANSCRIPT_SEGMENTS, type TranscriptSegment } from './ingest-schema'
import { MAX_SUMMARY_ATTEMPTS } from './transcribe'

export const IMPORT_SESSION_ID = /^x-(broadcast|space)-[A-Za-z0-9]{8,32}$/
export const IMPORT_SPEAKER_ID = /^xs:\d{1,3}$/
/** The placeholder channel of an imported row: nothing resolves it as a Discord channel. */
export const IMPORT_CHANNEL_ID = 'x'
const MAX_SECONDS = 24 * 3600
const MAX_SEGMENT_TEXT = 4000
const MAX_META_BYTES = 8000
const SOURCE_HOSTS = ['x.com', 'twitter.com', 'pscp.tv', 'periscope.tv']

export type ImportSource = 'X_BROADCAST' | 'X_SPACE'

export interface ImportPayload {
  sessionId: string
  source: ImportSource
  sourceUrl: string | null
  eventName: string | null
  crewId: string | null
  startedAt: Date
  durationSec: number
  language: string | null
  mix: { key: string; bytes: number | null } | null
  segments: TranscriptSegment[]
  speakers: Array<{ id: string; talkTimeSec: number }>
  importMeta: Record<string, unknown>
  importedBy: string | null
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function str(v: unknown, field: string, max: number): string | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string' || v.length > max) throw new ValidationError(`${field} must be a string up to ${max} characters`)
  return v
}

function intIn(v: unknown, field: string, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > max) throw new ValidationError(`${field} must be a number from 0 to ${max}`)
  return Math.round(v)
}

/** Validate the operator tool's payload. Throws ValidationError with a field-level message; never echoes transcript text. */
export function parseImportPayload(body: unknown): ImportPayload {
  if (!isObj(body)) throw new ValidationError('Body must be an object')
  const sessionId = str(body.sessionId, 'sessionId', 80)
  if (!sessionId || !IMPORT_SESSION_ID.test(sessionId)) throw new ValidationError('sessionId must look like x-broadcast-<id>')
  const source: ImportSource = sessionId.startsWith('x-space-') ? 'X_SPACE' : 'X_BROADCAST'
  if (body.source !== undefined && body.source !== source) throw new ValidationError('source does not match the sessionId')

  const sourceUrl = str(body.sourceUrl, 'sourceUrl', 300)
  if (sourceUrl) {
    let host = ''
    try {
      const u = new URL(sourceUrl)
      if (u.protocol !== 'https:') throw new Error('scheme')
      host = u.hostname.toLowerCase().replace(/^www\./, '')
    } catch {
      throw new ValidationError('sourceUrl must be an https link')
    }
    if (!SOURCE_HOSTS.includes(host)) throw new ValidationError('sourceUrl must be an X or Periscope link')
  }

  const startedAt = typeof body.startedAt === 'string' ? new Date(body.startedAt) : null
  if (!startedAt || Number.isNaN(startedAt.getTime())) throw new ValidationError('startedAt must be an ISO date')
  const durationSec = intIn(body.durationSec, 'durationSec', MAX_SECONDS)
  if (durationSec < 1) throw new ValidationError('durationSec must be at least 1')
  const durationMs = durationSec * 1000

  if (!Array.isArray(body.speakers)) throw new ValidationError('speakers must be an array')
  if (body.speakers.length > MAX_SPEAKERS) throw new ValidationError(`At most ${MAX_SPEAKERS} speakers`)
  const seen = new Set<string>()
  const speakers = body.speakers.map((s, i) => {
    if (!isObj(s)) throw new ValidationError(`speakers[${i}] must be an object`)
    const id = str(s.id, `speakers[${i}].id`, 10)
    if (!id || !IMPORT_SPEAKER_ID.test(id)) throw new ValidationError(`speakers[${i}].id must look like xs:N`)
    if (seen.has(id)) throw new ValidationError(`speakers[${i}] is a duplicate`)
    seen.add(id)
    return { id, talkTimeSec: intIn(s.talkTimeSec ?? 0, `speakers[${i}].talkTimeSec`, MAX_SECONDS) }
  })

  if (!Array.isArray(body.segments)) throw new ValidationError('segments must be an array')
  if (body.segments.length > MAX_TRANSCRIPT_SEGMENTS) throw new ValidationError(`At most ${MAX_TRANSCRIPT_SEGMENTS} transcript segments`)
  const segments: TranscriptSegment[] = []
  body.segments.forEach((raw, i) => {
    if (!isObj(raw)) throw new ValidationError(`segments[${i}] must be an object`)
    const id = str(raw.discordId, `segments[${i}].discordId`, 10)
    if (!id || !IMPORT_SPEAKER_ID.test(id) || !seen.has(id)) throw new ValidationError(`segments[${i}].discordId must be one of the listed xs:N speakers`)
    const text = str(raw.text, `segments[${i}].text`, MAX_SEGMENT_TEXT)?.trim()
    const startMs = intIn(raw.startMs, `segments[${i}].startMs`, durationMs)
    const endMs = intIn(raw.endMs, `segments[${i}].endMs`, durationMs)
    if (endMs < startMs) throw new ValidationError(`segments[${i}] ends before it starts`)
    if (!text) return
    segments.push({ discordId: id, startMs, endMs, text, kind: 'speech' })
  })
  if (segments.length === 0) throw new ValidationError('segments has no text')
  segments.sort((a, b) => a.startMs - b.startMs)

  let mix: ImportPayload['mix'] = null
  if (body.mix !== undefined && body.mix !== null) {
    if (!isObj(body.mix)) throw new ValidationError('mix must be an object')
    const key = str(body.mix.key, 'mix.key', 300)
    if (key) {
      if (key !== `calls/${sessionId}/mix.m4a`) throw new ValidationError(`mix.key must be calls/${sessionId}/mix.m4a`)
      mix = { key, bytes: body.mix.bytes == null ? null : intIn(body.mix.bytes, 'mix.bytes', 2 ** 40) }
    }
  }

  const importMeta = isObj(body.importMeta) ? body.importMeta : {}
  const metaJson = JSON.stringify(importMeta)
  if (metaJson.length > MAX_META_BYTES) throw new ValidationError('importMeta is too large')
  if (/"text"\s*:/.test(metaJson)) throw new ValidationError('importMeta must not contain transcript text')

  return {
    sessionId,
    source,
    sourceUrl,
    eventName: str(body.eventName, 'eventName', 200),
    crewId: str(body.crewId, 'crewId', 80),
    startedAt,
    durationSec,
    language: str(body.language, 'language', 20),
    mix,
    segments,
    speakers,
    importMeta,
    importedBy: str(body.importedBy, 'importedBy', 25),
  }
}

export const transcriptSha256 = (segments: TranscriptSegment[]): string => createHash('sha256').update(JSON.stringify(segments)).digest('hex')

export type ImportOutcome =
  | { id: string; action: 'created' | 'replaced' }
  | { id: string; action: 'unchanged' }
  | { id: string; action: 'refused'; reason: string }

async function crewLabelFor(crewId: string | null): Promise<string | null> {
  if (!crewId) return null
  try {
    const { crews } = await getCrewMappings()
    return crews.find((c) => c.id === crewId)?.label ?? null
  } catch {
    return null
  }
}

/**
 * Create the imported call, or replace one the tool imported earlier. Returns what happened; a refusal says
 * why (nothing is written). `force` allows replacing a call with reviewer edits, redactions or labels, but never a
 * PUBLISHED or REJECTED one.
 */
export async function importExternalRecording(p: ImportPayload, opts: { force?: boolean; now?: Date } = {}): Promise<ImportOutcome> {
  const now = opts.now ?? new Date()
  const sha = transcriptSha256(p.segments)
  const meta = { ...p.importMeta, transcriptSha256: sha, segments: p.segments.length, speakers: p.speakers.length }
  const endedAt = new Date(p.startedAt.getTime() + p.durationSec * 1000)
  const crewLabel = await crewLabelFor(p.crewId)
  const speakerRows = p.speakers.map((s) => ({ discordId: s.id, displayName: null, talkTimeSec: s.talkTimeSec, trackKey: null, trackBytes: null }))
  const transcript = p.segments as unknown as Prisma.InputJsonValue

  const existing = await prisma.callRecording.findUnique({
    where: { sessionId: p.sessionId },
    select: {
      id: true,
      source: true,
      status: true,
      updatedAt: true,
      mixKey: true,
      eventName: true,
      crewId: true,
      sourceUrl: true,
      startedAt: true,
      durationSec: true,
      importMeta: true,
      summaryEditedAt: true,
      reviewedBy: true,
      redactedSpeakerIds: true,
      redactedSegmentIds: true,
      speakerLabelsUpdatedAt: true,
    },
  })

  if (!existing) {
    const created = await prisma.callRecording.create({
      data: {
        sessionId: p.sessionId,
        status: 'IN_REVIEW',
        source: p.source,
        sourceUrl: p.sourceUrl,
        importedAt: now,
        importedBy: p.importedBy,
        importMeta: meta as Prisma.InputJsonValue,
        eventName: p.eventName,
        crewId: p.crewId,
        crewLabel,
        channelId: IMPORT_CHANNEL_ID,
        startedAt: p.startedAt,
        endedAt,
        durationSec: p.durationSec,
        endReason: 'imported',
        mixKey: p.mix?.key ?? null,
        mixBytes: p.mix?.bytes ?? null,
        transcript,
        transcriptLanguage: p.language ?? 'english',
        // Nothing automatic may pick this row up: it counts as already transcribed and already follow-up-scanned.
        transcribedAt: now,
        followupsDraftedAt: now,
        speakers: { create: speakerRows },
      },
      select: { id: true },
    })
    return { id: created.id, action: 'created' }
  }

  if (existing.source === 'DISCORD') return { id: existing.id, action: 'refused', reason: 'a Discord-recorded call has this session id' }
  if (existing.status === 'PUBLISHED' || existing.status === 'REJECTED') return { id: existing.id, action: 'refused', reason: `the call is ${existing.status}; it is never overwritten` }

  const prevSha = isObj(existing.importMeta) ? existing.importMeta.transcriptSha256 : null
  const sameText = prevSha === sha && existing.mixKey === (p.mix?.key ?? null)
  const sameDetails =
    existing.eventName === p.eventName &&
    existing.crewId === p.crewId &&
    existing.sourceUrl === p.sourceUrl &&
    existing.durationSec === p.durationSec &&
    existing.startedAt.getTime() === p.startedAt.getTime()
  if (sameText && sameDetails) return { id: existing.id, action: 'unchanged' }
  if (sameText) {
    // Only the call's details changed (title, crew, date, link): update them, and leave the transcript, summary and review work alone.
    const res = await prisma.callRecording.updateMany({
      where: { id: existing.id, updatedAt: existing.updatedAt },
      data: { eventName: p.eventName, crewId: p.crewId, crewLabel, sourceUrl: p.sourceUrl, startedAt: p.startedAt, endedAt, durationSec: p.durationSec, importMeta: meta as Prisma.InputJsonValue },
    })
    return res.count === 1 ? { id: existing.id, action: 'replaced' } : { id: existing.id, action: 'refused', reason: 'the call changed while importing; run again' }
  }

  const touched: string[] = []
  if (existing.summaryEditedAt) touched.push('a reviewer edited the summary')
  if (existing.reviewedBy) touched.push('a reviewer has handled this call')
  if ((existing.redactedSpeakerIds ?? []).length > 0 || (existing.redactedSegmentIds ?? []).length > 0) touched.push('it has redactions')
  if (existing.speakerLabelsUpdatedAt) touched.push('its speakers were labelled')
  if (touched.length > 0 && !opts.force) return { id: existing.id, action: 'refused', reason: `${touched.join(', ')} (use --force to replace)` }

  // One transaction, guarded on the row we just read: if a reviewer changed it meanwhile nothing is written.
  const replaced = await prisma.$transaction(async (tx) => {
    const res = await tx.callRecording.updateMany({
      where: { id: existing.id, updatedAt: existing.updatedAt, status: { in: ['IN_REVIEW', 'PROCESSING', 'RECORDED'] } },
      data: {
        status: 'IN_REVIEW',
        source: p.source,
        sourceUrl: p.sourceUrl,
        importedAt: now,
        importedBy: p.importedBy,
        importMeta: meta as Prisma.InputJsonValue,
        eventName: p.eventName,
        crewId: p.crewId,
        crewLabel,
        startedAt: p.startedAt,
        endedAt,
        durationSec: p.durationSec,
        mixKey: p.mix?.key ?? null,
        mixBytes: p.mix?.bytes ?? null,
        transcript,
        transcriptLanguage: p.language ?? 'english',
        transcribedAt: now,
        followupsDraftedAt: now,
        // The text under the old summary changed: summarize again.
        title: null,
        summary: null,
        actionItems: Prisma.DbNull,
        chapters: Prisma.DbNull,
        summaryGeneratedAt: null,
        summaryEditedAt: null,
        summaryError: null,
        summaryAttempts: 0,
        redactedSpeakerIds: [],
        redactedSegmentIds: [],
        redactionsUpdatedAt: null,
        speakerLabelsUpdatedAt: null,
        reviewedBy: null,
        reviewedAt: null,
        publishedAt: null,
      },
    })
    if (res.count !== 1) return false
    await tx.callSpeaker.deleteMany({ where: { recordingId: existing.id } })
    await tx.callSpeaker.createMany({ data: speakerRows.map((s) => ({ ...s, recordingId: existing.id })) })
    return true
  })
  return replaced ? { id: existing.id, action: 'replaced' } : { id: existing.id, action: 'refused', reason: 'the call changed while importing; run again' }
}

/** Imported calls still waiting for their first summary (the tool summarizes them one at a time). */
export async function listImportedNeedingSummary(take = 10): Promise<Array<{ id: string; sessionId: string }>> {
  return prisma.callRecording.findMany({
    where: { source: { not: 'DISCORD' }, status: 'IN_REVIEW', summary: null, summaryEditedAt: null, summaryAttempts: { lt: MAX_SUMMARY_ATTEMPTS }, transcript: { not: Prisma.DbNull } },
    orderBy: { startedAt: 'asc' },
    take,
    select: { id: true, sessionId: true },
  })
}

/** importMeta.sha256 keys that identify the audio (the fetched stream, the wav and the stored m4a mix). */
const AUDIO_HASH_KEYS = ['m4a', 'wav', 'raw'] as const

/** Thrown inside the transaction to roll it back when the guarded row update matched nothing. */
class RowChangedError extends Error {}

/** Diarizer label per synthetic speaker id (`xs:N` -> e.g. `SPEAKER_02`; `xs:0` -> null). Labels only, never text. */
export type SpeakerLabelMap = Record<string, string | null>

const isLabelMap = (v: unknown): v is SpeakerLabelMap =>
  isObj(v) && Object.entries(v).every(([k, l]) => IMPORT_SPEAKER_ID.test(k) && (l === null || (typeof l === 'string' && l.length <= 64)))

export interface TranscriptOnlyOptions {
  /** Labels behind the new transcript's xs:N ids (from the merge). */
  newLabels: SpeakerLabelMap
  /**
   * Labels behind the STORED transcript's ids, for rows imported before importMeta.speakerLabels existed: rebuilt by
   * re-running the old merge, and trusted only when its transcript hash equals the stored one.
   */
  prev?: { labels: SpeakerLabelMap; transcriptSha256: string } | null
  /** Replace even when a named speaker's label is gone from the new merge (that name is dropped). */
  allowDroppedNames?: boolean
  /**
   * Replace even when the diarization (RTTM sha256) differs from the stored one, or cannot be compared. A new
   * diarization renumbers the labels, so NO name is carried: every speaker is written unnamed, which also needs
   * allowDroppedNames when any speaker was named. Only for a deliberate re-diarize (CLI --allow-rediarize).
   */
  allowDiarizationChange?: boolean
  now?: Date
}

export type TranscriptOnlyOutcome =
  | { id: string; action: 'replaced'; carriedNames: number }
  | { id: string; action: 'unchanged' }
  | { id: string | null; action: 'refused'; reason: string }

/**
 * Replace ONLY an imported call's transcript, importMeta, transcribedAt and speaker rows (a re-timed or
 * re-transcribed import), keeping everything a reviewer did: title, summary, action items, chapters,
 * summaryEditedAt, status, review and speaker labels. Speaker names (displayName, linkedDiscordId) move to the
 * new xs:N id with the same diarizer label. Refuses: unknown or Discord rows, PUBLISHED / REJECTED rows, rows
 * with redactions (their keys name old ids and times), a different audio file or length, and labels it cannot trust.
 */
export async function replaceImportedTranscript(p: ImportPayload, opts: TranscriptOnlyOptions): Promise<TranscriptOnlyOutcome> {
  const now = opts.now ?? new Date()
  const sha = transcriptSha256(p.segments)
  if (!isLabelMap(opts.newLabels)) return { id: null, action: 'refused', reason: 'newLabels is not a label map' }
  const missing = p.speakers.filter((s) => !(s.id in opts.newLabels)).map((s) => s.id)
  if (missing.length) return { id: null, action: 'refused', reason: `no diarizer label for ${missing.join(', ')} (re-run merge)` }

  const existing = await prisma.callRecording.findUnique({
    where: { sessionId: p.sessionId },
    select: {
      id: true, source: true, status: true, updatedAt: true, mixKey: true, durationSec: true, importMeta: true,
      redactedSpeakerIds: true, redactedSegmentIds: true,
      speakers: { select: { discordId: true, displayName: true, linkedDiscordId: true } },
    },
  })
  if (!existing) return { id: null, action: 'refused', reason: 'not in the database (use a normal import)' }
  const refuse = (reason: string): TranscriptOnlyOutcome => ({ id: existing.id, action: 'refused', reason })
  if (existing.source === 'DISCORD') return refuse('a Discord-recorded call has this session id')
  if (existing.status === 'PUBLISHED' || existing.status === 'REJECTED') return refuse(`the call is ${existing.status}; it is never overwritten`)
  if ((existing.redactedSpeakerIds ?? []).length > 0 || (existing.redactedSegmentIds ?? []).length > 0) return refuse('it has redactions, which name the old lines')
  if ((existing.mixKey ?? null) !== (p.mix?.key ?? null)) return refuse('the audio key differs (transcript-only keeps the audio)')
  if (existing.durationSec !== p.durationSec) return refuse(`the length differs (${existing.durationSec}s stored, ${p.durationSec}s new)`)

  const oldMeta = isObj(existing.importMeta) ? existing.importMeta : {}
  const oldSha = isObj(oldMeta.sha256) ? oldMeta.sha256 : {}
  const newSha = isObj(p.importMeta.sha256) ? p.importMeta.sha256 : {}
  const hash = (o: Record<string, unknown>, k: string) => (typeof o[k] === 'string' && o[k] ? (o[k] as string) : null)
  // Same audio: every audio hash both sides recorded must agree (no override: a different file is a new import).
  const audioKeys = AUDIO_HASH_KEYS.filter((k) => hash(oldSha, k) && hash(newSha, k))
  if (audioKeys.length === 0) return refuse('no audio sha256 to compare (stored or new importMeta.sha256 lacks m4a / wav / raw)')
  const changedAudio = audioKeys.filter((k) => hash(oldSha, k) !== hash(newSha, k))
  if (changedAudio.length) return refuse(`the audio differs (sha256 ${changedAudio.join(', ')}); transcript-only keeps the audio`)
  // Same diarization: the label mapping below is only meaningful for the same RTTM.
  const oldRttm = hash(oldSha, 'rttm')
  const newRttm = hash(newSha, 'rttm')
  // A different (or unprovable) diarization renumbers its labels, so no name can be carried: all are dropped.
  const sameDiarization = !!oldRttm && !!newRttm && oldRttm === newRttm
  if (!sameDiarization && !opts.allowDiarizationChange) {
    return refuse(`${!oldRttm || !newRttm ? 'the diarization cannot be compared (no rttm sha256)' : 'the diarization changed (rttm sha256 differs)'}; speaker names cannot be carried over (--allow-rediarize --force replaces it with every speaker unnamed)`)
  }
  if (oldMeta.transcriptSha256 === sha) return { id: existing.id, action: 'unchanged' }

  // Labels behind the stored ids: recorded at import (newer rows), else the caller's rebuild if its hash matches.
  let prevLabels: SpeakerLabelMap | null = isLabelMap(oldMeta.speakerLabels) ? oldMeta.speakerLabels : null
  if (!prevLabels && opts.prev) {
    if (opts.prev.transcriptSha256 !== oldMeta.transcriptSha256) return refuse('the rebuilt old merge does not match the stored transcript (wrong backup?)')
    if (!isLabelMap(opts.prev.labels)) return refuse('prev.labels is not a label map')
    prevLabels = opts.prev.labels
  }

  const named = existing.speakers.filter((s) => s.displayName || s.linkedDiscordId)
  if (named.length > 0 && !prevLabels && sameDiarization) return refuse('speakers are named but their diarizer labels are unknown (pass the pre-fix workdir)')
  // xs:0 (no speaker) maps to xs:0; every other id maps through its label.
  const keyOf = (id: string, labels: SpeakerLabelMap | null) => (id === 'xs:0' ? 'xs:0' : labels?.[id] ? `L:${labels[id]}` : null)
  const nameByKey = new Map<string, { displayName: string | null; linkedDiscordId: string | null }>()
  for (const s of sameDiarization ? named : []) {
    const k = keyOf(s.discordId, prevLabels)
    if (k) nameByKey.set(k, { displayName: s.displayName, linkedDiscordId: s.linkedDiscordId })
  }
  const newKeys = new Set(p.speakers.map((s) => keyOf(s.id, opts.newLabels)).filter((k): k is string => k !== null))
  const dropped = sameDiarization
    ? named.filter((s) => {
        const k = keyOf(s.discordId, prevLabels)
        return !k || !newKeys.has(k)
      })
    : named
  if (dropped.length > 0 && !opts.allowDroppedNames) {
    return refuse(`${dropped.length} named speaker(s) would lose their name (${sameDiarization ? 'no match in the new transcript' : 'the diarization changed'}); use --force to drop the names`)
  }

  let carriedNames = 0
  const speakerRows = p.speakers.map((s) => {
    const k = keyOf(s.id, opts.newLabels)
    const name = k ? nameByKey.get(k) : undefined
    if (name) carriedNames++
    return { recordingId: existing.id, discordId: s.id, displayName: name?.displayName ?? null, linkedDiscordId: name?.linkedDiscordId ?? null, talkTimeSec: s.talkTimeSec, trackKey: null, trackBytes: null }
  })
  const meta = { ...p.importMeta, speakerLabels: opts.newLabels, transcriptSha256: sha, segments: p.segments.length, speakers: p.speakers.length }

  // Lock order matches setSpeakerLabel (CallSpeaker, then CallRecording) so a concurrent label edit cannot deadlock
  // with this. The guarded row update comes last; when it matches nothing (the row changed since it was read) the
  // throw rolls the speaker rows back too, so nothing is written.
  try {
    await prisma.$transaction(async (tx) => {
      await tx.callSpeaker.deleteMany({ where: { recordingId: existing.id } })
      await tx.callSpeaker.createMany({ data: speakerRows })
      const res = await tx.callRecording.updateMany({
        where: { id: existing.id, updatedAt: existing.updatedAt, status: { in: ['IN_REVIEW', 'PROCESSING', 'RECORDED'] } },
        data: { transcript: p.segments as unknown as Prisma.InputJsonValue, importMeta: meta as Prisma.InputJsonValue, transcribedAt: now },
      })
      if (res.count !== 1) throw new RowChangedError()
    })
  } catch (err) {
    if (err instanceof RowChangedError) return refuse('the call changed while importing; run again')
    throw err
  }
  return { id: existing.id, action: 'replaced', carriedNames }
}
