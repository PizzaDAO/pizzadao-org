/**
 * The real dependencies of the hackathon buttons and /hackathon (wired in app/api/discord/interactions/route.ts):
 * the team service with via "discord", the switches, the per-member rate limit and the autocomplete lists.
 */
import { prisma } from '@/app/lib/db'
import { checkKeyedRateLimit } from '@/app/lib/rate-limit'
import { toggleEnabled } from '@/app/lib/settings/toggles'
import type { HackathonInteractionDeps, HackathonJob } from '@/app/lib/discord-interactions/hackathon'
import { runHackathonJob, type HackathonActionDeps, type HackathonSummary } from './discord-actions'
import { runTeamEffect } from './team-threads'
import { createTeam, joinTeam, leaveTeam, listTeams, myTeamOn, respondToRequest, setInterest, teamsAvailable } from './teams'
import { isUpcoming, publicHackathonWhere, sortUpcoming } from './view'

const iso = (d: Date | null) => (d ? d.toISOString() : null)
const summarySelect = { id: true, slug: true, title: true, startsAt: true, endsAt: true, submissionEndsAt: true } as const

type Row = { id: string; slug: string | null; title: string; startsAt: Date | null; endsAt: Date | null; submissionEndsAt: Date | null }
const open = (r: Row, now: Date) => isUpcoming({ startsAt: iso(r.startsAt), endsAt: iso(r.endsAt), submissionEndsAt: iso(r.submissionEndsAt) }, now)
const toSummary = (r: Row): HackathonSummary => ({ id: r.id, slug: r.slug as string, title: r.title, submissionEndsAt: r.submissionEndsAt })

/** Approved hackathons that have not ended, soonest deadline first. */
export async function upcomingHackathons(now = new Date()): Promise<HackathonSummary[]> {
  const rows = await prisma.hackathon.findMany({ where: publicHackathonWhere, select: summarySelect, orderBy: { createdAt: 'desc' }, take: 200 })
  const live = rows.filter((r) => open(r, now))
  const sorted = sortUpcoming(live.map((r) => ({ r, startsAt: iso(r.startsAt), endsAt: iso(r.endsAt), submissionEndsAt: iso(r.submissionEndsAt) })))
  return sorted.map((x) => toSummary(x.r))
}

export async function hackathonSummary(id: string, now = new Date()): Promise<HackathonSummary | null> {
  const r = await prisma.hackathon.findFirst({ where: { ...publicHackathonWhere, id }, select: summarySelect })
  return r && open(r, now) ? toSummary(r) : null
}

/** Autocomplete: upcoming hackathons, or teams of upcoming hackathons that take members. Empty while off. */
export async function hackathonChoices(kind: 'hackathon' | 'team', query: string): Promise<Array<{ name: string; value: string }>> {
  if (!(await teamsAvailable()) || !(await toggleEnabled('hackathons.commandEnabled'))) return []
  const q = query.trim().toLowerCase()
  const upcoming = await upcomingHackathons()
  if (kind === 'hackathon') {
    return upcoming
      .filter((h) => !q || h.title.toLowerCase().includes(q))
      .slice(0, 25)
      .map((h) => ({ name: h.title.slice(0, 100), value: h.id }))
  }
  const titles = new Map(upcoming.map((h) => [h.id, h.title]))
  if (titles.size === 0) return []
  const teams = await prisma.hackathonTeam.findMany({
    where: { hackathonId: { in: [...titles.keys()] }, status: { in: ['FORMING', 'ACTIVE'] }, ...(q ? { name: { contains: q, mode: 'insensitive' as const } } : {}) },
    select: { id: true, name: true, hackathonId: true },
    orderBy: { createdAt: 'desc' },
    take: 25,
  })
  return teams.map((t) => ({ name: `${t.name} · ${titles.get(t.hackathonId) ?? ''}`.slice(0, 100), value: t.id }))
}

export function hackathonActionDeps(appUrl: string): HackathonActionDeps {
  return {
    teamsOn: teamsAvailable,
    commandOn: () => toggleEnabled('hackathons.commandEnabled'),
    rateLimit: async (discordId) => {
      const r = await checkKeyedRateLimit('hackathon-team', discordId)
      return r.success ? null : new Date(r.reset)
    },
    hackathon: (id) => hackathonSummary(id),
    upcoming: () => upcomingHackathons(),
    setInterest: (hackathonId, discordId, looking) => setInterest(hackathonId, discordId, { lookingForTeam: looking }, 'discord'),
    createTeam: (hackathonId, discordId, input) => createTeam(hackathonId, discordId, input, 'discord'),
    joinTeam: (teamId, discordId) => joinTeam(teamId, discordId, 'discord'),
    leaveTeam: (teamId, discordId) => leaveTeam(teamId, discordId, 'discord'),
    respond: (teamId, captainId, discordId, accept) => respondToRequest(teamId, captainId, discordId, accept, 'discord'),
    listTeams,
    myTeamOn,
    effect: (e) => runTeamEffect(e),
    appUrl,
  }
}

/** Handler deps for handle.ts: `schedule` runs the job after the response (route: after()). */
export function hackathonInteractionDeps(appUrl: string, schedule: (fn: () => Promise<void>) => void): HackathonInteractionDeps {
  return {
    defer: (job: HackathonJob) => schedule(() => runHackathonJob(job, hackathonActionDeps(appUrl))),
    choices: hackathonChoices,
  }
}
