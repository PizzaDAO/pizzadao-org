/**
 * The deferred half of the hackathon buttons, the Start-a-team form and /hackathon
 * (app/lib/discord-interactions/hackathon.ts). Runs after the type-5 reply went out (route: after()), checks
 * the switches and the rate limit, calls the same team service as the website (./teams.ts) and edits the
 * ephemeral reply in via the interaction webhook:
 *
 *   PATCH /webhooks/{application_id}/{token}/messages/@original
 *
 * Then it runs the change's Discord effects (team thread members, the join-request card, the post's counts).
 * Dependencies are injected so tests never reach Discord or the database. Never throws.
 */
import { makeEmbed, type Embed } from '@/app/lib/discord-interactions/embeds'
import type { HackathonJob } from '@/app/lib/discord-interactions/hackathon'
import type { ServiceResult } from './service'
import type { TeamEffect, TeamView } from './teams'

const API = 'https://discord.com/api/v10'

export interface HackathonSummary {
  id: string
  slug: string
  title: string
  submissionEndsAt: Date | null
}

export interface HackathonActionDeps {
  teamsOn: () => Promise<boolean>
  commandOn: () => Promise<boolean>
  /** Null when allowed (and counts this use), else when the member may try again. */
  rateLimit: (discordId: string) => Promise<Date | null>
  /** An approved hackathon by id (null if not public). */
  hackathon: (id: string) => Promise<HackathonSummary | null>
  upcoming: () => Promise<HackathonSummary[]>
  setInterest: (hackathonId: string, discordId: string, looking: boolean) => Promise<ServiceResult<{ lookingForTeam: boolean; effect: TeamEffect }>>
  createTeam: (hackathonId: string, discordId: string, input: { name: string; pitch: string | null }) => Promise<ServiceResult<{ teamId: string; effect: TeamEffect }>>
  joinTeam: (teamId: string, discordId: string) => Promise<ServiceResult<{ status: 'ACTIVE' | 'REQUESTED'; teamName: string; effect: TeamEffect }>>
  leaveTeam: (teamId: string, discordId: string) => Promise<ServiceResult<{ teamName: string; withdrawn: boolean; newCaptain: string | null; effect: TeamEffect }>>
  respond: (teamId: string, captainId: string, discordId: string, accept: boolean) => Promise<ServiceResult<{ teamName: string; effect: TeamEffect }>>
  listTeams: (hackathonId: string) => Promise<TeamView[]>
  myTeamOn: (hackathonId: string, discordId: string) => Promise<{ teamId: string; status: string } | null>
  /** The roster change's Discord side (./team-threads.ts runTeamEffect). Awaited; must not throw. */
  effect: (effect: TeamEffect) => Promise<void>
  appUrl: string
  fetchImpl?: typeof fetch
}

export interface Reply {
  embed: Embed
  components?: unknown[]
}

const esc = (s: string) => s.replace(/([*_`~|>\\[\]()#])/g, '\\$1').replace(/@/g, '@\u200b').replace(/</g, '\u2039')
const unix = (d: Date) => Math.floor(d.getTime() / 1000)
const pageUrl = (appUrl: string, slug: string) => `${appUrl}/hackathons/${slug}`

function leaveButton(teamId: string): unknown[] {
  return [{ type: 1, components: [{ type: 2, style: 4, label: 'Leave the team', custom_id: `hk:leave:${teamId}` }] }]
}

/** Join buttons for up to 20 teams (4 rows of 5) taking members; the 5th row is left for a link. */
export function teamListComponents(teams: TeamView[], mine: string | null): unknown[] {
  const joinable = teams.filter((t) => (t.status === 'FORMING' || t.status === 'ACTIVE') && t.id !== mine).slice(0, 20)
  const rows: unknown[] = []
  for (let k = 0; k < joinable.length; k += 5) {
    rows.push({
      type: 1,
      components: joinable.slice(k, k + 5).map((t) => ({ type: 2, style: t.open ? 1 : 2, label: `${t.open ? 'Join' : 'Ask to join'} ${t.name}`.slice(0, 80), custom_id: `hk:join:${t.id}` })),
    })
  }
  return rows
}

export function renderTeamList(h: HackathonSummary, teams: TeamView[], appUrl: string, mine: string | null, author?: HackathonJob['author']): Reply {
  if (teams.length === 0) {
    return { embed: makeEmbed('success', `No teams yet for ${esc(h.title)}`, `Start one with the **Start a team** button, or on [the hackathon page](<${pageUrl(appUrl, h.slug)}>).`, { author }) }
  }
  const lines = teams.slice(0, 20).map((t) => {
    const seats = t.members.filter((m) => m.status === 'ACTIVE').length
    const flags = [t.open ? 'open' : 'captain approves', `${seats} ${seats === 1 ? 'member' : 'members'}`]
    if (t.lookingFor.length) flags.push(`looking for ${t.lookingFor.join(', ')}`)
    if (t.status === 'SUBMITTED') flags.push('submitted')
    const pitch = t.pitch ? `\n  ${esc(t.pitch.length > 140 ? `${t.pitch.slice(0, 137)}...` : t.pitch)}` : ''
    return `**${esc(t.name)}**${t.id === mine ? ' (your team)' : ''}: ${flags.join(' · ')}${pitch}`
  })
  if (teams.length > 20) lines.push(`...and ${teams.length - 20} more on [the hackathon page](<${pageUrl(appUrl, h.slug)}>).`)
  return { embed: makeEmbed('success', `Teams for ${esc(h.title)}`, lines.join('\n'), { author }), components: teamListComponents(teams, mine) }
}

const refuse = (r: { error: string }, author?: HackathonJob['author']): Reply => ({ embed: makeEmbed('error', r.error, undefined, { author }) })

/** Build the reply for a job and say which Discord effect to run after it. Pure apart from the deps. */
export async function buildHackathonReply(job: HackathonJob, deps: HackathonActionDeps): Promise<{ reply: Reply; effect?: TeamEffect }> {
  const { author, action, discordId } = job
  const off = (what: string): { reply: Reply } => ({ reply: { embed: makeEmbed('error', what, `See ${deps.appUrl.replace(/^https?:\/\//, '')}/hackathons for what is on.`, { author }) } })
  if (!(await deps.teamsOn())) return off("Hackathon teams aren't open yet.")
  if (job.command && !(await deps.commandOn())) return off("/hackathon isn't enabled yet.")
  const readyAt = await deps.rateLimit(discordId)
  if (readyAt) return { reply: { embed: makeEmbed('cooldown', 'Slow down.', `You can try again <t:${unix(readyAt)}:R>.`, { author }) } }

  switch (action.kind) {
    case 'list': {
      const list = await deps.upcoming()
      if (list.length === 0) return { reply: { embed: makeEmbed('success', 'No upcoming hackathons right now.', `Check ${deps.appUrl}/hackathons later.`, { author }) } }
      const lines = list.slice(0, 15).map((h) => `**[${esc(h.title)}](<${pageUrl(deps.appUrl, h.slug)}>)**${h.submissionEndsAt ? `: submit <t:${unix(h.submissionEndsAt)}:R>` : ''}`)
      return { reply: { embed: makeEmbed('success', 'Upcoming hackathons', `${lines.join('\n')}\n\nSay you're in with \`/hackathon in\`, or start a team with \`/hackathon team create\`.`, { author }) } }
    }
    case 'interest': {
      const h = await deps.hackathon(action.hackathonId)
      if (!h) return { reply: refuse({ error: 'That hackathon is not open for teams.' }, author) }
      const r = await deps.setInterest(h.id, discordId, action.looking)
      if (!r.ok) return { reply: refuse(r, author) }
      const mine = await deps.myTeamOn(h.id, discordId)
      if (r.lookingForTeam) {
        const teams = await deps.listTeams(h.id)
        const body = `Teams can find you on [the hackathon page](<${pageUrl(deps.appUrl, h.slug)}>).${teams.length ? ' Or join one now:' : ' No teams yet: start one with **Start a team**.'}`
        return { reply: { embed: makeEmbed('success', `You're looking for a team for ${esc(h.title)}.`, body, { author }), components: teamListComponents(teams, mine?.teamId ?? null) }, effect: r.effect }
      }
      const body = mine ? 'You are already on a team, so you are not listed as looking for one.' : `Looking for teammates? Press **Looking for a team** or **See teams**.`
      return { reply: { embed: makeEmbed('success', `You're in for ${esc(h.title)}! 🍕`, body, { author }) }, effect: r.effect }
    }
    case 'teams': {
      const h = await deps.hackathon(action.hackathonId)
      if (!h) return { reply: refuse({ error: 'That hackathon is not open for teams.' }, author) }
      const [teams, mine] = await Promise.all([deps.listTeams(h.id), deps.myTeamOn(h.id, discordId)])
      return { reply: renderTeamList(h, teams, deps.appUrl, mine?.teamId ?? null, author) }
    }
    case 'create': {
      const r = await deps.createTeam(action.hackathonId, discordId, { name: action.name, pitch: action.pitch })
      if (!r.ok) return { reply: refuse(r, author) }
      const body = 'You are the captain. Anyone can join from **See teams**; you can switch to approving each request, or hand over the captaincy, on the hackathon page.'
      return { reply: { embed: makeEmbed('success', `Team **${esc(action.name)}** is formed.`, body, { author }), components: leaveButton(r.teamId) }, effect: r.effect }
    }
    case 'join': {
      const r = await deps.joinTeam(action.teamId, discordId)
      if (!r.ok) return { reply: refuse(r, author) }
      if (r.status === 'REQUESTED') return { reply: { embed: makeEmbed('success', `You asked to join **${esc(r.teamName)}**.`, 'The captain will accept or decline.', { author }), components: leaveButton(action.teamId) }, effect: r.effect }
      return { reply: { embed: makeEmbed('success', `You joined **${esc(r.teamName)}**! 🍕`, 'If the team has a private thread, you were added to it.', { author }), components: leaveButton(action.teamId) }, effect: r.effect }
    }
    case 'leave':
    case 'leaveOn': {
      let teamId = action.kind === 'leave' ? action.teamId : null
      if (action.kind === 'leaveOn') teamId = (await deps.myTeamOn(action.hackathonId, discordId))?.teamId ?? null
      if (!teamId) return { reply: refuse({ error: 'You are not on a team for that hackathon.' }, author) }
      const r = await deps.leaveTeam(teamId, discordId)
      if (!r.ok) return { reply: refuse(r, author) }
      const extra = r.withdrawn ? 'You were the last member, so the team is closed.' : r.newCaptain ? `<@${r.newCaptain}> is the captain now.` : undefined
      return { reply: { embed: makeEmbed('success', `You left **${esc(r.teamName)}**.`, extra, { author }) }, effect: r.effect }
    }
    case 'answer': {
      const r = await deps.respond(action.teamId, discordId, action.discordId, action.accept)
      if (!r.ok) return { reply: refuse(r, author) }
      return { reply: { embed: makeEmbed('success', action.accept ? `<@${action.discordId}> is on **${esc(r.teamName)}** now.` : `You declined <@${action.discordId}>.`, undefined, { author }) }, effect: r.effect }
    }
  }
}

async function editOriginal(job: HackathonJob, reply: Reply, fetchImpl: typeof fetch): Promise<void> {
  const res = await fetchImpl(`${API}/webhooks/${encodeURIComponent(job.applicationId)}/${encodeURIComponent(job.token)}/messages/@original`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ embeds: [reply.embed], components: reply.components ?? [], allowed_mentions: { parse: [] } }),
    cache: 'no-store',
  })
  if (!res.ok) throw new Error(`Discord ${res.status} editing the hackathon reply`)
}

/** Build the reply, edit the deferred message, then run the Discord effects. Never throws. */
export async function runHackathonJob(job: HackathonJob, deps: HackathonActionDeps): Promise<void> {
  const fetchImpl = deps.fetchImpl ?? fetch
  let effect: TeamEffect | undefined
  try {
    const built = await buildHackathonReply(job, deps)
    effect = built.effect
    await editOriginal(job, built.reply, fetchImpl)
  } catch (err) {
    console.error(`[hackathon ${job.action.kind}] failed:`, err instanceof Error ? err.message.slice(0, 160) : String(err))
    if (!effect) {
      try {
        await editOriginal(job, { embed: makeEmbed('error', 'Something went wrong. Please try again.', undefined, { author: job.author }) }, fetchImpl)
      } catch {
        // the token may have expired; nothing more to do
      }
    }
  }
  if (effect) await deps.effect(effect).catch(() => undefined)
}

