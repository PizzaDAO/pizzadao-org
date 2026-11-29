import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getSession } from '@/app/lib/session'
import { rejectUnsafeWrite } from '@/app/lib/admin-guard'
import { loadSettings } from '@/app/lib/settings'
import { findLiveSessionById } from '@/app/lib/calls/live-state'
import { liveAccess } from '@/app/lib/calls/live-access'
import { normalizeCrewId } from '@/app/lib/crew-id'
import { startUpdates } from '@/app/lib/call-updates/run'
import { withErrorHandling } from '@/app/lib/errors/error-response'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const noStore = { 'Cache-Control': 'no-store' }
const bodySchema = z.object({ sessionId: z.string().min(1).max(120) })
/** Refusals that are the caller's to retry or the call's state; anything else is a failure on our side. */
const REFUSAL_STATUS: Record<string, number> = { disabled: 409, hidden: 409, preview: 409, cap: 429, busy: 429, 'crew-unknown': 409, excluded: 409, 'filter-unreadable': 409, empty: 409, 'busy-elsewhere': 409 }

/** POST /api/calls/live/updates: a live host has Metalhead play the call's updates (the button twin of /metalhead updates). */
export const POST = withErrorHandling(async (request: Request) => {
  const session = await getSession().catch(() => null)
  if (!session?.discordId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: noStore })
  const unsafe = rejectUnsafeWrite(request)
  if (unsafe) return unsafe
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'invalid' }, { status: 400, headers: noStore })
  const access = await liveAccess(session.discordId)
  if (!access.host) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: noStore })
  const settings = await loadSettings()
  const live = await findLiveSessionById(settings, parsed.data.sessionId)
  if (!live?.channelId || !live.crewId) return NextResponse.json({ error: 'not-live' }, { status: 409, headers: noStore })
  const result = await startUpdates(
    { sessionId: live.sessionId, eventId: live.eventId, crewId: normalizeCrewId(live.crewId), channelId: live.channelId, startedAt: live.startedAt, hidden: live.hidden },
    { trigger: 'button', startedBy: session.discordId },
  )
  if (result.status === 'skipped') {
    const reason = result.reason ?? 'failed'
    return NextResponse.json({ error: reason }, { status: REFUSAL_STATUS[reason] ?? 502, headers: noStore })
  }
  return NextResponse.json({ ok: true, status: result.status, estSeconds: result.estSeconds ?? null }, { headers: noStore })
})
