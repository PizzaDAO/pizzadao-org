import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getSession } from '@/app/lib/session'
import { isAdminDiscordId } from '@/app/lib/auth-guards'
import { loadSettings } from '@/app/lib/settings'
import { normalizeCrewId } from '@/app/lib/crew-id'
import { mayRun } from '@/app/lib/call-updates/command'
import { buildCrewScript, scheduledStartFor } from '@/app/lib/call-updates/sources'
import { findLiveSessionById } from '@/app/lib/calls/live-state'
import { callDay, callStartFor, scriptSeed, voiceFrom } from '@/app/lib/call-updates/run'
import { inspectClips, validDay } from '@/app/lib/call-updates/tts'
import { withErrorHandling } from '@/app/lib/errors/error-response'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const noStore = { 'Cache-Control': 'no-store' }
const querySchema = z.object({ crew: z.string().min(1).max(80), day: z.string().max(10).optional(), session: z.string().max(120).optional() })

/**
 * GET /api/calls/updates/preview?crew=<id>&day=<yyyy-mm-dd>: the script Metalhead would read for a crew
 * (same seed as the live run and the pre-render), how many of its clips are already rendered, and
 * playable links for the rendered ones only. Same people as /metalhead script (admins, the crew's
 * leads, live hosts). It never synthesizes: a preview costs nothing, and works on preview deploys
 * (text only there, since no clips exist).
 */
export const GET = withErrorHandling(async (request: Request) => {
  const session = await getSession().catch(() => null)
  if (!session?.discordId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: noStore })
  const url = new URL(request.url)
  const parsed = querySchema.safeParse({ crew: url.searchParams.get('crew') ?? '', day: url.searchParams.get('day') ?? undefined, session: url.searchParams.get('session') ?? undefined })
  if (!parsed.success) return NextResponse.json({ error: 'invalid' }, { status: 400, headers: noStore })
  const crewId = normalizeCrewId(parsed.data.crew)
  if (!crewId) return NextResponse.json({ error: 'invalid' }, { status: 400, headers: noStore })
  const [settings, admin] = await Promise.all([loadSettings(), isAdminDiscordId(session.discordId).catch(() => false)])
  // The live-session lookup is independent of the permission check; its result is only used after the check passes.
  const livePromise = parsed.data.session ? findLiveSessionById(settings, parsed.data.session).catch(() => null) : Promise.resolve(null)
  const allowed = await mayRun('script', { discordId: session.discordId, admin }, crewId, settings).catch((e) => {
    livePromise.catch(() => null)
    throw e
  })
  if (!allowed) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: noStore })

  // The same day rule as the pre-render and the live play: the scheduled event's start when the live call
  // belongs to an event, else the call's own start; with no live call, the given day (else today).
  const live = await livePromise
  const keyed = live ? await callStartFor(live.eventId, live.startedAt, scheduledStartFor) : new Date(`${validDay(parsed.data.day) ?? callDay(new Date())}T00:00:00Z`)
  const day = callDay(keyed)
  const script = await buildCrewScript(crewId, settings, undefined, { seed: scriptSeed(crewId, keyed) })
  if (script.kind === 'none') return NextResponse.json({ kind: 'none', reason: script.reason }, { headers: noStore })
  const clips = await inspectClips(script.sections.map((s) => ({ label: s.key, text: s.lines.join(' ') })), voiceFrom(settings), undefined, { day }).catch(() => ({ ready: 0, total: script.sections.length, audio: [] }))
  return NextResponse.json(
    {
      kind: 'script',
      crewLabel: script.crewLabel,
      text: script.text,
      estSeconds: script.estSeconds,
      dropped: script.dropped,
      sections: script.sections.map((s) => s.key),
      ready: clips.ready,
      total: clips.total,
      audio: clips.audio,
    },
    { headers: noStore },
  )
})
