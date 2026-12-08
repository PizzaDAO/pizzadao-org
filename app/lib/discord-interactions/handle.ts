/**
 * Discord HTTP Interactions dispatch: slash commands, blackjack buttons,
 * /buy autocomplete, and the mission review card buttons + Reject modal
 * (./mission-review.ts). Pure apart from the injected economy calls (HandlerDeps),
 * so it is unit-testable without Discord or a DB. The route wires the real
 * implementations in app/api/discord/interactions/route.ts.
 *
 * Every reply is an UnbelievaBoat-style embed (see ./embeds): green success,
 * red errors/refusals, amber cooldowns; errors and cooldowns are ephemeral.
 * allowed_mentions is { parse: [] } so nothing pings, except the few replies
 * that deliberately ping one member in plain content (/pay's recipient,
 * /add-money and /remove-money's target).
 */
import { normalizeStreamLink } from '../calls/stream-link'
import { ApiError } from '../errors/api-errors'
import { adminGrantError, normalizeReason, type AdminAdjustResult } from '../pep-admin'
import type { IncomeResult } from '../pep-earn/income'
import type { BlackjackMove, BlackjackStart, BlackjackView } from '../pep-games/blackjack'
import { SLOT_EMOJI, type SlotSymbol } from '../pep-games/slots'
import { EPHEMERAL, InteractionType, ResponseType } from './commands'
import { sliceUnits } from '../display-name'
import { authorFor, displayName, makeEmbed, numbered, roleLabel, type Embed, type EmbedAuthor, type EmbedField, type Tone } from './embeds'
import { handleReviewButton, handleReviewModal, type MissionReviewDeps } from './mission-review'
import { handleCallReviewButton, isCallReviewInteraction, type CallReviewDeps } from './call-review'
import { handleSongVoteButton, isSongVoteInteraction, type SongVoteDeps } from './song-vote'
import { handleTaskProposalButton, isTaskProposalInteraction, type ProposalReviewDeps } from './task-proposal-review'
import { handleHackathonButton, handleHackathonCommand, handleHackathonModal, hackathonAutocomplete, isHackathonInteraction, type HackathonInteractionDeps } from './hackathon'
import type { MemberCommandJob, MemberCommandName } from './member-commands'
import { BOUNTY_SUBCOMMANDS, type BountyJob } from './bounty-command'
import { TASK_SUBCOMMANDS, type TaskJob } from './task-command'
import {
  readTriviaSuggestModal,
  TRIVIA_ADMIN_SUBCOMMANDS,
  TRIVIA_SUBCOMMANDS,
  TRIVIA_SUGGEST_MODAL_ID,
  triviaSuggestModal,
  triviaSuggestReply,
  type SuggestResult,
  type TriviaJob,
} from './trivia-command'
import { cleanTaskText, parseDue, parsePriority } from './task-add'
import { CREW_ID_PATTERN, normalizeCrewId } from '../crew-id'
import { handleFollowUpInteraction, isFollowUpInteraction, type FollowUpInteractionDeps } from './followups'
import { handleReminderInteraction, isReminderInteraction, type ReminderInteractionDeps } from './reminders'
import { SITE_HOST, SITE_URL } from '@/app/lib/site-url'
import { SUGGESTIONS_PER_DAY } from '@/app/lib/trivia/suggestion-core'

type Option = { name: string; type: number; value?: unknown; focused?: boolean; options?: Option[] }
type DiscordUser = { id: string; username?: string; global_name?: string | null; avatar?: string | null; bot?: boolean }

export interface Interaction {
  type: number
  /** Needed to edit a deferred reply via the interaction webhook. */
  application_id?: string
  token?: string
  guild_id?: string
  channel_id?: string
  /** The message a component (or a modal opened from one) belongs to. */
  message?: { id: string; channel_id?: string }
  data?: {
    name?: string
    options?: Option[]
    custom_id?: string
    component_type?: number
    /** Modal submit: action rows of text inputs. */
    components?: Array<{ type: number; components?: Array<{ type: number; custom_id?: string; value?: string }> }>
    resolved?: {
      users?: Record<string, DiscordUser>
      members?: Record<string, { roles?: string[]; joined_at?: string; nick?: string | null }>
    }
  }
  member?: { user?: DiscordUser; roles?: string[]; joined_at?: string; nick?: string | null; avatar?: string | null }
  user?: DiscordUser
  /** The interaction id (kept in the audit event of /task add). */
  id?: string
  /** The user's Discord locale ("fr", "es-ES", ...). */
  locale?: string
}

type AllowedMentions = { parse: string[]; users?: string[] }

type MessageData = {
  content?: string
  embeds?: Embed[]
  flags?: number
  allowed_mentions: AllowedMentions
  components?: unknown[]
}

export interface InteractionResponse {
  type: number
  data?: Partial<MessageData> & {
    choices?: Array<{ name: string; value: string | number }>
    /** Modal (type 9). */
    custom_id?: string
    title?: string
  }
}

type Spin<T> = Promise<({ ok: true; bet: number; balance: number; payout: number } & T) | { ok: false; reason: 'cooldown'; readyAt: Date }>

export interface HandlerDeps {
  guildId: string | undefined
  /** PizzaDAO member name for a Discord id (null if none). Optional; used for the embed author line. */
  memberName?: (discordId: string) => Promise<string | null>
  /** The member's website PFP (composed / static / dough ball / default; site-relative or https), null if no member. Optional; used for the embed author icon. */
  memberPfp?: (discordId: string) => Promise<string | null>
  /** Currency label, e.g. the guild's <:pepperoni:...> emoji. */
  currency?: string
  getWallet: (discordId: string) => Promise<number>
  doWork: (discordId: string) => Promise<
    | { ok: true; amount: number; balance: number; prompt: string; earnedToday?: number; dailyCap?: number }
    | { ok: false; readyAt: Date }
    | { ok: false; capReached: true; resetAt: Date; dailyCap: number }
  >
  collectIncome: (discordId: string, roleIds: string[]) => Promise<IncomeResult & { unresolved?: string[] }>
  pay: (fromId: string, toId: string, amount: number) => Promise<unknown>
  leaderboard: () => Promise<Array<{ userId: string; balance: number }>>
  gamesEnabled: () => boolean | Promise<boolean>
  startBlackjack: (discordId: string, bet: number) => Promise<BlackjackStart>
  blackjackAction: (discordId: string, gameId: string, action: 'hit' | 'stand') => Promise<BlackjackMove>
  roulette: (discordId: string, bet: number, space: string) => Spin<{ landed: number; color: string; space: string; multiplier: number }>
  slots: (discordId: string, bet: number) => Spin<{ reels: string[]; multiplier: number }>
  shopItems: () => Promise<Array<{ id: number; name: string; price: number; quantity: number; description?: string | null }>>
  buy: (discordId: string, itemId: number, quantity: number) => Promise<{ item: string; quantity: number; totalCost: number; hasRedemptionCode?: boolean }>
  /** Whether member.roles may run /add-money and /remove-money (ADMIN_ROLE_IDS, Pepperoni Mafia, PEP_ADMIN_ROLE_*). */
  isAdmin: (memberRoles: string[]) => Promise<boolean>
  /** Largest single admin grant (ADMIN_GRANT_MAX). */
  adminGrantMax: number
  addMoney: (adminId: string, targetId: string, amount: number, reason: string) => Promise<AdminAdjustResult>
  removeMoney: (adminId: string, targetId: string, amount: number, reason: string) => Promise<AdminAdjustResult>
  /** Optional audit post (PEP_ADMIN_LOG_CHANNEL_ID). Must not throw or block the reply. */
  logAdmin?: (text: string) => void
  /**
   * /missions. `rateLimit` returns when the member may run it again (null =
   * allowed now, and counts this use). `defer` schedules the verifier run and
   * the webhook edit of the deferred reply; it must not block (route: after()).
   */
  missions?: {
    rateLimit: (discordId: string) => Promise<Date | null>
    defer: (job: MissionsJob) => void
  }
  /**
   * /progress (calls.progressReportEnabled). `enabled` is checked first, so a disabled command
   * never uses up the channel's rate limit. `rateLimit` returns when the channel may run it again
   * (null = allowed now, and counts this use). `defer` builds the report and edits the deferred
   * public reply; it must not block (route: after()). `crewChoices` feeds the option's autocomplete.
   */
  progress?: {
    enabled: () => Promise<boolean>
    rateLimit: (channelId: string) => Promise<Date | null>
    defer: (job: ProgressJob) => void
    crewChoices: (query: string) => Promise<Array<{ name: string; value: string }>>
  }
  /**
   * /live (calls.liveAnnounceCommandEnabled). `enabled` is checked first; `canRun` is the host / admin
   * role check on the invoker's roles; `defer` posts (once per call) and edits the deferred ephemeral
   * reply; it must not block (route: after()).
   */
  live?: {
    enabled: () => Promise<boolean>
    canRun: (roles: string[]) => Promise<boolean>
    defer: (job: LiveJob) => void
  }
  /**
   * /metalhead updates | stop | pause | resume | skip | script (discord.metalheadCommandEnabled).
   * `enabled` is checked first so a disabled command uses no rate limit. `defer` does the work and
   * edits the deferred ephemeral reply; it must not block (route: after()).
   */
  metalhead?: {
    enabled: () => Promise<boolean>
    rateLimit: (discordId: string) => Promise<Date | null>
    defer: (job: MetalheadJob) => void
    callChoices: () => Promise<Array<{ name: string; value: string }>>
  }
  /**
   * /vouch, /level and /profile (./member-commands.ts), each behind its own setting. `enabled` is
   * checked first so a disabled command uses no rate limit. `defer` builds the reply and edits the
   * deferred ephemeral message; it must not block (route: after()).
   */
  memberCommands?: {
    enabled: (name: MemberCommandName) => Promise<boolean>
    rateLimit: (discordId: string) => Promise<Date | null>
    defer: (job: MemberCommandJob) => void
  }
  /**
   * /bounty list | claim | mine | giveup (./bounty-command.ts, discord.bountyCommandEnabled). `enabled` is
   * checked first so a disabled command uses no rate limit. `defer` builds the reply and edits the deferred
   * ephemeral message; it must not block (route: after()). `choices` feeds the autocomplete: crews for
   * list's `crew`, open bounties (not the member's own) for claim, the member's claims for giveup.
   */
  bounty?: {
    enabled: () => Promise<boolean>
    rateLimit: (discordId: string) => Promise<Date | null>
    defer: (job: BountyJob) => void
    choices: (kind: 'crew' | 'claim' | 'giveup', discordId: string, query: string) => Promise<Array<{ name: string; value: string | number }>>
  }
  /**
   * /task list | claim | mine | drop | add (./task-command.ts, discord.taskCommandEnabled), crew tasks rather than
   * bounties. Same shape as `bounty`: `enabled` is checked first, `defer` edits the deferred ephemeral
   * message and must not block (route: after()). `choices` feeds the autocomplete: crews for list's `crew`,
   * open tasks for claim, the member's own tasks for drop (values are task ids), and for add's `crew` the
   * crews the member can probably add to first (`roles` are the caller's Discord role ids; a hint only,
   * the deferred step checks permission). `addRateLimit` is the extra limit on writes (add only).
   */
  task?: {
    enabled: () => Promise<boolean>
    rateLimit: (discordId: string) => Promise<Date | null>
    addRateLimit: (discordId: string) => Promise<Date | null>
    defer: (job: TaskJob) => void
    choices: (kind: 'crew' | 'claim' | 'drop' | 'addCrew', discordId: string, query: string, roles?: string[]) => Promise<Array<{ name: string; value: string | number }>>
    /** The clock (tests). */
    now?: () => Date
  }
  /**
   * /trivia leaderboard | start | skip (./trivia-command.ts, trivia.enabled, production only). start and skip are
   * admin only (isAdmin on the member's roles) and are refused before anything else is checked. `enabled` is
   * checked next so a disabled command uses no rate limit. `defer` does the work and edits the deferred reply;
   * it must not block (route: after()).
   */
  trivia?: {
    enabled: () => Promise<boolean>
    rateLimit: (discordId: string) => Promise<Date | null>
    defer: (job: TriviaJob) => void
    /** /trivia suggest, on the modal's submit: validate and store the suggestion (5 per member per day). Never throws. */
    suggest: (discordId: string, input: { question: string; answer: string; aliases: string; source: string; category: string }) => Promise<SuggestResult>
  }
  /** Mission review card buttons and the Reject modal (./mission-review.ts). */
  missionReview?: MissionReviewDeps
  /** Call review card buttons (./call-review.ts, custom ids `cr:`). */
  callReview?: CallReviewDeps
  /** Song vote buttons (`sv:` ids, calls.songVoteEnabled). */
  songVote?: SongVoteDeps
  /** Task proposal card buttons (./task-proposal-review.ts, custom ids `tp:`). */
  taskProposals?: ProposalReviewDeps
  /** Follow-up DM buttons and Reply modal (./followups.ts). */
  followups?: FollowUpInteractionDeps
  /** Reminder DM Stop button (./reminders.ts, custom ids `rm:`). */
  reminders?: ReminderInteractionDeps
  /**
   * Hackathon team buttons (`hk:` ids), the Start-a-team form and /hackathon (./hackathon.ts). Every one is
   * deferred at once (no I/O before the answer); the switches and rules are checked in the deferred job.
   */
  hackathon?: HackathonInteractionDeps
}

/** What the deferred /missions follow-up needs. */
export interface MissionsJob {
  discordId: string
  roles: string[]
  applicationId: string
  token: string
  author?: EmbedAuthor
}

/** What the deferred /live follow-up needs. */
export interface LiveJob {
  applicationId: string
  token: string
  /** The stream option, validated (an x.com / twitter.com broadcast or status link). */
  stream?: string
  author?: EmbedAuthor
}

/** What the deferred /progress follow-up needs. */
export interface ProgressJob {
  applicationId: string
  token: string
  /** The crew option, if the member typed one. */
  crew?: string
  author?: EmbedAuthor
}

export const METALHEAD_SUBCOMMANDS = ['updates', 'stop', 'pause', 'resume', 'skip', 'script'] as const

/** What the deferred /metalhead follow-up needs. */
export interface MetalheadJob {
  sub: (typeof METALHEAD_SUBCOMMANDS)[number]
  discordId: string
  displayName: string
  /** Guild admin (isAdmin on the member's roles). */
  admin: boolean
  /** The channel the command was typed in. */
  channelId?: string
  /** The call choice (a live session id), if the member picked one. */
  call?: string
  applicationId: string
  token: string
  author?: EmbedAuthor
}

const n = (v: number) => v.toLocaleString('en-US')
const rel = (d: Date) => `<t:${Math.ceil(d.getTime() / 1000)}:R>`
const SNOWFLAKE = /^\d{5,25}$/
const NO_PINGS: AllowedMentions = { parse: [] }

/** Builds replies with the invoking member as the embed author. */
class Out {
  constructor(readonly author: EmbedAuthor | undefined) {}

  embed(tone: Tone, headline: string, body?: string, fields?: EmbedField[]): Embed {
    return makeEmbed(tone, headline, body, { author: this.author, fields })
  }

  /** Public (or ephemeral) message. `ping` puts that user's mention in content and lets it notify them. */
  send(
    tone: Tone,
    headline: string,
    body?: string,
    opts: { ephemeral?: boolean; components?: unknown[]; ping?: string; fields?: EmbedField[] } = {},
  ): InteractionResponse {
    return {
      type: ResponseType.CHANNEL_MESSAGE,
      data: {
        ...(opts.ping ? { content: `<@${opts.ping}>` } : {}),
        embeds: [this.embed(tone, headline, body, opts.fields)],
        ...(opts.ephemeral ? { flags: EPHEMERAL } : {}),
        allowed_mentions: opts.ping ? { parse: [], users: [opts.ping] } : NO_PINGS,
        ...(opts.components ? { components: opts.components } : {}),
      },
    }
  }

  ok(headline: string, body?: string, opts: { ephemeral?: boolean; components?: unknown[]; ping?: string; fields?: EmbedField[] } = {}) {
    return this.send('success', headline, body, opts)
  }

  /** Errors and refusals: red, ephemeral. */
  error(headline: string, body?: string) {
    return this.send('error', headline, body, { ephemeral: true })
  }

  /** Cooldowns: amber, ephemeral. */
  wait(headline: string, body?: string, components?: unknown[]) {
    return this.send('cooldown', headline, body, { ephemeral: true, components })
  }

  update(embed: Embed, components: unknown[]): InteractionResponse {
    return { type: ResponseType.UPDATE_MESSAGE, data: { embeds: [embed], allowed_mentions: NO_PINGS, components } }
  }
}

const opt = (i: Interaction, name: string) => i.data?.options?.find((o) => o.name === name)?.value

const MEMBER_NAME_BUDGET_MS = 300

/** Run a lookup under a hard time budget; null on timeout or error. */
async function withBudget<T>(fn: (id: string) => Promise<T>, id: string): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      fn(id),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), MEMBER_NAME_BUDGET_MS) }),
    ])
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Member-name lookup with a hard time budget; null on timeout, error, or no name. */
async function lookupMemberName(fn: (id: string) => Promise<string | null>, id: string): Promise<string | null> {
  const name = await withBudget(fn, id)
  return typeof name === 'string' && name.trim() ? name.trim() : null
}

/** PFP lookup with the same budget; an absolute https URL, or null (keep the default icon). */
async function lookupMemberPfp(fn: (id: string) => Promise<string | null>, id: string): Promise<string | null> {
  const raw = await withBudget(fn, id)
  if (typeof raw !== 'string') return null
  const v = raw.trim()
  const abs = v.startsWith('/') && !v.startsWith('//') ? `${SITE_URL}${v}` : v
  return abs.startsWith('https://') ? abs : null
}

export async function handleInteraction(i: Interaction, deps: HandlerDeps): Promise<InteractionResponse> {
  if (i.type === InteractionType.PING) return { type: ResponseType.PONG }
  const invoker = i.member ? { ...i.member, guildId: i.guild_id } : i.user ? { user: i.user } : undefined
  const author = authorFor(invoker)
  // DM follow-up / reminder buttons build their own replies, so they skip the name lookup.
  const dmButton = (i.type === InteractionType.MESSAGE_COMPONENT || i.type === InteractionType.MODAL_SUBMIT) && (isFollowUpInteraction(i) || isReminderInteraction(i))
  if (author && (deps.memberName || deps.memberPfp) && invoker?.user?.id && i.type !== InteractionType.AUTOCOMPLETE && !dmButton) {
    const id = invoker.user.id
    const [name, pfp] = await Promise.all([
      deps.memberName ? lookupMemberName(deps.memberName, id) : null,
      deps.memberPfp ? lookupMemberPfp(deps.memberPfp, id) : null,
    ])
    if (name) author.name = sliceUnits(name, 256)
    if (pfp) author.icon_url = pfp
  }
  const out = new Out(author)
  const known: number[] = [
    InteractionType.APPLICATION_COMMAND,
    InteractionType.MESSAGE_COMPONENT,
    InteractionType.AUTOCOMPLETE,
    InteractionType.MODAL_SUBMIT,
  ]
  if (!known.includes(i.type)) return out.error('Unsupported interaction.')

  // Follow-up buttons live in direct messages, which have no guild id: handled before the guild check.
  if ((i.type === InteractionType.MESSAGE_COMPONENT || i.type === InteractionType.MODAL_SUBMIT) && isFollowUpInteraction(i)) {
    const fuUser = i.member?.user?.id ?? i.user?.id
    if (!fuUser) return out.error('Could not identify you.')
    if (!deps.followups) return out.error('Unknown button.')
    try {
      return await handleFollowUpInteraction(i, fuUser, deps.followups)
    } catch (err) {
      console.error('[discord/interactions] follow-up action failed:', err instanceof Error ? err.message.slice(0, 160) : 'error')
      return out.error('Something went wrong. Please try again.')
    }
  }

  // Reminder DM buttons (rm:) also live in direct messages. The actor is the invoking user only.
  if (i.type === InteractionType.MESSAGE_COMPONENT && isReminderInteraction(i)) {
    const rmUser = i.member?.user?.id ?? i.user?.id
    if (!rmUser) return out.error('Could not identify you.')
    if (!deps.reminders) return out.error('Unknown button.')
    try {
      return await handleReminderInteraction(i, rmUser, deps.reminders)
    } catch (err) {
      console.error('[discord/interactions] reminder action failed:', err instanceof Error ? err.message.slice(0, 160) : 'error')
      return out.error('Something went wrong. Please try again.')
    }
  }

  if (!deps.guildId || i.guild_id !== deps.guildId) {
    if (i.type === InteractionType.AUTOCOMPLETE) return { type: ResponseType.AUTOCOMPLETE_RESULT, data: { choices: [] } }
    return out.error('These commands only work in the PizzaDAO server.')
  }
  const userId = i.member?.user?.id ?? i.user?.id
  if (!userId) return out.error('Could not identify you.')
  const cur = deps.currency ?? '$PEP'

  try {
    if (i.type === InteractionType.AUTOCOMPLETE) return await autocomplete(i, deps)
    if (i.type === InteractionType.MESSAGE_COMPONENT) return await component(i, userId, deps, cur, out)
    if (i.type === InteractionType.MODAL_SUBMIT) {
      if (i.data?.custom_id === LIVE_MODAL_ID) {
        const value = i.data.components?.flatMap((r) => r.components ?? []).find((c) => c.custom_id === LIVE_STREAM_INPUT_ID)?.value
        return await startLive(i, deps, out, value)
      }
      if (i.data?.custom_id === TRIVIA_SUGGEST_MODAL_ID) return await triviaSuggestSubmit(i, userId, deps, out)
      if (isHackathonInteraction(i)) {
        if (!deps.hackathon) return out.error('Unknown form.')
        return handleHackathonModal(i, userId, deps.hackathon, out.author)
      }
      if (!deps.missionReview) return out.error('Unknown form.')
      return await handleReviewModal(i, userId, deps.missionReview, (h, b) => out.error(h, b))
    }
    return await command(i, userId, deps, cur, out)
  } catch (err) {
    // Validation problems (bad amount, insufficient funds, out of stock...) are user errors.
    if (err instanceof ApiError && err.statusCode < 500) return out.error(err.message)
    throw err
  }
}

/** /trivia suggest, modal submit: the same enabled check as the command, then validate + store + a private reply. */
async function triviaSuggestSubmit(i: Interaction, userId: string, deps: HandlerDeps, out: Out): Promise<InteractionResponse> {
  if (!deps.trivia || !(await deps.trivia.enabled())) return out.error("/trivia isn't enabled yet.")
  let result: SuggestResult
  try {
    result = await deps.trivia.suggest(userId, readTriviaSuggestModal(i.data?.components))
  } catch (err) {
    console.error('[/trivia suggest] failed:', err instanceof Error ? err.message.slice(0, 160) : 'error')
    result = { status: 'error' }
  }
  const [tone, headline, body] = triviaSuggestReply(result, SUGGESTIONS_PER_DAY)
  return out.send(tone, headline, body, { ephemeral: true })
}

const LIVE_MODAL_ID = 'live:stream'
const LIVE_STREAM_INPUT_ID = 'stream'

/** /live proper (the option, or the modal's answer): checks, validates the stream link (blank = none), defers. */
async function startLive(i: Interaction, deps: HandlerDeps, out: Out, raw: unknown): Promise<InteractionResponse> {
  if (!deps.live || !(await deps.live.enabled())) return out.error("/live isn't enabled yet.")
  if (!i.application_id || !i.token) return out.error('Could not start the command. Please try again.')
  if (!(await deps.live.canRun(i.member?.roles ?? []))) return out.error('Only hosts and admins can use /live.')
  let stream: string | undefined
  if (typeof raw === 'string' && raw.trim()) {
    const link = normalizeStreamLink(raw)
    if (!link) return out.error('The stream link must be an x.com or twitter.com broadcast or post link (https://x.com/i/broadcasts/...).')
    stream = link
  }
  deps.live.defer({
    applicationId: i.application_id,
    token: i.token,
    ...(stream ? { stream } : {}),
    author: out.author,
  })
  return { type: ResponseType.DEFERRED_CHANNEL_MESSAGE, data: { flags: EPHEMERAL, allowed_mentions: NO_PINGS } }
}

async function command(i: Interaction, userId: string, deps: HandlerDeps, cur: string, out: Out): Promise<InteractionResponse> {
  const pep = (v: number) => `${cur} **${n(v)}**`
  const amt = (v: number) => `${cur} ${n(v)}`
  switch (i.data?.name) {
    case 'balance': {
      const target = opt(i, 'member')
      const who = typeof target === 'string' && SNOWFLAKE.test(target) ? target : userId
      const wallet = await deps.getWallet(who)
      return out.ok(who === userId ? 'Your balance' : `Balance of <@${who}>`, undefined, {
        ephemeral: true,
        fields: [{ name: 'Wallet', value: amt(wallet), inline: true }],
      })
    }

    case 'work': {
      const r = await deps.doWork(userId)
      if (!r.ok && 'capReached' in r) return out.wait("You've done enough work today.", `Come back after 00:00 UTC (${rel(r.resetAt)}).`)
      if (!r.ok) return out.wait("You're still on your break.", `You can /work again ${rel(r.readyAt)}.`)
      const text = r.prompt.split('{amount}').join(pep(r.amount))
      const today = r.dailyCap && r.dailyCap > 0 && r.earnedToday !== undefined ? ` (${r.earnedToday}/${r.dailyCap} today)` : ''
      return out.ok('Shift complete!', `${text}\n\nEarned: ${amt(r.amount)}${today} • Balance: ${amt(r.balance)}`)
    }

    case 'collect': {
      const r = await deps.collectIncome(userId, i.member?.roles ?? [])
      if (r.paid.length === 0 && r.waiting.length === 0) {
        return out.error("None of your roles pay income.", 'Role income comes from roles like Crew Member and Pizza Holder.')
      }
      const waiting = r.waiting.map((w) => `${roleLabel(w.roleId, w.name)}: next collection ${rel(w.readyAt)}`)
      if (r.paid.length === 0) return out.wait('Nothing to collect yet.', waiting.join('\n'))
      const paid = [...r.paid].sort((a, b) => b.amount - a.amount).map((p) => `${roleLabel(p.roleId, p.name)} ${amt(p.amount)}`)
      const body = [numbered(paid), '', `Total: ${amt(r.total)} • Balance: ${amt(r.balance)}`]
      if (waiting.length) body.push('', ...waiting)
      return out.ok('Role income successfully collected!', body.join('\n'))
    }

    case 'pay': {
      const to = opt(i, 'member')
      const amount = opt(i, 'amount')
      if (typeof to !== 'string' || !SNOWFLAKE.test(to)) return out.error('Pick a member to pay.')
      if (to === userId) return out.error("You can't pay yourself.")
      if (i.data?.resolved?.users?.[to]?.bot) return out.error("You can't pay a bot.")
      if (typeof amount !== 'number' || !Number.isInteger(amount) || amount <= 0) {
        return out.error('Amount must be a positive whole number.')
      }
      await deps.pay(userId, to, amount)
      return out.ok('Payment sent!', `<@${userId}> paid <@${to}> ${pep(amount)}.`, { ping: to })
    }

    case 'leaderboard': {
      const rows = await deps.leaderboard()
      if (rows.length === 0) return out.error('Nobody has any $PEP yet.')
      return out.ok('$PEP leaderboard', numbered(rows.map((r) => `<@${r.userId}> ${amt(r.balance)}`)))
    }

    case 'blackjack': {
      if (!(await deps.gamesEnabled())) return out.error("Games aren't enabled yet.")
      const r = await deps.startBlackjack(userId, Number(opt(i, 'bet')))
      if (!r.ok && r.reason === 'cooldown') return out.wait('Slow down.', `You can play again ${rel(r.readyAt)}.`)
      if (!r.ok) return out.wait('You already have a hand in play.', renderBlackjack(r.game, cur).lines.join('\n'), blackjackButtons(r.game))
      return {
        type: ResponseType.CHANNEL_MESSAGE,
        data: { embeds: [blackjackEmbed(r.game, cur, out, r.balance, userId)], allowed_mentions: NO_PINGS, components: blackjackButtons(r.game) },
      }
    }

    case 'roulette': {
      if (!(await deps.gamesEnabled())) return out.error("Games aren't enabled yet.")
      const r = await deps.roulette(userId, Number(opt(i, 'bet')), String(opt(i, 'space') ?? ''))
      if (!r.ok) return out.wait('Slow down.', `You can play again ${rel(r.readyAt)}.`)
      const dot = r.color === 'red' ? '🔴' : r.color === 'black' ? '⚫' : '🟢'
      const body = `🎡 <@${userId}> bet ${pep(r.bet)} on **${r.space}**. The ball lands on ${dot} **${r.landed}**.\n\nBalance: ${amt(r.balance)}`
      return r.payout > 0 ? out.ok(`You win ${pep(r.payout)} (${r.multiplier}x)!`, body) : out.send('error', 'You lose.', body)
    }

    case 'slots': {
      if (!(await deps.gamesEnabled())) return out.error("Games aren't enabled yet.")
      const r = await deps.slots(userId, Number(opt(i, 'bet')))
      if (!r.ok) return out.wait('Slow down.', `You can play again ${rel(r.readyAt)}.`)
      const reels = r.reels.map((s) => SLOT_EMOJI[s as SlotSymbol] ?? s).join(' | ')
      const body = `🎰 <@${userId}> bet ${pep(r.bet)}\n[ ${reels} ]\n\nBalance: ${amt(r.balance)}`
      if (r.multiplier > 1) return out.ok(`You win ${pep(r.payout)} (${r.multiplier}x)!`, body)
      if (r.multiplier === 1) return out.ok('Stake back.', body)
      return out.send('error', 'No luck.', body)
    }

    case 'shop': {
      const items = await deps.shopItems()
      if (items.length === 0) return out.error('The shop is empty right now.')
      const lines = items.map(
        (it) => `**${escapeMd(it.name)}** ${amt(it.price)}${it.quantity === -1 ? '' : it.quantity > 0 ? ` (${n(it.quantity)} left)` : ' (sold out)'}`,
      )
      return out.ok('$PEP shop', `${numbered(lines)}\n\nBuy with /buy, or at [${SITE_HOST}/pep](<${SITE_URL}/pep>)`, { ephemeral: true })
    }

    case 'buy': {
      const raw = String(opt(i, 'item') ?? '').trim()
      const qtyRaw = opt(i, 'quantity')
      const quantity = qtyRaw === undefined ? 1 : Number(qtyRaw)
      if (!Number.isInteger(quantity) || quantity <= 0) return out.error('Quantity must be a positive whole number.')
      const items = await deps.shopItems()
      const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
      const item = items.find((it) => String(it.id) === raw) ?? items.find((it) => norm(it.name) === norm(raw))
      if (!item) return out.error(`No shop item called "${escapeMd(raw)}".`, 'See /shop.')
      const r = await deps.buy(userId, item.id, quantity)
      // Never the code itself in a channel reply: it is in the member's inventory on the site.
      const codeNote = r.hasRedemptionCode ? `\nYour Proof of Pizza code is in your inventory on [${SITE_HOST}/pep](<${SITE_URL}/pep>).` : ''
      return out.ok('Purchase complete!', `🛍️ You bought ${r.quantity}x **${escapeMd(r.item)}** for ${pep(r.totalCost)}.${codeNote}`, { ephemeral: true })
    }

    case 'add-money':
    case 'remove-money':
      return adminMoney(i, userId, deps, cur, out, i.data.name === 'add-money')

    case 'missions': {
      if (!deps.missions) return out.error('Missions are not available right now.')
      if (!i.application_id || !i.token) return out.error('Could not start the check. Please try again.')
      const readyAt = await deps.missions.rateLimit(userId)
      if (readyAt) return out.wait('Slow down.', `You can check your missions again ${rel(readyAt)}.`)
      deps.missions.defer({
        discordId: userId,
        roles: i.member?.roles ?? [],
        applicationId: i.application_id,
        token: i.token,
        author: out.author,
      })
      // "Pepperoni Bot is thinking..." (ephemeral); the result is edited in.
      return { type: ResponseType.DEFERRED_CHANNEL_MESSAGE, data: { flags: EPHEMERAL } }
    }

    case 'vouch':
    case 'level':
    case 'profile': {
      const name = i.data.name as MemberCommandName
      if (!deps.memberCommands || !(await deps.memberCommands.enabled(name))) return out.error(`/${name} isn't enabled yet.`)
      if (!i.application_id || !i.token) return out.error('Could not start the command. Please try again.')
      const target = opt(i, 'member')
      if (target !== undefined && (typeof target !== 'string' || !SNOWFLAKE.test(target))) return out.error('Pick a member.')
      if (typeof target === 'string' && i.data?.resolved?.users?.[target]?.bot) return out.error(name === 'vouch' ? "You can't vouch for a bot." : 'Bots have no profile.')
      if (name === 'vouch' && !target) return out.error('Pick a member to vouch for.')
      if (name === 'vouch' && target === userId) return out.error("You can't vouch for yourself.")
      const readyAt = await deps.memberCommands.rateLimit(userId)
      if (readyAt) return out.wait('Slow down.', `You can use this again ${rel(readyAt)}.`)
      deps.memberCommands.defer({
        name,
        discordId: userId,
        ...(typeof target === 'string' ? { targetDiscordId: target } : {}),
        applicationId: i.application_id,
        token: i.token,
        author: out.author,
      })
      // "Metalhead is thinking..." (only you see it); the reply is edited in.
      return { type: ResponseType.DEFERRED_CHANNEL_MESSAGE, data: { flags: EPHEMERAL } }
    }

    case 'progress': {
      if (!deps.progress || !(await deps.progress.enabled())) return out.error("/progress isn't enabled yet.")
      if (!i.application_id || !i.token || !i.channel_id) return out.error('Could not start the report. Please try again.')
      const readyAt = await deps.progress.rateLimit(i.channel_id)
      if (readyAt) return out.wait('A progress report was just posted here.', `You can run /progress in this channel again ${rel(readyAt)}.`)
      const crew = opt(i, 'crew')
      deps.progress.defer({
        applicationId: i.application_id,
        token: i.token,
        ...(typeof crew === 'string' && crew.trim() ? { crew: crew.trim().slice(0, 80) } : {}),
        author: out.author,
      })
      // "Metalhead is thinking..." (public); the report is edited in.
      return { type: ResponseType.DEFERRED_CHANNEL_MESSAGE, data: { allowed_mentions: NO_PINGS } }
    }

    case 'live': {
      const raw = opt(i, 'stream')
      // No stream option: ask for the link in a modal (the checks run again on submit).
      if (!(typeof raw === 'string' && raw.trim())) {
        if (!deps.live || !(await deps.live.enabled())) return out.error("/live isn't enabled yet.")
        if (!(await deps.live.canRun(i.member?.roles ?? []))) return out.error('Only hosts and admins can use /live.')
        return {
          type: ResponseType.MODAL,
          data: {
            custom_id: LIVE_MODAL_ID,
            title: 'Go live',
            components: [
              {
                type: 1,
                components: [
                  { type: 4, custom_id: LIVE_STREAM_INPUT_ID, style: 1, label: 'X stream link', placeholder: 'https://x.com/...', max_length: 300, required: false },
                ],
              },
            ],
          },
        }
      }
      return startLive(i, deps, out, raw)
    }

    case 'metalhead': {
      if (!deps.metalhead || !(await deps.metalhead.enabled())) return out.error("/metalhead isn't enabled yet.")
      if (!i.application_id || !i.token) return out.error('Could not start the command. Please try again.')
      const subOpt = i.data?.options?.[0] as { name?: string; options?: Option[] } | undefined
      const sub = METALHEAD_SUBCOMMANDS.find((s) => s === subOpt?.name)
      if (!sub) return out.error('Pick one of: updates, stop, pause, resume, skip, script.')
      const readyAt = await deps.metalhead.rateLimit(userId)
      if (readyAt) return out.wait('Slow down.', `You can use /metalhead again ${rel(readyAt)}.`)
      const callOpt = subOpt?.options?.find((o) => o.name === 'call')?.value
      const member = i.member ? { ...i.member, guildId: i.guild_id } : undefined
      deps.metalhead.defer({
        sub,
        discordId: userId,
        displayName: displayName(member ?? {}),
        admin: await deps.isAdmin(i.member?.roles ?? []).catch(() => false),
        ...(i.channel_id ? { channelId: i.channel_id } : {}),
        ...(typeof callOpt === 'string' && callOpt.trim() ? { call: callOpt.trim().slice(0, 100) } : {}),
        applicationId: i.application_id,
        token: i.token,
        author: out.author,
      })
      // "Metalhead is thinking..." (only you see it); the reply is edited in.
      return { type: ResponseType.DEFERRED_CHANNEL_MESSAGE, data: { flags: EPHEMERAL } }
    }

    case 'bounty': {
      if (!deps.bounty || !(await deps.bounty.enabled())) return out.error("/bounty isn't enabled yet.")
      if (!i.application_id || !i.token) return out.error('Could not start the command. Please try again.')
      const subOpt = i.data?.options?.[0] as { name?: string; options?: Option[] } | undefined
      const sub = BOUNTY_SUBCOMMANDS.find((s) => s === subOpt?.name)
      if (!sub) return out.error('Pick one of: list, claim, mine, giveup.')
      const crewRaw = subOpt?.options?.find((o) => o.name === 'crew')?.value
      const bountyRaw = subOpt?.options?.find((o) => o.name === 'bounty')?.value
      let crewId: string | undefined
      if (sub === 'list' && crewRaw !== undefined && crewRaw !== '') {
        crewId = typeof crewRaw === 'string' ? normalizeCrewId(crewRaw) : ''
        if (!crewId || !CREW_ID_PATTERN.test(crewId)) return out.error('Pick a crew from the list.')
      }
      let bountyId: number | undefined
      if (sub === 'claim' || sub === 'giveup') {
        if (typeof bountyRaw !== 'number' || !Number.isSafeInteger(bountyRaw) || bountyRaw < 1) return out.error('Pick a bounty.', 'Choose one from the list, or type its #id.')
        bountyId = bountyRaw
      }
      const readyAt = await deps.bounty.rateLimit(userId)
      if (readyAt) return out.wait('Slow down.', `You can use /bounty again ${rel(readyAt)}.`)
      deps.bounty.defer({
        sub,
        discordId: userId,
        ...(crewId ? { crewId } : {}),
        ...(bountyId ? { bountyId } : {}),
        applicationId: i.application_id,
        token: i.token,
        author: out.author,
      })
      // "Pepperoni Bot is thinking..." (only you see it); the reply is edited in.
      return { type: ResponseType.DEFERRED_CHANNEL_MESSAGE, data: { flags: EPHEMERAL } }
    }

    case 'task': {
      if (!deps.task || !(await deps.task.enabled())) return out.error("/task isn't enabled yet.")
      if (!i.application_id || !i.token) return out.error('Could not start the command. Please try again.')
      const subOpt = i.data?.options?.[0] as { name?: string; options?: Option[] } | undefined
      const sub = TASK_SUBCOMMANDS.find((s) => s === subOpt?.name)
      if (!sub) return out.error('Pick one of: list, claim, mine, drop, add.')
      const crewRaw = subOpt?.options?.find((o) => o.name === 'crew')?.value
      const taskRaw = subOpt?.options?.find((o) => o.name === 'task')?.value
      let crewId: string | undefined
      if (sub === 'add' || (sub === 'list' && crewRaw !== undefined && crewRaw !== '')) {
        crewId = typeof crewRaw === 'string' ? normalizeCrewId(crewRaw) : ''
        if (!crewId || !CREW_ID_PATTERN.test(crewId)) return out.error('Pick a crew from the list.')
      }
      let taskId: string | undefined
      if (sub === 'claim' || sub === 'drop') {
        if (typeof taskRaw !== 'string' || !/^[a-z0-9]{20,40}$/.test(taskRaw)) return out.error('Pick a task from the list.')
        taskId = taskRaw
      }
      // add: the text, priority and due date are checked here so a typo is answered at once.
      let add: { label: string; priority: string | null; due: string | null } | undefined
      if (sub === 'add') {
        const text = cleanTaskText(taskRaw)
        if (!text.ok) return out.error(text.error)
        const priority = parsePriority(subOpt?.options?.find((o) => o.name === 'priority')?.value)
        if (!priority.ok) return out.error(priority.error)
        const due = parseDue(subOpt?.options?.find((o) => o.name === 'due')?.value, (deps.task.now ?? (() => new Date()))())
        if (!due.ok) return out.error(due.error)
        add = { label: text.label, priority: priority.priority, due: due.due }
      }
      const readyAt = await deps.task.rateLimit(userId)
      if (readyAt) return out.wait('Slow down.', `You can use /task again ${rel(readyAt)}.`)
      if (add) {
        const addReadyAt = await deps.task.addRateLimit(userId)
        if (addReadyAt) return out.wait('Slow down.', `You can add more tasks ${rel(addReadyAt)}.`)
      }
      deps.task.defer({
        sub,
        discordId: userId,
        ...(crewId ? { crewId } : {}),
        ...(taskId ? { taskId } : {}),
        ...(add ?? {}),
        ...(add && i.id ? { interactionId: i.id } : {}),
        applicationId: i.application_id,
        token: i.token,
        author: out.author,
      })
      // "Pepperoni Bot is thinking..." (only you see it); the reply is edited in.
      return { type: ResponseType.DEFERRED_CHANNEL_MESSAGE, data: { flags: EPHEMERAL } }
    }

    case 'trivia': {
      if (!deps.trivia) return out.error("/trivia isn't enabled yet.")
      const subOpt = i.data?.options?.[0] as { name?: string; options?: Option[] } | undefined
      const sub = TRIVIA_SUBCOMMANDS.find((s) => s === subOpt?.name)
      if (!sub) return out.error('Pick one of: leaderboard, start, skip, report, suggest.')
      // Admin gate first, so non-admins learn nothing else (same as /add-money).
      if (TRIVIA_ADMIN_SUBCOMMANDS.includes(sub) && !(await deps.isAdmin(i.member?.roles ?? []).catch(() => false))) {
        return out.error('Only admins can use this command.')
      }
      if (!(await deps.trivia.enabled())) return out.error("/trivia isn't enabled yet.")
      if (!i.application_id || !i.token) return out.error('Could not start the command. Please try again.')
      const readyAt = await deps.trivia.rateLimit(userId)
      if (readyAt) return out.wait('Slow down.', `You can use /trivia again ${rel(readyAt)}.`)
      // /trivia suggest: ask in a modal (the checks run again, and the daily cap applies, on submit).
      if (sub === 'suggest') return { type: ResponseType.MODAL, data: triviaSuggestModal() }
      const isPublic = sub === 'leaderboard' && subOpt?.options?.find((o) => o.name === 'public')?.value === true
      const reasonRaw = sub === 'report' ? subOpt?.options?.find((o) => o.name === 'reason')?.value : undefined
      const reason = typeof reasonRaw === 'string' ? reasonRaw.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
      deps.trivia.defer({
        sub,
        discordId: userId,
        ...(isPublic ? { public: true } : {}),
        ...(reason ? { reason } : {}),
        applicationId: i.application_id,
        token: i.token,
        author: out.author,
      })
      // "Pepperoni Bot is thinking..." (only you see it, unless the leaderboard is public); the reply is edited in.
      return { type: ResponseType.DEFERRED_CHANNEL_MESSAGE, ...(isPublic ? {} : { data: { flags: EPHEMERAL } }) }
    }

    case 'hackathon': {
      // No I/O here: the switches (hackathons.teamsEnabled, hackathons.commandEnabled) and the rate limit are checked in the deferred job.
      if (!deps.hackathon) return out.error("/hackathon isn't enabled yet.")
      return handleHackathonCommand(i, userId, deps.hackathon, out.author)
    }

    default:
      return out.error('Unknown command.')
  }
}

/** /add-money and /remove-money. Admin gate first, so non-admins learn nothing else. */
async function adminMoney(i: Interaction, adminId: string, deps: HandlerDeps, cur: string, out: Out, add: boolean): Promise<InteractionResponse> {
  if (!(await deps.isAdmin(i.member?.roles ?? []))) return out.error('Only admins can use this command.')

  const target = opt(i, 'member')
  const amount = opt(i, 'amount')
  const reason = normalizeReason(opt(i, 'reason'))
  if (typeof target !== 'string' || !SNOWFLAKE.test(target)) return out.error('Pick a member.')
  if (i.data?.resolved?.users?.[target]?.bot) return out.error("Bots don't have wallets.")
  if (add && !i.data?.resolved?.members?.[target]) return out.error("They're not in the server.")
  const invalid = adminGrantError(amount, reason, deps.adminGrantMax)
  if (invalid) return out.error(invalid)
  const value = amount as number

  const r = add ? await deps.addMoney(adminId, target, value, reason) : await deps.removeMoney(adminId, target, value, reason)
  const pep = `${cur} **${n(value)}**`
  if (!r.ok) {
    return out.error('Not enough $PEP.', `<@${target}> only has ${cur} **${n(r.balance)}**. Nothing was removed.`)
  }
  const line = add
    ? `<@${adminId}> gave <@${target}> ${pep}: ${escapeMd(reason)}`
    : `<@${adminId}> took ${pep} from <@${target}>: ${escapeMd(reason)}`
  deps.logAdmin?.(`${add ? '➕' : '➖'} ${line} (balance now ${cur} ${n(r.balance)})`)
  return out.ok(add ? '$PEP added!' : '$PEP removed!', `🍕 ${line}\n\nBalance: ${cur} ${n(r.balance)}`, { ping: target })
}

async function component(i: Interaction, userId: string, deps: HandlerDeps, cur: string, out: Out): Promise<InteractionResponse> {
  if ((i.data?.custom_id ?? '').startsWith('mr:')) {
    if (!deps.missionReview) return out.error('Unknown button.')
    return handleReviewButton(i, userId, deps.missionReview, (h, b) => out.error(h, b))
  }
  if (isHackathonInteraction(i)) {
    if (!deps.hackathon) return out.error('Unknown button.')
    return handleHackathonButton(i, userId, deps.hackathon, out.author)
  }
  if (isSongVoteInteraction(i)) {
    if (!deps.songVote) return out.error('Unknown button.')
    return handleSongVoteButton(i, userId, deps.songVote)
  }
  if (isCallReviewInteraction(i)) {
    if (!deps.callReview) return out.error('Unknown button.')
    return handleCallReviewButton(i, userId, deps.callReview, (h, b) => out.error(h, b))
  }
  if (isTaskProposalInteraction(i)) {
    if (!deps.taskProposals) return out.error('Unknown button.')
    return handleTaskProposalButton(i, userId, deps.taskProposals, (h, b) => out.error(h, b))
  }
  const m =/^bj:(hit|stand):([a-z0-9]{10,40})$/.exec(i.data?.custom_id ?? '')
  if (!m) return out.error('Unknown button.')
  if (!(await deps.gamesEnabled())) return out.error("Games aren't enabled right now.")
  const r = await deps.blackjackAction(userId, m[2], m[1] as 'hit' | 'stand')
  if (!r.ok) return out.error(r.reason === 'not_yours' ? "That's not your hand." : 'That hand is gone.', r.reason === 'not_yours' ? 'Start your own with /blackjack.' : undefined)
  return out.update(blackjackEmbed(r.game, cur, out, r.balance, userId), blackjackButtons(r.game))
}

async function autocomplete(i: Interaction, deps: HandlerDeps): Promise<InteractionResponse> {
  const focused = i.data?.options?.find((o) => o.focused)
  let choices: Array<{ name: string; value: string | number }> = []
  if (i.data?.name === 'buy' && focused?.name === 'item') {
    const q = String(focused.value ?? '').toLowerCase()
    const items = await deps.shopItems()
    choices = items
      .filter((it) => it.name.toLowerCase().includes(q))
      .slice(0, 25)
      .map((it) => ({ name: `${it.name} (${n(it.price)})`.slice(0, 100), value: String(it.id) }))
  } else if (i.data?.name === 'metalhead' && deps.metalhead && (await deps.metalhead.enabled())) {
    // The focused option sits inside the subcommand; only the `call` option has choices.
    const sub = i.data.options?.[0] as { options?: Option[] } | undefined
    if (sub?.options?.some((o) => o.focused && o.name === 'call')) choices = (await deps.metalhead.callChoices()).slice(0, 25)
  } else if (i.data?.name === 'bounty' && deps.bounty && (await deps.bounty.enabled())) {
    // The focused option sits inside the subcommand: list.crew, claim.bounty or giveup.bounty.
    const sub = i.data.options?.[0] as { name?: string; options?: Option[] } | undefined
    const f = sub?.options?.find((o) => o.focused)
    const userId = i.member?.user?.id ?? i.user?.id
    const kind = f?.name === 'crew' && sub?.name === 'list' ? 'crew' : f?.name === 'bounty' && (sub?.name === 'claim' || sub?.name === 'giveup') ? sub.name : null
    if (kind && userId) choices = (await deps.bounty.choices(kind, userId, String(f?.value ?? ''))).slice(0, 25)
  } else if (i.data?.name === 'task' && deps.task && (await deps.task.enabled())) {
    // The focused option sits inside the subcommand: list.crew, add.crew, claim.task or drop.task.
    const sub = i.data.options?.[0] as { name?: string; options?: Option[] } | undefined
    const f = sub?.options?.find((o) => o.focused)
    const userId = i.member?.user?.id ?? i.user?.id
    const kind =
      f?.name === 'crew' && sub?.name === 'list' ? 'crew' : f?.name === 'crew' && sub?.name === 'add' ? 'addCrew' : f?.name === 'task' && (sub?.name === 'claim' || sub?.name === 'drop') ? sub.name : null
    if (kind && userId) choices = (await deps.task.choices(kind, userId, String(f?.value ?? ''), i.member?.roles ?? [])).slice(0, 25)
  } else if (i.data?.name === 'hackathon' && deps.hackathon) {
    return hackathonAutocomplete(i, deps.hackathon)
  } else if (i.data?.name === 'progress' && focused?.name === 'crew' && deps.progress && (await deps.progress.enabled())) {
    choices = (await deps.progress.crewChoices(String(focused.value ?? ''))).slice(0, 25)
  }
  return { type: ResponseType.AUTOCOMPLETE_RESULT, data: { choices } }
}

// ------------------------------------------------------------- blackjack ---

const SUIT: Record<string, string> = { S: '♠', H: '♥', D: '♦', C: '♣' }
export const cardLabel = (c: string) => (c === '??' ? '🂠' : `${c[0] === 'T' ? '10' : c[0]}${SUIT[c[1]] ?? ''}`)

const OUTCOME: Record<string, { tone: Tone; text: string }> = {
  blackjack: { tone: 'success', text: 'Blackjack! You win' },
  win: { tone: 'success', text: 'You win' },
  dealer_bust: { tone: 'success', text: 'Dealer busts. You win' },
  push: { tone: 'success', text: 'Push. Your stake comes back:' },
  lose: { tone: 'error', text: 'Dealer wins.' },
  bust: { tone: 'error', text: 'Bust! Dealer wins.' },
  dealer_blackjack: { tone: 'error', text: 'Dealer has blackjack.' },
}

/** The hand as an embed: amber while it waits for Hit/Stand, then green (win/push) or red (loss). */
function blackjackEmbed(g: BlackjackView, cur: string, out: Out, balance?: number, userId?: string): Embed {
  const { headline, tone, lines } = renderBlackjack(g, cur, balance, userId)
  return out.embed(tone, headline, lines.join('\n'))
}

export function renderBlackjack(
  g: BlackjackView,
  cur: string,
  balance?: number,
  userId?: string,
): { tone: Tone; headline: string; lines: string[] } {
  const who = userId ? `<@${userId}>'s ` : ''
  const lines = [
    `🃏 ${who}**Blackjack**, bet ${cur} **${n(g.bet)}**`,
    `You: ${g.player.map(cardLabel).join(' ')} (**${g.playerTotal}**)`,
    `Dealer: ${g.dealer.map(cardLabel).join(' ')}${g.dealerTotal != null ? ` (**${g.dealerTotal}**)` : ''}`,
  ]
  if (g.status === 'SETTLED') {
    const o = OUTCOME[g.outcome ?? ''] ?? { tone: 'success' as const, text: 'Settled.' }
    const headline = `${g.autoStood ? 'Timed out, auto-stood. ' : ''}${o.text}${g.payout ? ` ${cur} **${n(g.payout)}**` : ''}`
    if (balance !== undefined) lines.push('', `Balance: ${cur} ${n(balance)}`)
    return { tone: o.tone, headline, lines }
  }
  lines.push('', `Auto-stands <t:${Math.ceil(new Date(g.expiresAt).getTime() / 1000)}:R>.`)
  return { tone: 'cooldown', headline: 'Hit or stand?', lines }
}

export function blackjackButtons(g: BlackjackView): unknown[] {
  if (g.status !== 'ACTIVE') return []
  return [
    {
      type: 1,
      components: [
        { type: 2, style: 1, label: 'Hit', custom_id: `bj:hit:${g.id}` },
        { type: 2, style: 2, label: 'Stand', custom_id: `bj:stand:${g.id}` },
      ],
    },
  ]
}

function escapeMd(s: string): string {
  return s.replace(/([*_`~|>\\[\]])/g, '\\$1').replace(/@/g, '@\u200b')
}
