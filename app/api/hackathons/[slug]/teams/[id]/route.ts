import { NextResponse } from 'next/server'
import { requireSession } from '@/app/lib/auth-guards'
import { internalError } from '@/app/lib/errors/error-response'
import { prisma } from '@/app/lib/db'
import { captainAction, joinTeam, leaveTeam, respondToRequest } from '@/app/lib/hackathons/teams'
import { hackathonBySlug, scheduleTeamEffect, teamRateLimit } from '@/app/lib/hackathons/team-web'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ slug: string; id: string }> }

const ACTIONS = ['join', 'leave', 'accept', 'decline', 'remove', 'transfer', 'withdraw', 'settings'] as const
type Action = (typeof ACTIONS)[number]
const SNOWFLAKE = /^\d{15,25}$/

/**
 * One team action for the signed-in member: join (or ask to), leave; the captain also accepts or declines a
 * request, removes a member, hands over the captaincy, withdraws the team or changes its settings. The rules
 * live in app/lib/hackathons/teams.ts (shared with the Discord buttons).
 */
export async function POST(req: Request, ctx: Ctx) {
  const auth = await requireSession()
  if (!auth.ok) return auth.response
  try {
    const { slug, id } = await ctx.params
    const h = await hackathonBySlug(slug)
    if (!h || !/^[a-z0-9]{10,40}$/.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    // The team must belong to this hackathon (the URL names both).
    const team = await prisma.hackathonTeam.findUnique({ where: { id }, select: { hackathonId: true } })
    if (!team || team.hackathonId !== h.id) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const limited = await teamRateLimit(auth.session.discordId)
    if (limited) return limited
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const action = body.action as Action
    if (!ACTIONS.includes(action)) return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
    const me = auth.session.discordId
    const target = typeof body.discordId === 'string' && SNOWFLAKE.test(body.discordId) ? body.discordId : null
    if (['accept', 'decline', 'remove', 'transfer'].includes(action) && !target) return NextResponse.json({ error: 'Pick a member' }, { status: 400 })
    const r =
      action === 'join'
        ? await joinTeam(id, me, 'web')
        : action === 'leave'
          ? await leaveTeam(id, me, 'web')
          : action === 'accept' || action === 'decline'
            ? await respondToRequest(id, me, target as string, action === 'accept', 'web')
            : action === 'settings'
              ? await captainAction(id, me, { kind: 'settings', open: body.open, pitch: body.pitch, lookingFor: body.lookingFor }, 'web')
              : action === 'withdraw'
                ? await captainAction(id, me, { kind: 'withdraw' }, 'web')
                : await captainAction(id, me, { kind: action, discordId: target as string }, 'web')
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
    scheduleTeamEffect(r.effect)
    return NextResponse.json({ ok: true, ...('status' in r ? { status: r.status } : {}) })
  } catch (e) {
    return internalError(e, 'hackathon-team', 'Could not do that')
  }
}
