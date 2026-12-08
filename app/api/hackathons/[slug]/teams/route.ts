import { NextResponse } from 'next/server'
import { requireSession } from '@/app/lib/auth-guards'
import { internalError } from '@/app/lib/errors/error-response'
import { getSession } from '@/app/lib/session'
import { createTeam, teamsAvailable } from '@/app/lib/hackathons/teams'
import { hackathonBySlug, scheduleTeamEffect, teamRateLimit, teamsView } from '@/app/lib/hackathons/team-web'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ slug: string }> }
const notFound = () => NextResponse.json({ error: 'Not found' }, { status: 404 })

/** Teams on a hackathon (names and counts for everyone; member names for members). 404 while teams are off. */
export async function GET(_req: Request, ctx: Ctx) {
  try {
    const { slug } = await ctx.params
    if (!(await teamsAvailable())) return notFound()
    const h = await hackathonBySlug(slug)
    if (!h) return notFound()
    const session = await getSession()
    return NextResponse.json(await teamsView(h, session?.discordId ?? null), { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (e) {
    return internalError(e, 'hackathon-teams', 'Unavailable', 503)
  }
}

/** Start a team (the caller becomes captain). */
export async function POST(req: Request, ctx: Ctx) {
  const auth = await requireSession()
  if (!auth.ok) return auth.response
  try {
    const { slug } = await ctx.params
    const h = await hackathonBySlug(slug)
    if (!h) return notFound()
    const limited = await teamRateLimit(auth.session.discordId)
    if (limited) return limited
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const r = await createTeam(h.id, auth.session.discordId, { name: body.name, pitch: body.pitch, lookingFor: body.lookingFor, open: body.open }, 'web')
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
    scheduleTeamEffect(r.effect)
    return NextResponse.json({ ok: true, teamId: r.teamId })
  } catch (e) {
    return internalError(e, 'hackathon-teams', 'Could not start the team')
  }
}
