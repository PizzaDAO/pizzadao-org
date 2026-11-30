import { NextRequest, NextResponse } from 'next/server'
import { isCronAuthorized } from '@/app/lib/cron-auth'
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
  let failed = false

  try {
    body.agenda = (await callAgendaEnabled()) ? await runCallAgenda() : { skipped: 'disabled' }
  } catch (err) {
    console.error('[cron/call-agenda] agenda failed', err instanceof Error ? err.message : String(err))
    body.agenda = { error: true }
    failed = true
  }
  try {
    body.nudge = await runReviewNudge()
  } catch (err) {
    console.error('[cron/call-agenda] review nudge failed', err instanceof Error ? err.message : String(err))
    body.nudge = { error: true }
    failed = true
  }
  try {
    body.prep = await prepareUpcomingUpdates()
  } catch (err) {
    console.error('[cron/call-agenda] prepare failed', err instanceof Error ? err.message : String(err))
    body.prep = { error: true }
    failed = true
  }

  // Every step's result is logged, and any step that threw makes the whole run a 500 for the cron monitor.
  console.log('[cron/call-agenda]', JSON.stringify(body))
  return NextResponse.json(body, { status: failed ? 500 : 200 })
}
