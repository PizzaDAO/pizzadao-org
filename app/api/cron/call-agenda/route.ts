import { NextRequest, NextResponse } from 'next/server'
import { isCronAuthorized } from '@/app/lib/cron-auth'
import { internalError } from '@/app/lib/errors/error-response'
import { callAgendaEnabled, runCallAgenda } from '@/app/lib/call-agenda/run'
import { runReviewNudge } from '@/app/lib/call-updates/review-nudge'
import { prepareUpcomingUpdates } from '@/app/lib/call-updates/prepare'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * GET /api/cron/call-agenda — every 10 minutes (Vercel Cron, Bearer CRON_SECRET).
 * Three independent steps, each with its own gate and its own try/catch, so one failing (or being
 * switched off) never blocks the others:
 *   1. Posts each crew's pre-call agenda ~30 minutes before its Discord scheduled event
 *      (calls.agendaPostEnabled). Idempotent per event occurrence.
 *   2. The day-before review nudge in the private capo review channel (calls.updatesReviewNudgeEnabled).
 *   3. Gets the spoken updates' audio ready before a call (calls.updatesPrepEnabled, production only).
 */
export async function GET(request: NextRequest) {
  if (!isCronAuthorized(request.headers.get('authorization'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const body: Record<string, unknown> = {}
  let agendaError: unknown = null

  try {
    body.agenda = (await callAgendaEnabled()) ? await runCallAgenda() : { skipped: 'disabled' }
  } catch (err) {
    agendaError = err
  }
  try {
    body.nudge = await runReviewNudge()
  } catch (err) {
    console.error('[cron/call-agenda] review nudge failed', err instanceof Error ? err.message : String(err))
    body.nudge = { error: true }
  }
  try {
    body.prep = await prepareUpcomingUpdates()
  } catch (err) {
    console.error('[cron/call-agenda] prepare failed', err instanceof Error ? err.message : String(err))
    body.prep = { error: true }
  }

  if (agendaError) return internalError(agendaError, 'cron/call-agenda', 'Call agenda cron failed')
  console.log('[cron/call-agenda]', JSON.stringify(body))
  return NextResponse.json(body)
}
