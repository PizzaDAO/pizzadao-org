import { NextResponse } from 'next/server'
import { requireCallAccess } from '@/app/lib/calls/access'
import { recordCallReviewEvent } from '@/app/lib/calls/review-audit'
import { updateRecordingText, type RecordingTextEdit } from '@/app/lib/calls/recordings'
import { withErrorHandling } from '@/app/lib/errors/error-response'
import { NotFoundError, ValidationError } from '@/app/lib/errors/api-errors'
import { parseEvidenceStrict, type Evidence } from '@/app/lib/calls/evidence'
import { ACTION_KEY_RE } from '@/app/lib/calls/action-keys'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_LIST = 30
const MAX_ITEMS = 40
const MAX_DETAILS = 20
const MAX_DETAIL_CHARS = 200

/** Optional v2 fields (action-extract.ts): kept when well-formed, dropped otherwise. details are capped at 20 x 200 characters. */
function v2Fields(r: { details?: unknown; atMs?: unknown; kind?: unknown; confidence?: unknown }) {
  // An array (even an empty one) is the reviewer's own list of steps; absent means "not touched" (the server keeps the stored steps by key).
  const details = Array.isArray(r.details)
    ? r.details.filter((d): d is string => typeof d === 'string').map((d) => d.replace(/\s+/g, ' ').trim().slice(0, MAX_DETAIL_CHARS)).filter(Boolean).slice(0, MAX_DETAILS)
    : undefined
  return {
    ...(details ? { details } : {}),
    ...(typeof r.atMs === 'number' && Number.isFinite(r.atMs) && r.atMs >= 0 && r.atMs <= 86_400_000 ? { atMs: Math.round(r.atMs) } : {}),
    ...(r.kind === 'task' || r.kind === 'build' ? { kind: r.kind } : {}),
    ...(r.confidence === 'high' || r.confidence === 'medium' || r.confidence === 'low' ? { confidence: r.confidence } : {}),
  }
}

function text(v: unknown, name: string, max: number): string | null {
  if (v === null) return null
  if (typeof v !== 'string' || v.length > max) throw new ValidationError(`${name} must be a string up to ${max} characters`)
  return v.trim() || null
}

/** Parse only the fields present in the body. */
function parseTextEdit(body: Record<string, unknown>): RecordingTextEdit {
  const edit: RecordingTextEdit = {}
  if ('title' in body && body.title !== undefined) edit.title = text(body.title, 'title', 200)
  if ('summary' in body && body.summary !== undefined) edit.summary = text(body.summary, 'summary', 20000)
  if (body.actionItems !== undefined) {
    if (!Array.isArray(body.actionItems) || body.actionItems.length > MAX_ITEMS) throw new ValidationError(`actionItems must be an array of up to ${MAX_ITEMS}`)
    edit.actionItems = body.actionItems
      .map((raw, i) => {
        const r = (raw ?? {}) as { text?: unknown; owner?: unknown; suggestedBy?: unknown; done?: unknown; evidence?: unknown; key?: unknown; details?: unknown; atMs?: unknown; kind?: unknown; confidence?: unknown }
        const t = text(r.text ?? null, `actionItems[${i}].text`, 500)
        const owner = r.owner == null ? null : text(r.owner, `actionItems[${i}].owner`, 100)
        const suggestedBy = r.suggestedBy == null ? null : text(r.suggestedBy, `actionItems[${i}].suggestedBy`, 100)
        const evidence = parseEvidenceStrict(r.evidence, `actionItems[${i}].evidence`, (m) => { throw new ValidationError(m) })
        // Optional; only a well-formed key is passed on, and the server keeps it only when the call already had it.
        const key = typeof r.key === 'string' && ACTION_KEY_RE.test(r.key) ? r.key : null
        return t ? { text: t, ...(owner ? { owner } : {}), ...(suggestedBy ? { suggestedBy } : {}), ...(r.done === true ? { done: true } : {}), ...(evidence.length ? { evidence } : {}), ...(key ? { key } : {}), ...v2Fields(r) } : null
      })
      .filter((x): x is { text: string; owner?: string; suggestedBy?: string; done?: boolean; evidence?: Evidence[]; key?: string; details?: string[]; atMs?: number; kind?: 'task' | 'build'; confidence?: 'high' | 'medium' | 'low' } => !!x)
  }
  // The reviewer's step lists by item key (sent for every loaded item that has steps, also one whose text was reworded in the same save).
  if (body.steps !== undefined) {
    if (!body.steps || typeof body.steps !== 'object' || Array.isArray(body.steps)) throw new ValidationError('steps must be an object keyed by action item key')
    const entries = Object.entries(body.steps as Record<string, unknown>)
    if (entries.length > MAX_ITEMS) throw new ValidationError(`steps can have up to ${MAX_ITEMS} items`)
    edit.steps = {}
    for (const [key, list] of entries) {
      if (!ACTION_KEY_RE.test(key) || !Array.isArray(list)) continue
      edit.steps[key] = list.filter((d): d is string => typeof d === 'string').map((d) => d.replace(/\s+/g, ' ').trim().slice(0, MAX_DETAIL_CHARS)).filter(Boolean).slice(0, MAX_DETAILS)
    }
  }
  if (body.chapters !== undefined) {
    if (!Array.isArray(body.chapters) || body.chapters.length > MAX_LIST) throw new ValidationError(`chapters must be an array of up to ${MAX_LIST}`)
    edit.chapters = body.chapters
      .map((raw, i) => {
        const r = (raw ?? {}) as { startMs?: unknown; title?: unknown }
        const title = text(r.title ?? null, `chapters[${i}].title`, 200)
        if (typeof r.startMs !== 'number' || !Number.isFinite(r.startMs) || r.startMs < 0 || r.startMs > 86_400_000) {
          throw new ValidationError(`chapters[${i}].startMs must be a number of milliseconds`)
        }
        return title ? { startMs: Math.round(r.startMs), title } : null
      })
      .filter((x): x is { startMs: number; title: string } => !!x)
  }
  return edit
}

/**
 * PATCH /api/admin/calls/[id]/summary — reviewer edits of title, summary, action items, chapters.
 * Only fields present are written. Dread Pizza Roberts, or a Pizza Capo while calls.capoReviewEnabled is on.
 */
export const PATCH = withErrorHandling(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params
  const auth = await requireCallAccess(id, 'editSummary')
  if (!auth.ok) return auth.response

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Body must be a JSON object')
  const edit = parseTextEdit(body)

  const result = await updateRecordingText(id, edit)
  if (result === 'not-found') throw new NotFoundError('Recording')
  if (result === 'invalid') throw new ValidationError('This recording cannot be edited that way right now (a published call keeps its title and summary; a processing call is locked)')
  await recordCallReviewEvent({ recordingId: id, actorId: auth.session.discordId, action: 'summary_edit', via: 'web' })
  return NextResponse.json({ success: true })
})
