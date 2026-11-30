import { after, NextResponse } from 'next/server'
import { liveTickForSession } from '@/app/lib/calls/live-announce-command'
import { songVoteEndTickSafe, songVoteTickWithRetick } from '@/app/lib/calls/song-vote-tick'
import { isRecorderAuthorized } from '@/app/lib/calls/recorder-auth'
import { handleLiveState, liveStateSchema } from '@/app/lib/calls/live-state'
import { welcomeForSessionId } from '@/app/lib/calls/welcome'
import { withErrorHandling } from '@/app/lib/errors/error-response'
import { ValidationError } from '@/app/lib/errors/api-errors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// The song vote may wait for the end of a song (up to ~27 s, capped to the duration) in after(), see song-vote-tick.ts.
export const maxDuration = 60

/**
 * POST /api/calls/recorder/live-state: the recorder's heartbeat for the live call view (who is in
 * the channel, the stream link once found, `ended` at stop). `Authorization: Bearer
 * $RECORDER_API_KEY`. 204 when the live view is switched off (the recorder then stops sending).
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
  const parsed = liveStateSchema.safeParse(body)
  if (!parsed.success) throw new ValidationError('Invalid live state')
  const out = await handleLiveState(parsed.data)
  if (out === 'off') return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
  // The "we're live" announcement and its reminder ride on the heartbeat (each is off unless switched on).
  if (out === 'ok') after(() => liveTickForSession(parsed.data.sessionId))
  // The house band song vote (calls.songVoteEnabled, off by default) rides on it too; it never throws.
  // The heartbeat that reports the end also stops the opening music (only with the vote on); a re-tick never does.
  if (out === 'ok') after(() => songVoteTickWithRetick(parsed.data.sessionId))
  else if (out === 'ended') after(() => songVoteEndTickSafe(parsed.data.sessionId))
  // The call welcome rides on the heartbeat answer: the recorder posts it in the voice channel chat (once per call, once the stream is live).
  const welcome = out === 'ok' ? await welcomeForSessionId(parsed.data.sessionId, { failed: parsed.data.welcomeFailed === true }) : null
  return NextResponse.json(welcome ? { welcome } : {}, { headers: { 'Cache-Control': 'no-store' } })
})
