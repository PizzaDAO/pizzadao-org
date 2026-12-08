/**
 * The Discord announcement of one approved hackathon. It posts only when ALL of these hold: a reviewer
 * asked for it, the hackathon is approved, hackathons.postEnabled is on (its env kill switch off wins),
 * the deploy is production, and a hackathons channel is set. Anything else records a dry run (what it
 * would have said) in the hackathon's history.
 *
 * Mentions: allowed_mentions always starts from `parse: []` (nobody is pinged by accident, never
 * @everyone/@here). Roles are tagged only on an approved hackathon, only roles in the allowlist setting,
 * and only while the weekly role-tag cap allows. Members are never mentioned.
 *
 * Safety: the post is claimed first (postClaimedAt), a failure whose outcome is unknown (timeout, 5xx)
 * is marked "uncertain" and never retried blindly, and edits go out only when the rendered text changed.
 *
 * Teams (P4): while hackathons.enabled and hackathons.teamsEnabled are on, the post also carries the `hk:`
 * buttons (I'm in, Looking for a team, Start a team, See teams; ./app/lib/discord-interactions/hackathon.ts)
 * and a "N teams, M hackers" line. The post is re-rendered (hash-gated) on the next refresh: any roster or
 * interest change, or an admin edit. So after turning teams on, a posted hackathon gets its buttons at its next
 * refresh, not at the moment the switch flips.
 */
import { createHash, randomBytes } from 'node:crypto'
import { Prisma } from '@prisma/client'
import type { Hackathon } from '@prisma/client'
import { prisma } from '@/app/lib/db'
import { fetchChannel } from '@/app/lib/discord-channels'
import { DISCORD_MESSAGE_LIMIT, DiscordPostError, editDiscordMessage, postDiscordMessage } from '@/app/lib/discord-rest'
import { loadSettings } from '@/app/lib/settings'
import { savedChannelId } from '@/app/lib/settings/channels'
import { resolveToggle } from '@/app/lib/settings/toggles'
import { SITE_URL } from '@/app/lib/site-url'
import type { Settings } from '@/app/lib/settings'
import { teamCounts } from './teams'

const API = 'https://discord.com/api/v10'
const CLAIM_STALE_MS = 10 * 60 * 1000
const WEEK_MS = 7 * 24 * 3600 * 1000
const FORUM_TYPES = new Set([15, 16])

export interface RenderedPost {
  /** Forum post / thread title. */
  title: string
  content: string
  components: unknown[]
  allowed_mentions: { parse: []; roles?: string[] }
  hash: string
}

type Renderable = Pick<Hackathon, 'slug' | 'title' | 'organizer' | 'url' | 'summary' | 'online' | 'location' | 'startsAt' | 'endsAt' | 'registrationEndsAt' | 'submissionEndsAt' | 'prizeText'>

/**
 * Text from a feed or a message goes into the post as plain text: markdown (links, headings, lists, emphasis)
 * is escaped and mentions are defused (<@id>, <@&id>, @everyone), so fetched fields can neither format nor ping.
 */
export function escapeDiscord(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\*_~`|>#[\]()]/g, '\\$&')
    .replace(/^([-+])/, '\\$1')
    .replace(/</g, '\u2039')
    .replace(/@/g, '@\u200b')
}

const ts = (d: Date, style: 'D' | 'R') => `<t:${Math.floor(d.getTime() / 1000)}:${style}>`

/** Team buttons and counts on the post (only while team forming is on). */
export interface PostTeamInfo {
  hackathonId: string
  teams: number
  hackers: number
}

/** The `hk:` buttons on a hackathon post. */
export function teamButtons(hackathonId: string): unknown {
  return {
    type: 1,
    components: [
      { type: 2, style: 1, label: "I'm in", custom_id: `hk:in:${hackathonId}` },
      { type: 2, style: 2, label: 'Looking for a team', custom_id: `hk:lft:${hackathonId}` },
      { type: 2, style: 3, label: 'Start a team', custom_id: `hk:new:${hackathonId}` },
      { type: 2, style: 2, label: 'See teams', custom_id: `hk:teams:${hackathonId}` },
    ],
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The exact message for a hackathon. `roleIds` must already be filtered and capped by the caller. */
export function renderHackathonPost(h: Renderable, roleIds: readonly string[], siteUrl: string = SITE_URL, team?: PostTeamInfo | null): RenderedPost {
  const lines: string[] = []
  lines.push(`🍕 **${escapeDiscord(h.title)}**${h.organizer ? ` by ${escapeDiscord(h.organizer)}` : ''}`)
  if (h.summary) lines.push(escapeDiscord(h.summary.length > 280 ? `${h.summary.slice(0, 277)}...` : h.summary))
  const when: string[] = []
  if (h.startsAt && h.endsAt) when.push(`📅 ${ts(h.startsAt, 'D')} to ${ts(h.endsAt, 'D')}`)
  else if (h.startsAt) when.push(`📅 Starts ${ts(h.startsAt, 'D')}`)
  else if (h.endsAt) when.push(`📅 Ends ${ts(h.endsAt, 'D')}`)
  if (h.online) when.push('🌐 Online')
  else if (h.location) when.push(`📍 ${escapeDiscord(h.location)}`)
  if (when.length) lines.push(when.join('  ·  '))
  if (h.prizeText) lines.push(`🏆 ${escapeDiscord(h.prizeText)}`)
  const deadlines: string[] = []
  if (h.registrationEndsAt) deadlines.push(`Register by ${ts(h.registrationEndsAt, 'R')}`)
  if (h.submissionEndsAt) deadlines.push(`Submit by ${ts(h.submissionEndsAt, 'R')}`)
  if (deadlines.length) lines.push(`⏳ ${deadlines.join('  ·  ')}`)
  lines.push(h.url)
  if (team && (team.teams > 0 || team.hackers > 0)) lines.push(`👥 ${plural(team.teams, 'team', 'teams')}, ${plural(team.hackers, 'hacker', 'hackers')}`)
  if (roleIds.length) lines.push(roleIds.map((r) => `<@&${r}>`).join(' '))
  let content = lines.join('\n')
  if (content.length > DISCORD_MESSAGE_LIMIT) content = `${content.slice(0, DISCORD_MESSAGE_LIMIT - 1)}…`
  const buttons: unknown[] = [{ type: 2, style: 5, label: 'Event page', url: h.url }]
  if (h.slug) buttons.unshift({ type: 2, style: 5, label: 'On pizzadao.org', url: `${siteUrl}/hackathons/${h.slug}` })
  const components: unknown[] = [{ type: 1, components: buttons }]
  if (team) components.push(teamButtons(team.hackathonId))
  // Edits never ping; the mention list is part of the hash only through the content text.
  const allowed_mentions = roleIds.length ? { parse: [] as [], roles: [...roleIds] } : { parse: [] as [] }
  const hash = createHash('sha256').update(JSON.stringify({ content, components })).digest('hex')
  return { title: h.title.slice(0, 100), content, components, allowed_mentions, hash }
}

export type PostOutcome =
  | { ok: true; mode: 'live'; messageId: string; channelId: string; roles: string[] }
  | { ok: true; mode: 'dry-run'; why: string; rendered: RenderedPost; roles: string[]; notes: string[] }
  | { ok: false; reason: string; uncertain?: boolean }

export interface PostDeps {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  now?: Date
  /** Milliseconds clock for the refresh time budget (tests). */
  clock?: () => number
}

const CAP_LOCK = 60431
/** A post refresh starts no new render round after this long (its DB lease is 120 s). */
const REFRESH_BUDGET_MS = 40_000

type Tx = Pick<typeof prisma, 'hackathon' | 'hackathonEvent'>

/**
 * Posts in the last 7 days that tagged roles, plus posts in flight or of unknown outcome that may have
 * (another hackathon's open claim, or an uncertain failure nobody has resolved).
 */
async function roleTagPostsThisWeek(db: Tx, now: Date, exceptId: string): Promise<number> {
  const rows = await db.hackathonEvent.findMany({ where: { kind: 'posted', at: { gte: new Date(now.getTime() - WEEK_MS) } }, select: { data: true } })
  const posted = rows.filter((r) => Array.isArray((r.data as { roles?: unknown } | null)?.roles) && ((r.data as { roles: unknown[] }).roles.length ?? 0) > 0).length
  const open = await db.hackathon.count({
    where: { id: { not: exceptId }, postedAt: null, postMessageId: null, pingRoleIds: { isEmpty: false }, OR: [{ postClaimedAt: { not: null } }, { postError: { startsWith: 'uncertain:' } }] },
  })
  return posted + open
}

/** Team buttons and counts for the post, when team forming is on (else null). Throws if the counts cannot be read. */
export async function postTeamInfo(hackathonId: string, settings: Settings, env: Record<string, string | undefined>): Promise<PostTeamInfo | null> {
  if (!resolveToggle('hackathons.enabled', settings, env) || !resolveToggle('hackathons.teamsEnabled', settings, env)) return null
  // A failed count read throws: the caller decides (a refresh fails; a first post shows the buttons without counts).
  return { hackathonId, ...(await teamCounts(hackathonId)) }
}

/** The roles a post may tag now: the allowlisted ones, unless this week's cap is used up. */
function capRoles(wanted: string[], used: number, max: number, notes: string[]): string[] {
  if (wanted.length && used >= max) {
    notes.push(`weekly role-tag cap reached (${used}): posting without tagging roles`)
    return []
  }
  return wanted
}

export async function postHackathon(id: string, actor: string, deps: PostDeps = {}): Promise<PostOutcome> {
  const env = deps.env ?? process.env
  const now = deps.now ?? new Date()
  const h = await prisma.hackathon.findUnique({ where: { id } })
  if (!h) return { ok: false, reason: 'not_found' }
  if (h.status !== 'APPROVED' || h.kind !== 'HACKATHON' || !h.slug) return { ok: false, reason: 'not_approved' }
  if (h.postedAt && h.postMessageId) return { ok: false, reason: 'already_posted' }
  if (h.postError?.startsWith('uncertain:')) return { ok: false, reason: 'uncertain_needs_a_person', uncertain: true }

  const settings = await loadSettings()
  const allow = new Set(settings.get('hackathons.pingRoleAllowlist'))
  const wanted = h.pingRoleIds.filter((r) => allow.has(r))
  const notes: string[] = []
  const maxPings = settings.get('hackathons.maxRolePingsPerWeek')
  if (h.pingRoleIds.length > wanted.length) notes.push('some chosen roles are no longer in the allowlist and were dropped')
  // For the preview (and the dry run): the roles as the cap stands now. The live post decides again under a lock.
  let roles = capRoles(wanted, wanted.length ? await roleTagPostsThisWeek(prisma, now, id) : 0, maxPings, notes)
  // A first post can go out without counts (no counts line is shown at zero); only the buttons matter.
  const team = await postTeamInfo(id, settings, env).catch(() => ({ hackathonId: id, teams: 0, hackers: 0 }))
  let rendered = renderHackathonPost(h, roles, SITE_URL, team)

  // Why this would be a dry run.
  const channelId = await savedChannelId('discord.hackathonsChannelId')
  const token = env.DISCORD_BOT_TOKEN
  let why = ''
  if (settings.readFailed) why = 'settings could not be read'
  else if (env.VERCEL_ENV !== 'production') why = 'not a production deploy'
  else if (!resolveToggle('hackathons.postEnabled', settings, env)) why = 'posting is switched off'
  else if (!channelId) why = 'no hackathons channel is set'
  else if (!token) why = 'the bot is not configured'
  if (why) {
    await prisma.hackathonEvent.create({ data: { hackathonId: id, actor, kind: 'post_dry_run', via: 'admin', data: { why, roles, content: rendered.content.slice(0, 1900) } } })
    return { ok: true, mode: 'dry-run', why, rendered, roles, notes }
  }

  // A claim older than the timeout means a post that may or may not have gone out: a person decides, we never re-claim it.
  const expired = await prisma.hackathon.updateMany({
    where: { id, postedAt: null, postMessageId: null, postClaimedAt: { lt: new Date(now.getTime() - CLAIM_STALE_MS) } },
    data: { postClaimedAt: null, postError: 'uncertain: claim expired' },
  })
  if (expired.count > 0) {
    await prisma.hackathonEvent.create({ data: { hackathonId: id, actor, kind: 'post_failed', via: 'admin', data: { reason: 'claim expired', uncertain: true } } })
    return { ok: false, reason: 'uncertain_needs_a_person', uncertain: true }
  }

  // Claim (one request may post: a double click, two reviewers, a retry) and decide the roles in one step,
  // under a lock, so two posts cannot both fit under the weekly cap.
  const claimNotes: string[] = []
  const claim = await prisma.$transaction(async (tx) => {
    // $executeRaw: a void SELECT through the row-returning helper fails on the Neon adapter (same guard as the disavow store).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CAP_LOCK})`
    const used = wanted.length ? await roleTagPostsThisWeek(tx as unknown as Tx, now, id) : 0
    const finalRoles = capRoles(wanted, used, maxPings, claimNotes)
    const r = await tx.hackathon.updateMany({
      where: { id, postedAt: null, postMessageId: null, postClaimedAt: null, OR: [{ postError: null }, { NOT: { postError: { startsWith: 'uncertain:' } } }] },
      data: { postClaimedAt: now, postError: null },
    })
    return { claimed: r.count > 0, roles: finalRoles }
  })
  if (!claim.claimed) return { ok: false, reason: 'already_posting' }
  if (claim.roles.length !== roles.length) {
    roles = claim.roles
    rendered = renderHackathonPost(h, roles, SITE_URL, team)
    notes.push(...claimNotes)
  }

  const doFetch = deps.fetchImpl ?? fetch
  let messageId = ''
  let targetChannel = channelId
  try {
    const info = await fetchChannel(channelId)
    if (!info.ok) throw new DiscordPostError(`channel lookup failed (${info.status})`, info.status)
    if (info.channel.type !== undefined && FORUM_TYPES.has(info.channel.type)) {
      const res = await doFetch(`${API}/channels/${channelId}/threads`, {
        method: 'POST',
        headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: rendered.title, auto_archive_duration: 10080, message: { content: rendered.content, components: rendered.components, allowed_mentions: rendered.allowed_mentions } }),
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new DiscordPostError(`thread create failed (${res.status})`, res.status)
      const body = (await res.json()) as { id?: string }
      if (!body.id) throw new DiscordPostError('thread create gave no id', 502)
      // In a forum the first message has the same id as its thread.
      messageId = body.id
      targetChannel = body.id
    } else {
      const sent = await postDiscordMessage({ kind: 'bot', channelId, botToken: token as string }, { content: rendered.content, components: rendered.components, allowed_mentions: rendered.allowed_mentions }, { fetchImpl: ((u: string, init?: RequestInit) => doFetch(u, { ...init, signal: AbortSignal.timeout(10_000) })) as typeof fetch })
      if (!sent.id) throw new DiscordPostError('post gave no id', 502)
      messageId = sent.id
    }
  } catch (e) {
    // A 4xx (or a 429 we gave up on) means nothing was posted: release the claim. Anything else may have
    // posted: mark it uncertain and stop until a person looks.
    const status = e instanceof DiscordPostError ? e.status : 0
    const definite = status >= 400 && status < 500
    const reason = e instanceof Error ? e.message.slice(0, 200) : 'failed'
    await prisma.hackathon.update({ where: { id }, data: { postClaimedAt: null, postError: definite ? reason : `uncertain: ${reason}` } })
    await prisma.hackathonEvent.create({ data: { hackathonId: id, actor, kind: 'post_failed', via: 'admin', data: { reason, uncertain: !definite } } })
    return { ok: false, reason, uncertain: !definite }
  }
  await prisma.hackathon.update({ where: { id }, data: { postChannelId: targetChannel, postMessageId: messageId, postThreadId: targetChannel !== channelId ? targetChannel : null, postedAt: now, postClaimedAt: null, postHash: rendered.hash, postError: null } })
  await prisma.hackathonEvent.create({ data: { hackathonId: id, actor, kind: 'posted', via: 'admin', data: { roles, channelId, messageId } as Prisma.InputJsonValue } })
  return { ok: true, mode: 'live', messageId, channelId: targetChannel, roles }
}

/**
 * Edit the posted message after the hackathon's details changed. Only when the rendered text differs from
 * what is posted, only live (same gates as posting), and never pings (edits carry no role mentions).
 *
 * Concurrent refreshes (several roster changes at once) are serialized with an owned lease and a dirty flag,
 * never a transaction or lock held across the Discord call. Each step is one autocommit statement:
 *   1. mark the post dirty;
 *   2. claim the lease if it is free or expired by the DATABASE clock: postRefreshUntil = now() + 120 s, a
 *      fresh owner token, postDirty = false. If someone holds it, return: the holder sees the dirty flag;
 *   3. the holder reads the counts and the stored hash fresh, edits Discord only if the hash changed, and
 *      stores the hash (only while it still owns the lease);
 *   4. release only if nothing marked it dirty meanwhile; else clear the flag, renew the lease and render
 *      again (step 3). postDirty is only ever cleared right before a render.
 * Every step after the claim matches on the owner token, so a holder whose lease expired and was taken over
 * cannot store a hash or release the new holder's lease. New rounds stop after a time budget (~40 s): the
 * lease is then released with postDirty left true, so the next change refreshes again. If the team counts
 * cannot be read the refresh fails (it never renders a post with missing counts) and postDirty stays true.
 */
export async function refreshPostedHackathon(id: string, deps: PostDeps = {}): Promise<{ edited: boolean; reason?: string }> {
  const env = deps.env ?? process.env
  const clock = deps.clock ?? Date.now
  const pre = await prisma.hackathon.findUnique({ where: { id }, select: { postMessageId: true, postChannelId: true, status: true } })
  if (!pre || !pre.postMessageId || !pre.postChannelId || pre.status !== 'APPROVED') return { edited: false, reason: 'not_posted' }
  const settings = await loadSettings()
  if (settings.readFailed || env.VERCEL_ENV !== 'production' || !resolveToggle('hackathons.postEnabled', settings, env) || !env.DISCORD_BOT_TOKEN) return { edited: false, reason: 'posting_off' }
  const botToken = env.DISCORD_BOT_TOKEN

  await prisma.hackathon.updateMany({ where: { id }, data: { postDirty: true } })
  const owner = randomBytes(12).toString('hex')
  const claimed = await prisma.$executeRaw`UPDATE "Hackathon" SET "postRefreshUntil" = now() + interval '120 seconds', "postRefreshToken" = ${owner}, "postDirty" = false WHERE "id" = ${id} AND ("postRefreshUntil" IS NULL OR "postRefreshUntil" < now())`
  if (!claimed) return { edited: false, reason: 'refresh_in_progress' }

  const mine = { id, postRefreshToken: owner }
  // Release the lease (only ours); postDirty is left as it is.
  const release = () => prisma.hackathon.updateMany({ where: mine, data: { postRefreshUntil: null, postRefreshToken: null } })
  const started = clock()
  let edited = false
  for (;;) {
    const h = await prisma.hackathon.findUnique({ where: { id } })
    if (!h || !h.postMessageId || !h.postChannelId || h.status !== 'APPROVED') {
      await release()
      return { edited, reason: 'not_posted' }
    }
    // The roles the post actually went out with (the weekly cap may have removed some): an edit never adds them back.
    const posted = await prisma.hackathonEvent.findFirst({ where: { hackathonId: id, kind: 'posted' }, orderBy: { at: 'desc' }, select: { data: true } })
    const sent = (posted?.data as { roles?: unknown } | null)?.roles
    const roles = Array.isArray(sent) ? sent.filter((r): r is string => typeof r === 'string') : []
    let team: PostTeamInfo | null
    try {
      team = await postTeamInfo(id, settings, env)
    } catch {
      // Never render the post with missing counts: leave it as it is (still dirty); the next change refreshes it.
      await prisma.hackathon.updateMany({ where: mine, data: { postRefreshUntil: null, postRefreshToken: null, postDirty: true } })
      return { edited, reason: 'counts_unavailable' }
    }
    const rendered = renderHackathonPost(h, roles, SITE_URL, team)
    if (rendered.hash !== h.postHash) {
      try {
        await editDiscordMessage({ channelId: h.postChannelId, messageId: h.postMessageId, botToken }, { content: rendered.content, components: rendered.components, allowed_mentions: { parse: [] } }, { fetchImpl: deps.fetchImpl })
      } catch (e) {
        await prisma.hackathon.updateMany({ where: mine, data: { postRefreshUntil: null, postRefreshToken: null, postDirty: true } })
        return { edited, reason: e instanceof Error ? e.message.slice(0, 120) : 'edit_failed' }
      }
      edited = true
      const stored = await prisma.hackathon.updateMany({ where: mine, data: { postHash: rendered.hash } })
      // Our lease expired and someone else took over: their render is the one that counts.
      if (stored.count === 0) return { edited, reason: 'lease_lost' }
    }
    // Release only if nobody marked the post dirty while we rendered.
    const done = await prisma.hackathon.updateMany({ where: { ...mine, postDirty: false }, data: { postRefreshUntil: null, postRefreshToken: null } })
    if (done.count > 0) return edited ? { edited } : { edited, reason: 'unchanged' }
    if (clock() - started >= REFRESH_BUDGET_MS) {
      // Out of time while still dirty: release, keep postDirty = true for the next refresh.
      await release()
      return { edited, reason: 'still_changing' }
    }
    // Dirty: clear the flag and renew the lease in one step, then render it (step 3 again).
    const renewed = await prisma.$executeRaw`UPDATE "Hackathon" SET "postRefreshUntil" = now() + interval '120 seconds', "postDirty" = false WHERE "id" = ${id} AND "postRefreshToken" = ${owner}`
    if (!renewed) return { edited, reason: 'lease_lost' }
  }
}

/** A person checked Discord after an uncertain failure: record the message that did go out, or clear the flag to try again. */
export async function resolveUncertainPost(id: string, input: { messageId?: string; channelId?: string; reset?: boolean }, actor: string): Promise<{ ok: boolean; error?: string }> {
  const h = await prisma.hackathon.findUnique({ where: { id }, select: { postError: true, pingRoleIds: true } })
  if (!h?.postError?.startsWith('uncertain:')) return { ok: false, error: 'Nothing to resolve' }
  if (input.reset) {
    await prisma.hackathon.update({ where: { id }, data: { postError: null, postClaimedAt: null } })
  } else if (input.messageId && /^\d{5,25}$/.test(input.messageId)) {
    const channel = input.channelId && /^\d{5,25}$/.test(input.channelId) ? input.channelId : await savedChannelId('discord.hackathonsChannelId')
    await prisma.hackathon.update({ where: { id }, data: { postMessageId: input.messageId, postChannelId: channel || null, postedAt: new Date(), postError: null, postClaimedAt: null } })
    // It may have tagged the chosen roles: count it against the weekly cap, and keep its roles for later edits.
    await prisma.hackathonEvent.create({ data: { hackathonId: id, actor, kind: 'posted', via: 'admin', data: { roles: h.pingRoleIds, resolved: true } } })
  } else return { ok: false, error: 'Give the id of the message that was posted, or choose to try again' }
  await prisma.hackathonEvent.create({ data: { hackathonId: id, actor, kind: 'post_resolved', via: 'admin', data: { reset: !!input.reset } } })
  return { ok: true }
}
