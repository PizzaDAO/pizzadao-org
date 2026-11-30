import { after, NextResponse } from 'next/server'
import { isRecorderAuthorized } from '@/app/lib/calls/recorder-auth'
import { parseIngestPayload } from '@/app/lib/calls/ingest-schema'
import { extractActionItemsForRecording, generateAndStoreSummary, ingestRecording } from '@/app/lib/calls/recordings'
import { recordAttendanceOnIngest } from '@/app/lib/calls/attendance-from-recordings'
import { transcribeRecording } from '@/app/lib/calls/transcribe'
import { draftFollowUpsForRecording } from '@/app/lib/followups/draft'
import { proposeTasksForRecording } from '@/app/lib/call-tasks/run'
import { runIngestSummarySteps } from '@/app/lib/calls/ingest-steps'
import { pruneLiveChunks } from '@/app/lib/calls/live-run'
import { withErrorHandling } from '@/app/lib/errors/error-response'
import { ValidationError } from '@/app/lib/errors/api-errors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// The summary runs after the response, inside this function's time budget.
export const maxDuration = 300

/**
 * POST /api/calls/recorder/ingest — the recorder worker reports a finished
 * call (metadata + R2 keys; audio itself goes straight to R2).
 * `Authorization: Bearer $RECORDER_API_KEY`. Idempotent on sessionId.
 */
export const POST = withErrorHandling(async (request: Request) => {
  if (!isRecorderAuthorized(request.headers.get('authorization'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  let body: unknown
  try {
    body = await request.json()
  } catch {
    throw new ValidationError('Body must be JSON')
  }
  const payload = parseIngestPayload(body)
  const { id, duplicate, keys, summarize, transcribe } = await ingestRecording(payload)
  // Attendance (setting calls.attendanceFromRecordings; after the response so a slow members read cannot hit the worker's timeout; never throws). Idempotent, so a retried ingest is fine.
  // Same hook: the near-live transcript of live action items is superseded by the full one (never throws).
  after(() => Promise.all([recordAttendanceOnIngest(id), pruneLiveChunks({ sessionId: payload.sessionId })]))
  // Summarize after responding so the worker is not kept waiting on the model.
  // Transcription (which then summarizes) supersedes a chat-only summary.
  if (summarize && !transcribe) {
    after(async () => {
      try {
        await runIngestSummarySteps({
          summarize: () => generateAndStoreSummary(id, { onlyIfEmpty: true }),
          // Right after the summary and before follow-ups / proposals, which store action keys the extraction would re-key.
          extract: (budgetMs) => extractActionItemsForRecording(id, { budgetMs }),
          // Follow-up drafts (drafts only, once per call; the followups cron retries if this misses).
          followUps: (budgetMs) => draftFollowUpsForRecording(id, { budgetMs }),
          // Proposed crew task updates (off unless switched on for the crew; proposals only; the followups cron retries if this misses).
          proposals: (budgetMs) => proposeTasksForRecording(id, { budgetMs }).catch((e) => console.error('[calls/ingest] task proposals failed:', e instanceof Error ? e.message : e)),
        })
      } catch (err) {
        console.error('[calls/ingest] summary failed:', err instanceof Error ? err.message : err)
      }
    })
  }
  // No spoken transcript from the worker: transcribe the speaker tracks here (then summarize). The cron retries failures.
  if (transcribe) after(() => transcribeRecording(id).catch((err) => console.error('[calls/ingest] transcription failed:', err instanceof Error ? err.message : err)))
  // `keys` = the R2 objects the stored row references; the worker prunes anything else under the session prefix.
  return NextResponse.json({ id, duplicate, keys }, { status: duplicate ? 200 : 201 })
})
