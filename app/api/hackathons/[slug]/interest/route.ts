import { NextResponse } from 'next/server'
import { requireSession } from '@/app/lib/auth-guards'
import { internalError } from '@/app/lib/errors/error-response'
import { removeInterest, setInterest } from '@/app/lib/hackathons/teams'
import { hackathonBySlug, scheduleTeamEffect, teamRateLimit } from '@/app/lib/hackathons/team-web'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ slug: string }> }

async function resolve(ctx: Ctx) {
  const auth = await requireSession()
  if (!auth.ok) return { response: auth.response }
  const { slug } = await ctx.params
  const h = await hackathonBySlug(slug)
  if (!h) return { response: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  const limited = await teamRateLimit(auth.session.discordId)
  if (limited) return { response: limited }
  return { discordId: auth.session.discordId, hackathonId: h.id }
}

/** "I'm in" / "looking for a team", with skills and a short note. */
export async function POST(req: Request, ctx: Ctx) {
  try {
    const r0 = await resolve(ctx)
    if ('response' in r0) return r0.response
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const r = await setInterest(r0.hackathonId, r0.discordId, { lookingForTeam: body.lookingForTeam !== false, skills: body.skills, note: body.note }, 'web')
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
    scheduleTeamEffect(r.effect)
    return NextResponse.json({ ok: true, lookingForTeam: r.lookingForTeam })
  } catch (e) {
    return internalError(e, 'hackathon-interest', 'Could not save that')
  }
}

/** Take back "I'm in". */
export async function DELETE(_req: Request, ctx: Ctx) {
  try {
    const r0 = await resolve(ctx)
    if ('response' in r0) return r0.response
    const r = await removeInterest(r0.hackathonId, r0.discordId, 'web')
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
    scheduleTeamEffect(r.effect)
    return NextResponse.json({ ok: true })
  } catch (e) {
    return internalError(e, 'hackathon-interest', 'Could not save that')
  }
}
