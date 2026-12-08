/**
 * Team forming for approved hackathons (plans/done/pepperoni-60431.md section 8, phase P4). One service
 * for the web page, the Discord buttons and /hackathon, so every path has the same rules and the same audit
 * (HackathonEvent, via "web" or "discord"):
 *
 *   - "I'm in" / "looking for a team" (HackathonInterest), one row per member and hackathon;
 *   - start a team (the starter is captain), join (open team) or ask to join (the captain accepts or declines);
 *   - leave (a leaving captain hands over to the longest-serving member, or the team is withdrawn when nobody
 *     is left), the captain removes a member, hands over the captaincy, or withdraws the team.
 *
 * Rules: needs hackathons.enabled and hackathons.teamsEnabled; only approved hackathons that have not ended;
 * only onboarded members; at most one live team (ACTIVE or REQUESTED) per member and hackathon (also a
 * partial unique index in the database); at most teamMax (else hackathons.maxTeamSize) active members; a
 * submitted team is locked. Joins on one team are serialized with a row lock, so two joins cannot both
 * take the last seat.
 *
 * Nothing here talks to Discord: each change returns a TeamEffect (who to add to or remove from the team
 * thread) that the caller runs after the response (./team-threads.ts runTeamEffect).
 */
import type { HackathonTeam, Prisma } from '@prisma/client'
import { prisma } from '@/app/lib/db'
import { getSetting } from '@/app/lib/settings'
import { toggleEnabled } from '@/app/lib/settings/toggles'
import { findMemberIdByDiscordId } from '@/app/lib/member-utils'
import type { ServiceResult } from './service'
import { isUpcoming, publicHackathonWhere } from './view'

export const SKILLS = ['builder', 'designer', 'pm', 'marketing', 'any'] as const
export type Skill = (typeof SKILLS)[number]
export type Via = 'web' | 'discord'

/** Live membership: holds a seat (ACTIVE) or is waiting for the captain (REQUESTED). */
export const LIVE = ['ACTIVE', 'REQUESTED'] as const
const OPEN_TEAM_STATUSES = ['FORMING', 'ACTIVE'] as const

/** What to do on Discord after a change (team thread members, the join request card, the post's counts). */
export interface TeamEffect {
  hackathonId: string
  /** Absent for interest changes (only the post's counts change). */
  teamId?: string
  add?: string[]
  remove?: string[]
  /** Someone asked to join a team that needs the captain's OK. */
  requestFrom?: string
}

const fail = (status: number, error: string) => ({ ok: false as const, status, error })

const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

export function cleanSkills(v: unknown): Skill[] {
  if (!Array.isArray(v)) return []
  return [...new Set(v.filter((s): s is Skill => typeof s === 'string' && (SKILLS as readonly string[]).includes(s)))]
}

/** Both switches: the public pages and team forming. Never throws (a failed read is off). */
export async function teamsAvailable(): Promise<boolean> {
  try {
    return (await toggleEnabled('hackathons.enabled')) && (await toggleEnabled('hackathons.teamsEnabled'))
  } catch {
    return false
  }
}

async function gate(discordId: string): Promise<{ ok: true; memberId: string } | { ok: false; status: number; error: string }> {
  if (!(await teamsAvailable())) return fail(403, 'Hackathon teams are not open yet')
  if (!/^\d{15,25}$/.test(discordId)) return fail(400, 'Bad Discord id')
  const memberId = await findMemberIdByDiscordId(discordId).catch(() => null)
  if (!memberId) return fail(403, 'Finish joining PizzaDAO first, then you can join a hackathon team')
  return { ok: true, memberId: String(memberId) }
}

type OpenHackathon = { id: string; title: string; slug: string | null; teamMax: number | null }

/** An approved, public hackathon that has not ended yet. */
async function openHackathon(hackathonId: string, now: Date): Promise<OpenHackathon | null> {
  const h = await prisma.hackathon.findFirst({
    where: { ...publicHackathonWhere, id: hackathonId },
    select: { id: true, title: true, slug: true, teamMax: true, startsAt: true, endsAt: true, submissionEndsAt: true },
  })
  if (!h) return null
  const iso = (d: Date | null) => (d ? d.toISOString() : null)
  if (!isUpcoming({ startsAt: iso(h.startsAt), endsAt: iso(h.endsAt), submissionEndsAt: iso(h.submissionEndsAt) }, now)) return null
  return { id: h.id, title: h.title, slug: h.slug, teamMax: h.teamMax }
}

async function teamCap(h: { teamMax: number | null }): Promise<number> {
  if (h.teamMax && h.teamMax > 0) return h.teamMax
  try {
    return await getSetting('hackathons.maxTeamSize')
  } catch {
    return 6
  }
}

async function audit(db: Pick<typeof prisma, 'hackathonEvent'>, hackathonId: string, teamId: string | null, actor: string, kind: string, via: Via, data?: Prisma.InputJsonValue) {
  await db.hackathonEvent.create({ data: { hackathonId, teamId, actor, kind, via, ...(data === undefined ? {} : { data }) } })
}

const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === 'P2002'

/**
 * Lock the team row for the rest of the transaction (joins, accepts, leaves and captain actions on one team run
 * one at a time) and return it as it is now: every decision is made on this row, never on a read from before the lock.
 */
async function lockTeam(tx: Prisma.TransactionClient, teamId: string): Promise<TeamRow | null> {
  // $executeRaw: a void SELECT through the row-returning helper fails on the Neon adapter (see discord-post.ts).
  await tx.$executeRaw`SELECT 1 FROM "HackathonTeam" WHERE "id" = ${teamId} FOR UPDATE`
  return tx.hackathonTeam.findUnique({ where: { id: teamId }, select: TEAM_SELECT })
}

// ---------------------------------------------------------------- interest ---

export interface InterestInput {
  lookingForTeam?: boolean
  skills?: unknown
  note?: unknown
}

export async function setInterest(hackathonId: string, discordId: string, input: InterestInput, via: Via, now = new Date()): Promise<ServiceResult<{ lookingForTeam: boolean; effect: TeamEffect }>> {
  const g = await gate(discordId)
  if (!g.ok) return g
  const h = await openHackathon(hackathonId, now)
  if (!h) return fail(404, 'That hackathon is not open for teams')
  const onTeam = await prisma.hackathonTeamMember.findFirst({ where: { hackathonId, discordId, status: { in: [...LIVE] } }, select: { teamId: true } })
  // Already on a team: "I'm in" is recorded, "looking for a team" is not true any more.
  const lookingForTeam = onTeam ? false : input.lookingForTeam !== false
  const skills = input.skills === undefined ? undefined : cleanSkills(input.skills)
  const note = input.note === undefined ? undefined : clean(input.note, 200) || null
  await prisma.hackathonInterest.upsert({
    where: { hackathonId_discordId: { hackathonId, discordId } },
    create: { hackathonId, discordId, lookingForTeam, skills: skills ?? [], note: note ?? null },
    update: { lookingForTeam, ...(skills ? { skills } : {}), ...(note !== undefined ? { note } : {}) },
  })
  await audit(prisma, hackathonId, null, discordId, 'interest', via, { lookingForTeam })
  return { ok: true, lookingForTeam, effect: { hackathonId } }
}

export async function removeInterest(hackathonId: string, discordId: string, via: Via): Promise<ServiceResult<{ effect: TeamEffect }>> {
  const g = await gate(discordId)
  if (!g.ok) return g
  const r = await prisma.hackathonInterest.deleteMany({ where: { hackathonId, discordId } })
  if (r.count > 0) await audit(prisma, hackathonId, null, discordId, 'interest_removed', via)
  return { ok: true, effect: { hackathonId } }
}

// ------------------------------------------------------------------- teams ---

export interface CreateTeamInput {
  name?: unknown
  pitch?: unknown
  lookingFor?: unknown
  open?: unknown
}

export function validateTeamInput(input: CreateTeamInput): { ok: true; name: string; pitch: string | null; lookingFor: Skill[]; open: boolean } | { ok: false; status: number; error: string } {
  const name = clean(input.name, 60)
  if (name.length < 2) return fail(400, 'Give the team a name (2 to 60 characters)')
  return { ok: true, name, pitch: clean(input.pitch, 500) || null, lookingFor: cleanSkills(input.lookingFor), open: input.open !== false }
}

export async function createTeam(hackathonId: string, discordId: string, input: CreateTeamInput, via: Via, now = new Date()): Promise<ServiceResult<{ teamId: string; effect: TeamEffect }>> {
  const v = validateTeamInput(input)
  if (!v.ok) return v
  const g = await gate(discordId)
  if (!g.ok) return g
  const h = await openHackathon(hackathonId, now)
  if (!h) return fail(404, 'That hackathon is not open for teams')
  const busy = await prisma.hackathonTeamMember.findFirst({ where: { hackathonId, discordId, status: { in: [...LIVE] } }, select: { teamId: true } })
  if (busy) return fail(409, 'You are already on a team for this hackathon (or waiting to join one). Leave it first.')
  try {
    const team = await prisma.hackathonTeam.create({
      data: {
        hackathonId,
        name: v.name,
        pitch: v.pitch,
        lookingFor: v.lookingFor,
        open: v.open,
        captainDiscordId: discordId,
        status: 'FORMING',
        members: { create: [{ discordId, hackathonId, status: 'ACTIVE', role: 'captain' }] },
      },
      select: { id: true },
    })
    await prisma.hackathonInterest.updateMany({ where: { hackathonId, discordId }, data: { lookingForTeam: false } })
    await audit(prisma, hackathonId, team.id, discordId, 'team_created', via, { name: v.name, open: v.open })
    return { ok: true, teamId: team.id, effect: { hackathonId, teamId: team.id, add: [discordId] } }
  } catch (e) {
    if (isUniqueViolation(e)) return fail(409, 'You are already on a team for this hackathon')
    throw e
  }
}

type TeamRow = Pick<HackathonTeam, 'id' | 'hackathonId' | 'name' | 'captainDiscordId' | 'status' | 'open'>
const TEAM_SELECT = { id: true, hackathonId: true, name: true, captainDiscordId: true, status: true, open: true } as const

async function loadTeam(teamId: string): Promise<TeamRow | null> {
  if (!/^[a-z0-9]{10,40}$/.test(teamId)) return null
  return prisma.hackathonTeam.findUnique({ where: { id: teamId }, select: TEAM_SELECT })
}

const isOpenStatus = (s: string) => (OPEN_TEAM_STATUSES as readonly string[]).includes(s)

export async function joinTeam(teamId: string, discordId: string, via: Via, now = new Date()): Promise<ServiceResult<{ status: 'ACTIVE' | 'REQUESTED'; teamName: string; effect: TeamEffect }>> {
  const g = await gate(discordId)
  if (!g.ok) return g
  const team = await loadTeam(teamId)
  if (!team) return fail(404, 'Team not found')
  if (!isOpenStatus(team.status)) return fail(409, 'This team is not taking new members')
  const h = await openHackathon(team.hackathonId, now)
  if (!h) return fail(404, 'That hackathon is not open for teams')
  const cap = await teamCap(h)
  try {
    const r = await prisma.$transaction(async (tx) => {
      // Decide on the row as it is once locked: the team may have been withdrawn, submitted or switched to approval meanwhile.
      const fresh = await lockTeam(tx, teamId)
      if (!fresh || !isOpenStatus(fresh.status)) return fail(409, 'This team is not taking new members')
      const mine = await tx.hackathonTeamMember.findUnique({ where: { teamId_discordId: { teamId, discordId } }, select: { status: true } })
      if (mine?.status === 'ACTIVE') return fail(409, 'You are already on this team')
      if (mine?.status === 'REQUESTED') return fail(409, 'You already asked to join; the captain will answer')
      if (mine?.status === 'REMOVED') return fail(403, 'The captain has not let you onto this team')
      const elsewhere = await tx.hackathonTeamMember.findFirst({ where: { hackathonId: fresh.hackathonId, discordId, status: { in: [...LIVE] } }, select: { teamId: true } })
      if (elsewhere) return fail(409, 'You are already on a team for this hackathon (or waiting to join one). Leave it first.')
      const seats = await tx.hackathonTeamMember.count({ where: { teamId, status: 'ACTIVE' } })
      if (seats >= cap) return fail(409, `This team is full (${cap} people)`)
      const status = fresh.open ? ('ACTIVE' as const) : ('REQUESTED' as const)
      if (mine) await tx.hackathonTeamMember.update({ where: { teamId_discordId: { teamId, discordId } }, data: { status, role: null, joinedAt: now, leftAt: null } })
      else await tx.hackathonTeamMember.create({ data: { teamId, discordId, hackathonId: fresh.hackathonId, status } })
      if (status === 'ACTIVE') await tx.hackathonInterest.updateMany({ where: { hackathonId: fresh.hackathonId, discordId }, data: { lookingForTeam: false } })
      await audit(tx, fresh.hackathonId, teamId, discordId, status === 'ACTIVE' ? 'joined' : 'requested', via)
      return { ok: true as const, status, name: fresh.name }
    })
    if (!r.ok) return r
    const effect: TeamEffect = r.status === 'ACTIVE' ? { hackathonId: team.hackathonId, teamId, add: [discordId] } : { hackathonId: team.hackathonId, teamId, requestFrom: discordId }
    return { ok: true, status: r.status, teamName: r.name, effect }
  } catch (e) {
    if (isUniqueViolation(e)) return fail(409, 'You are already on a team for this hackathon')
    throw e
  }
}

/** The captain accepts or declines a join request. The captain check runs on the locked row (no acting after a hand-over). */
export async function respondToRequest(teamId: string, captainId: string, discordId: string, accept: boolean, via: Via): Promise<ServiceResult<{ teamName: string; effect: TeamEffect }>> {
  const g = await gate(captainId)
  if (!g.ok) return g
  const team = await loadTeam(teamId)
  if (!team) return fail(404, 'Team not found')
  const h = await prisma.hackathon.findUnique({ where: { id: team.hackathonId }, select: { teamMax: true } })
  const cap = await teamCap({ teamMax: h?.teamMax ?? null })
  const now = new Date()
  const r = await prisma.$transaction(async (tx) => {
    const fresh = await lockTeam(tx, teamId)
    if (!fresh) return fail(404, 'Team not found')
    if (fresh.captainDiscordId !== captainId) return fail(403, 'Only the team captain can answer join requests')
    if (accept && !isOpenStatus(fresh.status)) return fail(409, 'This team is not taking new members')
    const row = await tx.hackathonTeamMember.findUnique({ where: { teamId_discordId: { teamId, discordId } }, select: { status: true } })
    if (row?.status !== 'REQUESTED') return fail(409, 'That request was already answered or withdrawn')
    if (accept) {
      const seats = await tx.hackathonTeamMember.count({ where: { teamId, status: 'ACTIVE' } })
      if (seats >= cap) return fail(409, `The team is full (${cap} people)`)
      await tx.hackathonTeamMember.update({ where: { teamId_discordId: { teamId, discordId } }, data: { status: 'ACTIVE', joinedAt: now } })
      await tx.hackathonInterest.updateMany({ where: { hackathonId: fresh.hackathonId, discordId }, data: { lookingForTeam: false } })
    } else {
      await tx.hackathonTeamMember.update({ where: { teamId_discordId: { teamId, discordId } }, data: { status: 'REMOVED', leftAt: now } })
    }
    await audit(tx, fresh.hackathonId, teamId, captainId, accept ? 'accepted' : 'declined', via, { discordId })
    return { ok: true as const, name: fresh.name }
  })
  if (!r.ok) return r
  return { ok: true, teamName: r.name, effect: { hackathonId: team.hackathonId, teamId, ...(accept ? { add: [discordId] } : {}) } }
}

/**
 * Leave a team (or take back a join request). Decided on the locked row: a leaving captain hands over to the
 * longest-serving active member, and whenever nobody holds a seat afterwards the team is withdrawn (pending
 * requests lapse). A submitted team is locked.
 */
export async function leaveTeam(teamId: string, discordId: string, via: Via): Promise<ServiceResult<{ teamName: string; withdrawn: boolean; newCaptain: string | null; effect: TeamEffect }>> {
  const g = await gate(discordId)
  if (!g.ok) return g
  const team = await loadTeam(teamId)
  if (!team) return fail(404, 'Team not found')
  const now = new Date()
  const r = await prisma.$transaction(async (tx) => {
    const fresh = await lockTeam(tx, teamId)
    if (!fresh) return fail(404, 'Team not found')
    if (fresh.status === 'SUBMITTED') return fail(409, 'This team has submitted its project: ask a hackathon reviewer to change the roster')
    const row = await tx.hackathonTeamMember.findUnique({ where: { teamId_discordId: { teamId, discordId } }, select: { status: true } })
    if (!row || !(LIVE as readonly string[]).includes(row.status)) return fail(409, 'You are not on this team')
    await tx.hackathonTeamMember.update({ where: { teamId_discordId: { teamId, discordId } }, data: { status: 'LEFT', leftAt: now, role: null } })
    let newCaptain: string | null = null
    let withdrawn = false
    if (row.status === 'ACTIVE' && fresh.status !== 'WITHDRAWN') {
      const next = await tx.hackathonTeamMember.findFirst({ where: { teamId, status: 'ACTIVE', discordId: { not: discordId } }, orderBy: { joinedAt: 'asc' }, select: { discordId: true } })
      if (!next) {
        withdrawn = true
        await tx.hackathonTeamMember.updateMany({ where: { teamId, status: 'REQUESTED' }, data: { status: 'LEFT', leftAt: now } })
        await tx.hackathonTeam.update({ where: { id: teamId }, data: { status: 'WITHDRAWN' } })
        await audit(tx, fresh.hackathonId, teamId, discordId, 'withdrawn', via, { reason: 'last member left' })
      } else if (fresh.captainDiscordId === discordId) {
        newCaptain = next.discordId
        await tx.hackathonTeam.update({ where: { id: teamId }, data: { captainDiscordId: next.discordId } })
        await tx.hackathonTeamMember.update({ where: { teamId_discordId: { teamId, discordId: next.discordId } }, data: { role: 'captain' } })
        await audit(tx, fresh.hackathonId, teamId, discordId, 'captain_changed', via, { to: next.discordId })
      }
    }
    await audit(tx, fresh.hackathonId, teamId, discordId, 'left', via, { was: row.status })
    return { ok: true as const, newCaptain, withdrawn, wasActive: row.status === 'ACTIVE', name: fresh.name }
  })
  if (!r.ok) return r
  return { ok: true, teamName: r.name, withdrawn: r.withdrawn, newCaptain: r.newCaptain, effect: { hackathonId: team.hackathonId, teamId, ...(r.wasActive ? { remove: [discordId] } : {}) } }
}

/** Captain actions on the roster: remove a member, hand over the captaincy, withdraw the team, or change its settings. */
export async function captainAction(
  teamId: string,
  captainId: string,
  action: { kind: 'remove'; discordId: string } | { kind: 'transfer'; discordId: string } | { kind: 'withdraw' } | { kind: 'settings'; open?: unknown; pitch?: unknown; lookingFor?: unknown },
  via: Via,
): Promise<ServiceResult<{ effect: TeamEffect }>> {
  const g = await gate(captainId)
  if (!g.ok) return g
  const team = await loadTeam(teamId)
  if (!team) return fail(404, 'Team not found')
  const now = new Date()
  const base = { hackathonId: team.hackathonId, teamId }
  let settings: Prisma.HackathonTeamUpdateInput | null = null
  if (action.kind === 'settings') {
    settings = {}
    if (action.open !== undefined) settings.open = action.open === true
    if (action.pitch !== undefined) settings.pitch = clean(action.pitch, 500) || null
    if (action.lookingFor !== undefined) settings.lookingFor = cleanSkills(action.lookingFor)
    if (Object.keys(settings).length === 0) return fail(400, 'Nothing to change')
  }
  return prisma.$transaction(async (tx) => {
    // The captain check runs on the locked row: an old captain cannot act after a hand-over.
    const fresh = await lockTeam(tx, teamId)
    if (!fresh) return fail(404, 'Team not found')
    if (fresh.captainDiscordId !== captainId) return fail(403, 'Only the team captain can do that')
    if (fresh.status === 'SUBMITTED' || fresh.status === 'WITHDRAWN') return fail(409, 'This team can no longer be changed here')
    if (action.kind === 'settings') {
      const data = settings as Prisma.HackathonTeamUpdateInput
      await tx.hackathonTeam.update({ where: { id: teamId }, data })
      await audit(tx, fresh.hackathonId, teamId, captainId, 'team_edited', via, { fields: Object.keys(data) })
      return { ok: true as const, effect: base }
    }
    if (action.kind === 'withdraw') {
      const live = await tx.hackathonTeamMember.findMany({ where: { teamId, status: { in: [...LIVE] } }, select: { discordId: true, status: true } })
      await tx.hackathonTeamMember.updateMany({ where: { teamId, status: { in: [...LIVE] } }, data: { status: 'LEFT', leftAt: now } })
      await tx.hackathonTeam.update({ where: { id: teamId }, data: { status: 'WITHDRAWN' } })
      await audit(tx, fresh.hackathonId, teamId, captainId, 'withdrawn', via, { members: live.length })
      return { ok: true as const, effect: { ...base, remove: live.filter((m) => m.status === 'ACTIVE' && m.discordId !== captainId).map((m) => m.discordId) } }
    }
    if (action.discordId === captainId) return fail(400, action.kind === 'remove' ? 'Use Leave to leave your own team' : 'You are already the captain')
    const row = await tx.hackathonTeamMember.findUnique({ where: { teamId_discordId: { teamId, discordId: action.discordId } }, select: { status: true } })
    if (row?.status !== 'ACTIVE') return fail(404, 'That person is not on the team')
    if (action.kind === 'remove') {
      await tx.hackathonTeamMember.update({ where: { teamId_discordId: { teamId, discordId: action.discordId } }, data: { status: 'REMOVED', leftAt: now, role: null } })
      await audit(tx, fresh.hackathonId, teamId, captainId, 'removed', via, { discordId: action.discordId })
      return { ok: true as const, effect: { ...base, remove: [action.discordId] } }
    }
    await tx.hackathonTeam.update({ where: { id: teamId }, data: { captainDiscordId: action.discordId } })
    await tx.hackathonTeamMember.update({ where: { teamId_discordId: { teamId, discordId: captainId } }, data: { role: null } })
    await tx.hackathonTeamMember.update({ where: { teamId_discordId: { teamId, discordId: action.discordId } }, data: { role: 'captain' } })
    await audit(tx, fresh.hackathonId, teamId, captainId, 'captain_changed', via, { to: action.discordId })
    return { ok: true as const, effect: base }
  })
}

// ------------------------------------------------------------------- reads ---

export interface TeamView {
  id: string
  name: string
  pitch: string | null
  open: boolean
  lookingFor: string[]
  status: string
  captainDiscordId: string
  members: Array<{ discordId: string; role: string | null; status: string }>
}

/** Teams of a hackathon still in the running (not withdrawn), with their live members. Oldest first. */
export async function listTeams(hackathonId: string): Promise<TeamView[]> {
  const rows = await prisma.hackathonTeam.findMany({
    where: { hackathonId, status: { not: 'WITHDRAWN' } },
    orderBy: { createdAt: 'asc' },
    take: 100,
    select: {
      id: true,
      name: true,
      pitch: true,
      open: true,
      lookingFor: true,
      status: true,
      captainDiscordId: true,
      members: { where: { status: { in: [...LIVE] } }, orderBy: { joinedAt: 'asc' }, select: { discordId: true, role: true, status: true } },
    },
  })
  return rows
}

/** The member's live team on a hackathon, if any. */
export async function myTeamOn(hackathonId: string, discordId: string): Promise<{ teamId: string; status: string } | null> {
  const row = await prisma.hackathonTeamMember.findFirst({ where: { hackathonId, discordId, status: { in: [...LIVE] } }, select: { teamId: true, status: true } })
  return row ? { teamId: row.teamId, status: row.status } : null
}

/** Counts for the Discord post: teams in the running and people taking part (on a team or "I'm in"). */
export async function teamCounts(hackathonId: string): Promise<{ teams: number; hackers: number }> {
  const [teams, members, interests] = await Promise.all([
    prisma.hackathonTeam.count({ where: { hackathonId, status: { not: 'WITHDRAWN' } } }),
    prisma.hackathonTeamMember.findMany({ where: { hackathonId, status: 'ACTIVE' }, select: { discordId: true } }),
    prisma.hackathonInterest.findMany({ where: { hackathonId }, select: { discordId: true } }),
  ])
  return { teams, hackers: new Set([...members, ...interests].map((r) => r.discordId)).size }
}
