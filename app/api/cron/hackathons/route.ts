import { NextRequest, NextResponse } from 'next/server'
import { isCronAuthorized } from '@/app/lib/cron-auth'
import { internalError } from '@/app/lib/errors/error-response'
import { runHackathonSources } from '@/app/lib/hackathons/sources/run'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 120

/**
 * GET /api/cron/hackathons: every 30 minutes (Vercel Cron, `Authorization: Bearer $CRON_SECRET`). Runs each
 * hackathon source whose switch is on, in production only (anywhere else a run is a dry run). Sources only
 * read and queue candidates for review; nothing is posted from here.
 */
export async function GET(request: NextRequest) {
  if (!isCronAuthorized(request.headers.get('authorization'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const results = await runHackathonSources()
    console.log('[cron/hackathons]', JSON.stringify(results.map((r) => ({ key: r.key, ok: r.ok, seen: r.seen, queued: r.queued, error: r.error }))))
    return NextResponse.json({ results })
  } catch (err) {
    return internalError(err, 'cron/hackathons', 'Hackathon run failed')
  }
}
