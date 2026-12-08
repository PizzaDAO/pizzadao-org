/**
 * The website side of hackathon teams: what /hackathons/<slug> shows about teams and who is looking, and the
 * small helpers the team routes share. Privacy: logged out (or signed in without a member record), only team
 * names, pitches and counts; registered members also see member names (with profile links) and the members looking for a team; a team's captain also sees the Discord
 * ids of their own roster and requests (to act on them). Nothing else leaves through here.
 */
import { after, NextResponse } from 'next/server'
import { prisma } from '@/app/lib/db'
import { memberNamesByDiscordId } from '@/app/lib/member-names'
import { findMemberIdByDiscordId } from '@/app/lib/member-utils'
import { checkKeyedRateLimit, rateLimitResponse } from '@/app/lib/rate-limit'
import { publicHackathonWhere, isUpcoming } from './view'
import { listTeams, myTeamOn, type TeamEffect } from './teams'
import { runTeamEffect } from './team-threads'

export const SLUG = /^[a-z0-9-]{1,80}$/

/** The approved hackathon behind a public slug (null if none). */
export async function hackathonBySlug(slug: string) {
  if (!SLUG.test(slug)) return null
  return prisma.hackathon.findFirst({ where: { ...publicHackathonWhere, slug }, select: { id: true, teamMax: true, startsAt: true, endsAt: true, submissionEndsAt: true } })
}

/** 429 once a member has made too many team changes this minute (shared with the Discord buttons). */
export async function teamRateLimit(discordId: string): Promise<NextResponse | null> {
  const r = await checkKeyedRateLimit('hackathon-team', discordId)
  return r.success ? null : rateLimitResponse(r)
}

/** Run a change's Discord side after the response. */
export function scheduleTeamEffect(effect: TeamEffect | undefined) {
  if (!effect) return
  const run = () => runTeamEffect(effect)
  try {
    after(run)
  } catch {
    void run()
  }
}

export interface MemberRef {
  name: string
  memberId: string | null
  /** Only for the captain viewing their own team. */
  discordId?: string
  captain?: boolean
}

export interface TeamCard {
  id: string
  name: string
  pitch: string | null
  open: boolean
  lookingFor: string[]
  status: string
  size: number
  /** Logged in only. */
  members?: MemberRef[]
  /** The captain viewing their own team: people waiting for an answer. */
  requests?: MemberRef[]
}

export interface TeamsView {
  open: boolean
  signedIn: boolean
  /** Signed in AND a registered PizzaDAO member: only then are people shown (and can act). */
  member: boolean
  cap: number | null
  teams: TeamCard[]
  /** Logged in only: members who said they are looking for a team. */
  looking?: Array<{ name: string; memberId: string | null; skills: string[]; note: string | null }>
  me?: { interest: { lookingForTeam: boolean; skills: string[]; note: string | null } | null; teamId: string | null; status: string | null; captainOf: string | null }
}

const iso = (d: Date | null) => (d ? d.toISOString() : null)

export async function teamsView(h: { id: string; teamMax: number | null; startsAt: Date | null; endsAt: Date | null; submissionEndsAt: Date | null }, viewer: string | null, now = new Date()): Promise<TeamsView> {
  const teams = await listTeams(h.id)
  const open = isUpcoming({ startsAt: iso(h.startsAt), endsAt: iso(h.endsAt), submissionEndsAt: iso(h.submissionEndsAt) }, now)
  // Names, profile links and "looking for a team" notes are for registered members only: a session without a
  // member record (not onboarded yet) gets the logged-out view.
  const member = !!viewer && !!(await findMemberIdByDiscordId(viewer).catch(() => null))
  const base = { open, signedIn: !!viewer, member, cap: h.teamMax }
  if (!viewer || !member) {
    return { ...base, teams: teams.map((t) => ({ id: t.id, name: t.name, pitch: t.pitch, open: t.open, lookingFor: t.lookingFor, status: t.status, size: t.members.filter((m) => m.status === 'ACTIVE').length })) }
  }
  const [interests, mine, myInterest] = await Promise.all([
    prisma.hackathonInterest.findMany({ where: { hackathonId: h.id, lookingForTeam: true }, orderBy: { createdAt: 'asc' }, take: 100, select: { discordId: true, skills: true, note: true } }),
    myTeamOn(h.id, viewer),
    prisma.hackathonInterest.findUnique({ where: { hackathonId_discordId: { hackathonId: h.id, discordId: viewer } }, select: { lookingForTeam: true, skills: true, note: true } }),
  ])
  const ids = [...teams.flatMap((t) => t.members.map((m) => m.discordId)), ...interests.map((i) => i.discordId)]
  const names = await memberNamesByDiscordId(ids)
  const ref = (discordId: string, reveal: boolean): MemberRef => {
    const n = names.get(discordId)
    return { name: n?.name ?? 'A PizzaDAO member', memberId: n?.memberId ?? null, ...(reveal ? { discordId } : {}) }
  }
  const captainOf = teams.find((t) => t.captainDiscordId === viewer && t.members.some((m) => m.discordId === viewer && m.status === 'ACTIVE'))?.id ?? null
  return {
    ...base,
    teams: teams.map((t) => {
      const own = t.id === captainOf
      const active = t.members.filter((m) => m.status === 'ACTIVE')
      return {
        id: t.id,
        name: t.name,
        pitch: t.pitch,
        open: t.open,
        lookingFor: t.lookingFor,
        status: t.status,
        size: active.length,
        members: active.map((m) => ({ ...ref(m.discordId, own), captain: m.discordId === t.captainDiscordId })),
        ...(own ? { requests: t.members.filter((m) => m.status === 'REQUESTED').map((m) => ref(m.discordId, true)) } : {}),
      }
    }),
    looking: interests.map((i) => ({ ...ref(i.discordId, false), skills: i.skills, note: i.note })),
    me: { interest: myInterest, teamId: mine?.teamId ?? null, status: mine?.status ?? null, captainOf },
  }
}
