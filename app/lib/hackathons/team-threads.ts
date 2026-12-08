/**
 * The Discord side of hackathon teams (plans/done/pepperoni-60431.md section 8): one private thread per team
 * in discord.hackathonTeamsChannelId, kept in step with the roster, plus the captain's join-request card in
 * that thread. Runs after the response (route: after()), never throws.
 *
 * It acts only when ALL hold: production deploy, hackathons.teamThreadsEnabled (its env kill switch off
 * wins; previews ignore saved rows), a teams channel is set, and the bot token exists. Otherwise it does
 * nothing and says why ("off").
 *
 * Creating a thread is claimed first (threadClaimedAt). A claim older than 10 minutes, or a failure whose
 * outcome is unknown (timeout, 5xx), is marked "uncertain:" and never retried blindly (the buddy thread
 * semantics): a person checks Discord and clears it.
 */
import { prisma } from '@/app/lib/db'
import { createPrivateThread } from '@/app/lib/buddy/thread'
import { addThreadMember, removeThreadMember } from '@/app/lib/discord-threads'
import { loadSettings } from '@/app/lib/settings'
import { savedChannelId } from '@/app/lib/settings/channels'
import { resolveToggle } from '@/app/lib/settings/toggles'
import { SITE_URL } from '@/app/lib/site-url'
import { escapeDiscord, refreshPostedHackathon } from './discord-post'
import type { TeamEffect } from './teams'

const API = 'https://discord.com/api/v10'
const CLAIM_STALE_MS = 10 * 60 * 1000

export interface ThreadDeps {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  now?: Date
}

export type ThreadState =
  | { state: 'off'; why: string }
  | { state: 'ok'; threadId: string; created?: boolean; failed?: string[] }
  | { state: 'uncertain' | 'busy' | 'failed'; reason: string }

/** Whether team threads may act now, and the channel and token they use. */
export async function teamThreadsLive(env: Record<string, string | undefined> = process.env): Promise<{ ok: true; channelId: string; token: string } | { ok: false; why: string }> {
  const settings = await loadSettings()
  if (settings.readFailed) return { ok: false, why: 'settings could not be read' }
  if (env.VERCEL_ENV !== 'production') return { ok: false, why: 'not a production deploy' }
  if (!resolveToggle('hackathons.teamThreadsEnabled', settings, env)) return { ok: false, why: 'team threads are switched off' }
  const channelId = await savedChannelId('discord.hackathonTeamsChannelId')
  if (!channelId) return { ok: false, why: 'no hackathon teams channel is set' }
  const token = env.DISCORD_BOT_TOKEN
  if (!token) return { ok: false, why: 'the bot is not configured' }
  return { ok: true, channelId, token }
}

const ts = (d: Date) => `<t:${Math.floor(d.getTime() / 1000)}:R>`

/** The first message in a team thread: dates, links and the submission checklist. Team and event names are plain text. */
export function renderTeamIntro(t: { name: string; captainDiscordId: string }, h: { title: string; url: string; slug: string | null; submissionEndsAt: Date | null }, siteUrl: string = SITE_URL): string {
  const lines = [
    `🍕 **${escapeDiscord(t.name)}** for **${escapeDiscord(h.title)}**`,
    `Captain: <@${t.captainDiscordId}>`,
  ]
  if (h.submissionEndsAt) lines.push(`⏳ Submissions close ${ts(h.submissionEndsAt)}`)
  lines.push(`Event: ${h.url}`)
  if (h.slug) lines.push(`Team page: ${siteUrl}/hackathons/${h.slug}`)
  lines.push(
    '',
    '**Checklist**',
    "- Everyone registers on the organizer's site",
    "- Add every teammate to the team on the organizer's site",
    '- Keep the repo public',
    '- Record a short demo video',
    '- Submit before the deadline, then share the links with a hackathon reviewer',
  )
  return lines.join('\n').slice(0, 2000)
}

export const threadName = (team: string, hackathon: string) => `🍕 ${team} · ${hackathon}`.replace(/\s+/g, ' ').slice(0, 100)

type TeamForThread = NonNullable<Awaited<ReturnType<typeof loadTeamForThread>>>

function loadTeamForThread(teamId: string) {
  return prisma.hackathonTeam.findUnique({
    where: { id: teamId },
    select: {
      id: true,
      name: true,
      status: true,
      captainDiscordId: true,
      threadId: true,
      threadClaimedAt: true,
      threadError: true,
      hackathonId: true,
      hackathon: { select: { title: true, url: true, slug: true, submissionEndsAt: true } },
      members: { where: { status: 'ACTIVE' }, orderBy: { joinedAt: 'asc' }, select: { discordId: true } },
    },
  })
}

async function audit(team: { id: string; hackathonId: string }, kind: string, data: Record<string, unknown>) {
  await prisma.hackathonEvent.create({ data: { hackathonId: team.hackathonId, teamId: team.id, actor: 'system:team-thread', kind, via: 'discord', data: data as never } })
}

/**
 * After the thread is stored, bring it in line with the roster as it is NOW: people who joined while the thread
 * was being opened (their own sync found no thread yet, or the claim busy) are added, people who left are removed.
 * Joins after the thread id is stored add themselves, so nobody falls between the two.
 */
async function reconcileRoster(teamId: string, threadId: string, added: string[], token: string, deps: ThreadDeps, opts2: { readdAll?: boolean } = {}): Promise<string[]> {
  const now = await prisma.hackathonTeamMember.findMany({ where: { teamId, status: 'ACTIVE' }, select: { discordId: true } })
  const active = new Set(now.map((m) => m.discordId))
  const opts = { fetchImpl: deps.fetchImpl, botToken: token }
  const failed: string[] = []
  for (const id of active) {
    if (added.includes(id) && !opts2.readdAll) continue
    // Still on the team right now? (They may have left since the roster read; their own leave found the thread.)
    const still = await prisma.hackathonTeamMember.findUnique({ where: { teamId_discordId: { teamId, discordId: id } }, select: { status: true } })
    if (still?.status !== 'ACTIVE') continue
    const r = await addThreadMember(threadId, id, opts)
    if (!r.ok) failed.push(`add ${id}: ${r.reason}`)
  }
  for (const id of added) {
    if (active.has(id)) continue
    const r = await removeThreadMember(threadId, id, opts)
    if (!r.ok) failed.push(`remove ${id}: ${r.reason}`)
  }
  return failed
}

/** Open the team's private thread with every active member in it. Claimed; uncertain outcomes stop for a person. */
async function createTeamThread(team: TeamForThread, live: { channelId: string; token: string }, deps: ThreadDeps): Promise<ThreadState> {
  const now = deps.now ?? new Date()
  if (team.threadError?.startsWith('uncertain:')) return { state: 'uncertain', reason: team.threadError }
  const expired = await prisma.hackathonTeam.updateMany({
    where: { id: team.id, threadId: null, threadClaimedAt: { lt: new Date(now.getTime() - CLAIM_STALE_MS) } },
    data: { threadClaimedAt: null, threadError: 'uncertain: claim expired' },
  })
  if (expired.count > 0) {
    await audit(team, 'thread_failed', { reason: 'claim expired', uncertain: true })
    return { state: 'uncertain', reason: 'uncertain: claim expired' }
  }
  const claim = await prisma.hackathonTeam.updateMany({
    where: { id: team.id, threadId: null, threadClaimedAt: null, OR: [{ threadError: null }, { NOT: { threadError: { startsWith: 'uncertain:' } } }] },
    data: { threadClaimedAt: now, threadError: null },
  })
  if (claim.count === 0) return { state: 'busy', reason: 'another request is opening the thread' }
  const userIds = team.members.map((m) => m.discordId)
  const r = await createPrivateThread(
    { channelId: live.channelId, name: threadName(team.name, team.hackathon.title), content: renderTeamIntro(team, team.hackathon), userIds },
    { fetchImpl: deps.fetchImpl, botToken: live.token },
  )
  if (r.ok) {
    await prisma.hackathonTeam.update({ where: { id: team.id }, data: { threadId: r.threadId, threadChannelId: live.channelId, threadClaimedAt: null, threadError: null } })
    await audit(team, 'thread_created', { threadId: r.threadId, members: userIds.length })
    const failed = await reconcileRoster(team.id, r.threadId, userIds, live.token, deps)
    return { state: 'ok', threadId: r.threadId, created: true, ...(failed.length ? { failed } : {}) }
  }
  if (r.threadId) {
    // The thread exists (adding someone or the intro failed): keep it, so later changes sync into it.
    await prisma.hackathonTeam.update({ where: { id: team.id }, data: { threadId: r.threadId, threadChannelId: live.channelId, threadClaimedAt: null, threadError: r.reason.slice(0, 300) } })
    await audit(team, 'thread_failed', { reason: r.reason, threadId: r.threadId, uncertain: !!r.uncertain })
    // Whoever made it in or not, bring the thread in line with the roster now: re-add every active member (some
    // adds may have failed) and remove anyone from the first list who left meanwhile.
    await reconcileRoster(team.id, r.threadId, userIds, live.token, deps, { readdAll: true })
    return { state: 'failed', reason: r.reason }
  }
  await prisma.hackathonTeam.update({ where: { id: team.id }, data: { threadClaimedAt: null, threadError: (r.uncertain ? `uncertain: ${r.reason}` : r.reason).slice(0, 300) } })
  await audit(team, 'thread_failed', { reason: r.reason, uncertain: !!r.uncertain })
  return r.uncertain ? { state: 'uncertain', reason: r.reason } : { state: 'failed', reason: r.reason }
}

/**
 * Bring the team's thread in line with a roster change: open it (with everyone in it) when the team has
 * none yet, else add and remove the given people. A withdrawn team gets no new thread.
 */
export async function syncTeamThread(teamId: string, change: { add?: string[]; remove?: string[] }, deps: ThreadDeps = {}): Promise<ThreadState> {
  try {
    const live = await teamThreadsLive(deps.env)
    if (!live.ok) return { state: 'off', why: live.why }
    const team = await loadTeamForThread(teamId)
    if (!team) return { state: 'failed', reason: 'team not found' }
    if (!team.threadId) {
      if (team.status === 'WITHDRAWN' || team.members.length === 0) return { state: 'off', why: 'the team has no members' }
      return await createTeamThread(team, live, deps)
    }
    const failed: string[] = []
    const opts = { fetchImpl: deps.fetchImpl, botToken: live.token }
    for (const id of change.add ?? []) {
      const r = await addThreadMember(team.threadId, id, opts)
      if (!r.ok) failed.push(`add ${id}: ${r.reason}`)
    }
    for (const id of change.remove ?? []) {
      const r = await removeThreadMember(team.threadId, id, opts)
      if (!r.ok) failed.push(`remove ${id}: ${r.reason}`)
    }
    if (failed.length) await audit(team, 'thread_failed', { failed })
    return { state: 'ok', threadId: team.threadId, ...(failed.length ? { failed } : {}) }
  } catch (e) {
    console.error('[hackathon team thread] sync failed:', e instanceof Error ? e.message.slice(0, 160) : 'error')
    return { state: 'failed', reason: 'error' }
  }
}

/** Accept / Decline buttons for a join request (pressed by the captain in the team thread). */
export function requestButtons(teamId: string, discordId: string): unknown[] {
  return [
    {
      type: 1,
      components: [
        { type: 2, style: 3, label: 'Accept', custom_id: `hk:acc:${teamId}:${discordId}` },
        { type: 2, style: 4, label: 'Decline', custom_id: `hk:dec:${teamId}:${discordId}` },
      ],
    },
  ]
}

/**
 * Tell the captain, in the team thread, that someone asked to join. Pings only the captain (the asker is
 * named but not pinged: they are not in the thread). No thread, or threads off: the request waits on the
 * team page.
 */
export async function postJoinRequest(teamId: string, discordId: string, deps: ThreadDeps = {}): Promise<boolean> {
  try {
    const live = await teamThreadsLive(deps.env)
    if (!live.ok) return false
    const team = await prisma.hackathonTeam.findUnique({ where: { id: teamId }, select: { threadId: true, captainDiscordId: true } })
    if (!team?.threadId) return false
    const res = await (deps.fetchImpl ?? fetch)(`${API}/channels/${team.threadId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bot ${live.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: `<@${team.captainDiscordId}> <@${discordId}> asked to join the team.`,
        components: requestButtons(teamId, discordId),
        allowed_mentions: { parse: [], users: [team.captainDiscordId] },
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    })
    return res.ok
  } catch {
    return false
  }
}

/** Everything a roster change sets off on Discord. Never throws. */
export async function runTeamEffect(effect: TeamEffect, deps: ThreadDeps = {}): Promise<void> {
  try {
    if (effect.teamId && (effect.add?.length || effect.remove?.length)) await syncTeamThread(effect.teamId, { add: effect.add, remove: effect.remove }, deps)
    if (effect.teamId && effect.requestFrom) await postJoinRequest(effect.teamId, effect.requestFrom, deps)
    // The post shows the team count: hash-gated, so it is only edited when the text changed.
    await refreshPostedHackathon(effect.hackathonId, { fetchImpl: deps.fetchImpl, env: deps.env })
  } catch (e) {
    console.error('[hackathon team] effect failed:', e instanceof Error ? e.message.slice(0, 160) : 'error')
  }
}
