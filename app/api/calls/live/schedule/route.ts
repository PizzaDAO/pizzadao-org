import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getSession } from '@/app/lib/session'
import { rejectUnsafeWrite } from '@/app/lib/admin-guard'
import { loadSettings } from '@/app/lib/settings'
import { resolveToggle } from '@/app/lib/settings/toggles'
import { findLiveSessionById } from '@/app/lib/calls/live-state'
import { liveAccess } from '@/app/lib/calls/live-access'
import { loadPostFilter } from '@/app/lib/calls/post-filters'
import { normalizeCrewId } from '@/app/lib/crew-id'
import { updatesEnabled, postChatLinkChecked } from '@/app/lib/call-updates/run'
import { weekSchedule } from '@/app/lib/call-updates/sources'
import { scheduleChatText, scheduleEntries } from '@/app/lib/call-updates/schedule'
import { withErrorHandling } from '@/app/lib/errors/error-response'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const noStore = { 'Cache-Control': 'no-store' }
const bodySchema = z.object({ sessionId: z.string().min(1).max(120) })

/**
 * POST /api/calls/live/schedule: a live host has Metalhead post this week's crew calls (and the calendar
 * link) in the call's chat. The calendar button on the host checklist. Production only; the text holds
 * crew names, times and one link, and never pings anyone.
 */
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
  if (!updatesEnabled(settings, process.env) || !resolveToggle('calls.updatesScheduleChatEnabled', settings)) return NextResponse.json({ error: 'disabled' }, { status: 409, headers: noStore })
  if (process.env.VERCEL_ENV !== 'production') return NextResponse.json({ error: 'preview' }, { status: 409, headers: noStore })
  const live = await findLiveSessionById(settings, parsed.data.sessionId)
  if (!live?.channelId || !live.crewId || live.hidden) return NextResponse.json({ error: 'not-live' }, { status: 409, headers: noStore })

  const now = new Date()
  let filter
  try {
    filter = await loadPostFilter()
  } catch {
    return NextResponse.json({ error: 'filter-unreadable' }, { status: 409, headers: noStore })
  }
  const events = await weekSchedule(now).catch(() => null)
  if (!events) return NextResponse.json({ error: 'failed' }, { status: 502, headers: noStore })
  const entries = scheduleEntries(events, { filter, now, ownCrewId: normalizeCrewId(live.crewId) })
  const text = scheduleChatText(entries, settings.get('calls.updatesCalendarUrl'))
  if (!text) return NextResponse.json({ error: 'empty' }, { status: 409, headers: noStore })
  // Report the truth: a missing token or a refused post is an error the host sees, never "posted".
  const posted = await postChatLinkChecked(live.channelId, text)
  if (posted === 'no-token') return NextResponse.json({ error: 'no-token' }, { status: 503, headers: noStore })
  if (posted !== 'ok') return NextResponse.json({ error: 'failed' }, { status: 502, headers: noStore })
  return NextResponse.json({ ok: true, calls: entries.length }, { headers: noStore })
})
