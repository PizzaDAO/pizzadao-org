/**
 * "We're live" announcements for the Community Call (the manual run-of-show, automated).
 *
 *   /live (hosts, admins, live host roles)  or  the recorder starting on the Community Call (auto)
 *     -> one Discord message in calls.liveAnnounceChannelId (template calls.liveAnnounceDiscordTemplate)
 *     -> Telegram posts through the city mirror outbox (kind 'live')
 *     -> the X post text, returned to the host to copy (nothing is posted to X)
 *   N minutes later (calls.liveReminderMinutes) -> a second Telegram nudge (kind 'liverem').
 *
 * Idempotent per call occurrence: a CallLiveAnnounce row is the claim (primary key = the occurrence
 * key), the Telegram rows are unique per (kind, occurrence, city), and the reminder is claimed with a
 * conditional update. A second /live only adds a stream link (editing the Discord message). The automatic
 * path also edits it when the host's own link (the session override, or a host's chat broadcast) differs
 * from the one announced, so a wrong link set early is corrected once the host fixes it.
 *
 * Switches (all off by default, each with an env kill switch): calls.liveAnnounceCommandEnabled,
 * calls.liveAnnounceAutoEnabled, calls.liveReminderEnabled. Only a production deploy ever posts.
 * Templates, channel and Telegram groups are settings; nothing deployment-specific lives here.
 */
import { prisma } from '@/app/lib/db'
import { loadSettings, type Settings } from '@/app/lib/settings'
import { resolveToggle } from '@/app/lib/settings/toggles'
import { editDiscordMessage, postDiscordMessage } from '@/app/lib/discord-rest'
import { enqueueMirror, targetCityKeys, type EnqueueInput, type EnqueueResult } from '@/app/lib/telegram/city-posts'
import { cityGroups, telegramSendAllowed } from '@/app/lib/telegram/rsv-client'
import { fetchCityTimezones, mergeTimezones, pickAwakeCities } from './awake-cities'
import { normalizeStreamLink } from './live-state'
import { parseRoleLines } from './live-access'
import { parseCrewAliases } from '@/app/lib/settings/registry'
import { attendanceCrewId } from './crew-alias'

type Env = Record<string, string | undefined>

/** The crew id the recorder maps the Community Call to (same slug the recap uses). */
export const LIVE_ANNOUNCE_CREW_ID = 'community_call'

/**
 * Whether a recorder / mapped crew id is the Community Call. The recorder files it under its own id,
 * mapped through calls.attendanceCrewAliases (default `community = community_call`).
 */
export function isLiveAnnounceCrew(crewId: string | null | undefined, settings: Pick<Settings, 'get'>): boolean {
  const id = (crewId ?? '').trim().toLowerCase()
  if (!id) return false
  if (id === LIVE_ANNOUNCE_CREW_ID) return true
  try {
    return attendanceCrewId(id, parseCrewAliases(settings.get('calls.attendanceCrewAliases'))).toLowerCase() === LIVE_ANNOUNCE_CREW_ID
  } catch {
    return false
  }
}
/** The automatic post only fires for a session that started this recently (not mid-call after a toggle flip). */
export const AUTO_MAX_SESSION_AGE_MS = 20 * 60_000
/** A reminder not queued within this long after it was due is dropped (the call is over). */
export const REMINDER_GRACE_MS = 30 * 60_000

/** Only a production deploy posts (previews share the database and the bot token). */
export const liveAnnounceMayPost = (env: Env = process.env): boolean => env.VERCEL_ENV === 'production'

// ---------------------------------------------------------------------------------------------
// Templates

export interface LiveVars {
  eventLink: string
  voiceChannel: string
  streamLink: string
  date: string
}

/**
 * Fill {placeholders}. `[[ ... ]]` marks an optional part: it is dropped when any placeholder inside
 * it is empty. An empty placeholder elsewhere renders as nothing; an unknown one too.
 */
export function renderTemplate(template: string, vars: Partial<LiveVars> | Record<string, string>): string {
  const get = (name: string) => (vars as Record<string, string | undefined>)[name] ?? ''
  const fill = (t: string) => t.replace(/\{(\w+)\}/g, (_m, name: string) => get(name))
  const withOptional = template.replace(/\[\[([\s\S]*?)\]\]/g, (_m, inner: string) => {
    const names = [...inner.matchAll(/\{(\w+)\}/g)].map((m) => m[1])
    return names.some((n) => !get(n).trim()) ? '' : inner
  })
  return fill(withOptional).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

export interface LiveContext {
  eventId: string | null
  voiceChannelId: string | null
  sessionId: string | null
  startedAt: Date
  /** The instant that picks the occurrence's local day: the Discord event's scheduled start when known. */
  dayAt?: Date
}

/** A local calendar day (YYYY-MM-DD) in the time zone the calls run in (env ANNOUNCE_TIMEZONE, default US Eastern). */
export function localDay(d: Date, env: Env = process.env): string {
  const timeZone = env.ANNOUNCE_TIMEZONE?.trim() || 'America/New_York'
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
  } catch {
    return d.toISOString().slice(0, 10)
  }
}

function dateText(d: Date, env: Env): string {
  const timeZone = env.ANNOUNCE_TIMEZONE?.trim() || 'America/New_York'
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long', month: 'long', day: 'numeric' }).format(d)
  } catch {
    return d.toISOString().slice(0, 10)
  }
}

/**
 * One key per call occurrence. The Discord event id plus the local day when known (a recurring event
 * keeps its id), so /live and the recorder agree whichever comes first; else the recorder session.
 */
export function occurrenceKey(ctx: Pick<LiveContext, 'eventId' | 'sessionId' | 'startedAt' | 'dayAt'>, env: Env = process.env): string | null {
  if (ctx.eventId) return `${ctx.eventId}:${localDay(ctx.dayAt ?? ctx.startedAt, env)}`
  return ctx.sessionId ? `session:${ctx.sessionId}` : null
}

/** Template values. `discord` uses a channel mention for the voice channel; plain text uses its link. */
export function buildVars(
  row: { eventId: string | null; voiceChannelId: string | null; startedAt: Date; streamLink: string | null },
  flavor: 'discord' | 'plain',
  env: Env = process.env,
): LiveVars {
  const guild = env.DISCORD_GUILD_ID?.trim() ?? ''
  const channelLink = guild && row.voiceChannelId ? `https://discord.com/channels/${guild}/${row.voiceChannelId}` : ''
  const eventLink = guild && row.eventId ? `https://discord.com/events/${guild}/${row.eventId}` : channelLink
  return {
    eventLink,
    voiceChannel: row.voiceChannelId ? (flavor === 'discord' ? `<#${row.voiceChannelId}>` : channelLink) : '',
    streamLink: row.streamLink ?? '',
    date: dateText(row.startedAt, env),
  }
}

// ---------------------------------------------------------------------------------------------
// Roles

/** Who may run /live: an admin (the /add-money role set), Dread Pizza Roberts, or a calls.liveHostRoleIds role. Pure. */
export function canRunLive(
  roles: readonly string[],
  o: { isAdmin: boolean; isRoberts: boolean; hostRoleSetting: string },
): boolean {
  if (o.isAdmin || o.isRoberts) return true
  const host = parseRoleLines(o.hostRoleSetting)
  return roles.some((r) => host.includes(r))
}

// ---------------------------------------------------------------------------------------------
// Store

export interface AnnounceRow {
  occurrenceKey: string
  eventId: string | null
  sessionId: string | null
  voiceChannelId: string | null
  postedChannelId: string | null
  discordMessageId: string | null
  streamLink: string | null
  /** The random Telegram group picked for this call (null = none). */
  randomCityKey: string | null
  /** The daytime city groups picked for this call (calls.liveAwakeCitiesEnabled); the first is also randomCityKey. */
  extraCityKeys?: string[]
  /** When the hosts-chat reminder was queued (calls.liveHostsChatWaitEnabled); null = not yet. */
  hostsChatQueuedAt?: Date | null
  /**
   * Where the announced link came from (LinkOrigin): 'command' (/live), 'override', 'host-chat', 'chat',
   * or 'auto' (claimed by the recorder with no link yet, or a row from before origins were kept).
   */
  source: string
  startedAt: Date
  reminderDueAt: Date
  reminderQueuedAt: Date | null
}

export interface LiveStore {
  get(key: string): Promise<AnnounceRow | null>
  /** Create the claim row; false when it already exists. */
  claim(row: AnnounceRow): Promise<boolean>
  update(key: string, data: Partial<Pick<AnnounceRow, 'discordMessageId' | 'postedChannelId' | 'streamLink' | 'source' | 'sessionId'>>): Promise<void>
  release(key: string): Promise<void>
  /** Mark the reminder queued; true only for the one caller that did it. */
  claimReminder(key: string, now: Date): Promise<boolean>
  /** Mark the hosts-chat reminder queued; true only for the one caller that did it. */
  claimHostsChat(key: string, now: Date): Promise<boolean>
  /** Give the hosts-chat claim back (the reminder could not be queued), so a later tick retries. */
  releaseHostsChat(key: string): Promise<void>
  dueReminders(now: Date, onlyKey?: string): Promise<AnnounceRow[]>
  setSessionStream(sessionId: string, link: string): Promise<void>
  /** When a recorder session started (null when unknown). */
  sessionStartedAt(sessionId: string): Promise<Date | null>
  /** The random groups picked for the most recent calls, newest first (at most `limit`). */
  recentRandomCities(limit: number): Promise<string[]>
}

export const prismaLiveStore: LiveStore = {
  get: (key) => prisma.callLiveAnnounce.findUnique({ where: { occurrenceKey: key } }),
  async claim(row) {
    try {
      await prisma.callLiveAnnounce.create({ data: row })
      return true
    } catch (err) {
      if ((err as { code?: string } | null)?.code === 'P2002') return false
      throw err
    }
  },
  async update(key, data) {
    await prisma.callLiveAnnounce.update({ where: { occurrenceKey: key }, data })
  },
  async release(key) {
    await prisma.callLiveAnnounce.deleteMany({ where: { occurrenceKey: key, discordMessageId: null } })
  },
  async claimReminder(key, now) {
    const r = await prisma.callLiveAnnounce.updateMany({ where: { occurrenceKey: key, reminderQueuedAt: null }, data: { reminderQueuedAt: now } })
    return r.count === 1
  },
  async claimHostsChat(key, now) {
    const r = await prisma.callLiveAnnounce.updateMany({ where: { occurrenceKey: key, hostsChatQueuedAt: null }, data: { hostsChatQueuedAt: now } })
    return r.count === 1
  },
  async releaseHostsChat(key) {
    await prisma.callLiveAnnounce.updateMany({ where: { occurrenceKey: key }, data: { hostsChatQueuedAt: null } })
  },
  dueReminders: (now, onlyKey) =>
    prisma.callLiveAnnounce.findMany({
      where: {
        reminderQueuedAt: null,
        reminderDueAt: { lte: now, gt: new Date(now.getTime() - REMINDER_GRACE_MS) },
        ...(onlyKey ? { occurrenceKey: onlyKey } : {}),
      },
      take: 10,
    }),
  async setSessionStream(sessionId, link) {
    await prisma.callLiveSession.updateMany({ where: { sessionId, endedAt: null }, data: { streamLinkOverride: link } })
  },
  async sessionStartedAt(sessionId) {
    const s = await prisma.callLiveSession.findUnique({ where: { sessionId }, select: { startedAt: true } })
    return s?.startedAt ?? null
  },
  async recentRandomCities(limit) {
    if (limit <= 0) return []
    const rows = await prisma.callLiveAnnounce.findMany({ orderBy: { startedAt: 'desc' }, take: limit, select: { randomCityKey: true, extraCityKeys: true } })
    return rows.flatMap((r) => [...(r.extraCityKeys.length ? r.extraCityKeys : r.randomCityKey ? [r.randomCityKey] : [])])
  },
}

/**
 * One city key from `pool` for this call: never one of the fixed groups, and avoiding the keys of the
 * most recent calls (`recent`, newest first) as far as the pool allows. Null when nothing is left.
 */
export function pickRandomCity(pool: readonly string[], recent: readonly string[], fixed: readonly string[], random: () => number = Math.random): string | null {
  const norm = (k: string) => k.trim().toLowerCase()
  const skip = new Set(fixed.map(norm))
  const candidates = [...new Set(pool.map(norm))].filter((k) => k && !skip.has(k))
  if (candidates.length === 0) return null
  const recentN = recent.map(norm)
  // Drop the oldest recent picks first until something is left to choose from.
  for (let n = recentN.length; n >= 0; n--) {
    const avoid = new Set(recentN.slice(0, n))
    const ok = candidates.filter((k) => !avoid.has(k))
    if (ok.length) return ok[Math.min(ok.length - 1, Math.floor(random() * ok.length))]
  }
  return null
}

async function defaultDirectory(env: Env): Promise<string[]> {
  const r = await cityGroups({ env }).catch(() => null)
  return r && r.ok ? r.groups.filter((g) => g.hasChat).map((g) => g.cityKey) : []
}

export interface LiveDeps {
  store?: LiveStore
  settings?: Settings
  env?: Env
  now?: () => Date
  postDiscord?: typeof postDiscordMessage
  editDiscord?: typeof editDiscordMessage
  enqueue?: (input: EnqueueInput, env?: Env) => Promise<EnqueueResult>
  /** Send what was just queued right away (the route passes processOutbox). */
  kick?: () => Promise<void>
  /** How long to wait (ms) for a concurrent winner to record its Discord message id. */
  sleep?: (ms: number) => Promise<void>
  /** Random source for the random city pick (tests). */
  random?: () => number
  /** The Discord event of the call channel, for a session whose recorder did not report an event id. */
  resolveEvent?: (channelId: string) => Promise<{ id: string; startsAt: Date } | null>
  /** City key to IANA time zone (tests); the default reads the public Global Pizza Party event list. */
  timezones?: () => Promise<Map<string, string>>
  /** Every directory city that has a chat (tests); the default reads the city directory. */
  directory?: () => Promise<string[]>
}

/** A live post stays queued this long after the call started (then it is dropped, not sent late). */
export const LIVE_POST_TTL_MS = 2 * 3_600_000
const WAIT_FOR_WINNER_MS = 5_000

// ---------------------------------------------------------------------------------------------
// Announce

/** The hosts chat's city key when the "wait for the tweet" switch is on and a key is set, else null. */
function hostsChatKey(settings: Settings, env: Env): string | null {
  if (!resolveToggle('calls.liveHostsChatWaitEnabled', settings, env)) return null
  return ((settings.get('calls.liveHostsChatCity') as string | undefined) ?? '').trim().toLowerCase() || null
}

/** The stream link to give the hosts chat: a tweet (`/status/<id>`) or an X broadcast (`/i/broadcasts/<id>`). Repost stays /status/ only. */
export function tweetLinkOf(link: string | null | undefined): string | null {
  return normalizeStreamLink(link)
}

export type LiveStatus = 'posted' | 'already' | 'edited' | 'off' | 'preview' | 'no-occurrence' | 'error'

export interface LiveResult {
  status: LiveStatus
  /** The X post text to copy (also on 'already' / 'edited' / 'preview'). */
  xText?: string
  discord?: 'posted' | 'edited' | 'no-channel' | 'no-token' | 'skipped' | 'error'
  telegram?: 'queued' | 'off' | 'none' | 'skipped'
  telegramQueued?: number
  streamLink?: string | null
  error?: string
  /** An honest caveat for the reply. */
  note?: string
}

const discordTarget = (channelId: string, env: Env) => {
  const botToken = env.DISCORD_BOT_TOKEN?.trim()
  return botToken ? { channelId, botToken } : null
}

function discordContent(settings: Settings, row: AnnounceRow, env: Env): string {
  const body = renderTemplate(settings.get('calls.liveAnnounceDiscordTemplate'), buildVars(row, 'discord', env))
  return settings.get('calls.liveAnnounceEveryone') ? `@everyone ${body}` : body
}

/**
 * Where an automatic stream link came from: 'override' = a host set it (the live page or /live),
 * 'host-chat' = a broadcast link a host posted in the call chat (checked), 'chat' = the first link
 * anyone posted in the call chat.
 */
export type LiveLinkSource = 'override' | 'host-chat' | 'chat'

/**
 * Post the announcement once for this occurrence, or (when it was already posted) add the stream link.
 * `mode` picks the switch: 'command' = /live, 'auto' = the recorder start.
 * On 'auto', `linkFrom` says whether the link may replace a different one already announced (see
 * autoMayReplace); `editOnly` never posts, it only corrects the link of an announcement already made.
 */
export async function runLiveAnnounce(
  input: { mode: 'command' | 'auto'; ctx: LiveContext; streamLink?: string | null; linkFrom?: LiveLinkSource; editOnly?: boolean },
  deps: LiveDeps = {},
): Promise<LiveResult> {
  const env = deps.env ?? process.env
  const now = (deps.now ?? (() => new Date()))()
  const store = deps.store ?? prismaLiveStore
  const settings = deps.settings ?? (await loadSettings())
  const toggle = input.mode === 'auto' ? 'calls.liveAnnounceAutoEnabled' : 'calls.liveAnnounceCommandEnabled'
  if (!resolveToggle(toggle, settings, env)) return { status: 'off' }

  const key = occurrenceKey(input.ctx, env)
  if (!key) return { status: 'no-occurrence' }
  const stream = normalizeStreamLink(input.streamLink)
  const xFor = (r: { streamLink: string | null } & Pick<AnnounceRow, 'eventId' | 'voiceChannelId' | 'startedAt'>) =>
    renderTemplate(settings.get('calls.liveAnnounceXTemplate'), buildVars(r, 'plain', env))
  const may = liveAnnounceMayPost(env)

  const withExisting = async (existing: AnnounceRow): Promise<LiveResult> => {
    const already = (): LiveResult => ({ status: 'already', xText: xFor(existing), streamLink: existing.streamLink, discord: 'skipped', telegram: 'skipped' })
    if (!stream || stream === existing.streamLink) return already()
    // The automatic path fills a missing link, and replaces one only when its origin outranks it (autoMayReplace).
    if (input.mode === 'auto' && existing.streamLink && !(await autoMayReplace(input.linkFrom, existing, input.ctx, store))) return already()
    const origin: LinkOrigin = input.mode === 'command' ? 'command' : (input.linkFrom ?? 'chat')
    const updated = { ...existing, streamLink: stream, source: origin }
    let discord: LiveResult['discord'] = 'skipped'
    if (may) {
      // The origin (and, on the automatic path, the session it came from) is kept so a lesser link never replaces it.
      await store.update(key, { streamLink: stream, source: origin, ...(input.mode === 'auto' && input.ctx.sessionId ? { sessionId: input.ctx.sessionId } : {}) })
      if (input.mode === 'command' && input.ctx.sessionId) await store.setSessionStream(input.ctx.sessionId, stream).catch(() => undefined)
      const t = existing.postedChannelId && existing.discordMessageId ? discordTarget(existing.postedChannelId, env) : null
      if (t && existing.discordMessageId) {
        try {
          await (deps.editDiscord ?? editDiscordMessage)(
            { channelId: t.channelId, messageId: existing.discordMessageId, botToken: t.botToken },
            { content: discordContent(settings, updated, env), allowed_mentions: { parse: [] } },
          )
          discord = 'edited'
        } catch (err) {
          discord = 'error'
          console.error('[live-announce] edit failed:', err instanceof Error ? err.message : err)
        }
      }
    }
    return { status: may ? 'edited' : 'preview', xText: xFor(updated), streamLink: stream, discord, telegram: 'skipped' }
  }

  const existing = await store.get(key)
  if (existing) return withExisting(existing)
  if (input.editOnly) return { status: 'already', discord: 'skipped', telegram: 'skipped' }

  const row: AnnounceRow = {
    occurrenceKey: key,
    eventId: input.ctx.eventId,
    sessionId: input.ctx.sessionId,
    voiceChannelId: input.ctx.voiceChannelId,
    postedChannelId: null,
    discordMessageId: null,
    streamLink: stream,
    randomCityKey: null,
    source: input.mode === 'command' ? 'command' : stream ? (input.linkFrom ?? 'chat') : 'auto',
    startedAt: input.ctx.startedAt,
    reminderDueAt: new Date(now.getTime() + (settings.get('calls.liveReminderMinutes') as number) * 60_000),
    reminderQueuedAt: null,
  }
  // Previews never post and never write the claim.
  if (!may) return { status: 'preview', xText: xFor(row), streamLink: stream, discord: 'skipped', telegram: 'skipped' }

  // The random group is picked once, here, and stored on the claim row: a retry or a second /live reuses it.
  // Only when a Telegram post can go out, so the rotation never skips past a city that got nothing.
  const pool = (settings.get('calls.liveRandomCityKeys') as string[] | undefined) ?? []
  const telegramOn =
    telegramSendAllowed(env) &&
    resolveToggle('telegram.cityPostsEnabled', settings, env) &&
    !!renderTemplate(settings.get('calls.liveAnnounceTelegramTemplate'), buildVars(row, 'plain', env))
  const awakeOn = telegramOn && resolveToggle('calls.liveAwakeCitiesEnabled', settings, env)
  if (awakeOn) {
    try {
      const fixed = targetCityKeys('live', null, settings)
      const hostsKey = hostsChatKey(settings, env)
      const names = pool.length ? pool : settings.get('calls.liveAwakeUseDirectory') ? await (deps.directory ?? defaultDirectory)(env) : []
      const tz = mergeTimezones(names.length ? await (deps.timezones ?? (() => fetchCityTimezones(env)))() : new Map(), settings.get('calls.liveCityTimezones') as string)
      const noRepeat = (settings.get('calls.liveRandomCityNoRepeat') as number | undefined) ?? 0
      const recent = await store.recentRandomCities(noRepeat)
      row.extraCityKeys = pickAwakeCities({
        pool: names,
        tzByKey: tz,
        now,
        fromHour: settings.get('calls.liveAwakeFromHour') as number,
        toHour: settings.get('calls.liveAwakeToHour') as number,
        count: settings.get('calls.liveAwakeCityCount') as number,
        recent,
        fixed: hostsKey ? [...fixed, hostsKey] : fixed,
        pickOne: pickRandomCity,
        random: deps.random,
      })
      row.randomCityKey = row.extraCityKeys[0] ?? null
    } catch (err) {
      console.error('[live-announce] daytime city pick failed:', err instanceof Error ? err.message : err)
    }
  } else if (pool.length && telegramOn) {
    try {
      const noRepeat = (settings.get('calls.liveRandomCityNoRepeat') as number | undefined) ?? 0
      const recent = await store.recentRandomCities(noRepeat)
      row.randomCityKey = pickRandomCity(pool, recent, [...targetCityKeys('live', null, settings), ...(hostsChatKey(settings, env) ? [hostsChatKey(settings, env)!] : [])], deps.random)
    } catch (err) {
      console.error('[live-announce] random city pick failed:', err instanceof Error ? err.message : err)
    }
  }

  if (!(await store.claim(row))) {
    // Lost the race: the winner is posting. Wait briefly for its message id, then treat it as the existing row
    // (so a stream link given here is still added by editing its message).
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
    let again = await store.get(key)
    for (let waited = 0; again && !again.discordMessageId && waited < WAIT_FOR_WINNER_MS; waited += 500) {
      await sleep(500)
      again = await store.get(key)
    }
    return withExisting(again ?? row)
  }
  if (stream && input.mode === 'command' && input.ctx.sessionId) await store.setSessionStream(input.ctx.sessionId, stream).catch(() => undefined)

  const result: LiveResult = { status: 'posted', xText: xFor(row), streamLink: stream }
  const channelId = (settings.get('calls.liveAnnounceChannelId') as string).trim()
  if (!channelId) {
    result.discord = 'no-channel'
  } else {
    const t = discordTarget(channelId, env)
    if (!t) {
      result.discord = 'no-token'
    } else {
      let sent: { id: string | null }
      try {
        sent = await (deps.postDiscord ?? postDiscordMessage)(
          { kind: 'bot', channelId: t.channelId, botToken: t.botToken },
          {
            content: discordContent(settings, row, env),
            allowed_mentions: settings.get('calls.liveAnnounceEveryone') ? { parse: ['everyone'] } : { parse: [] },
          },
        )
      } catch (err) {
        // Nothing was posted: free the claim so a retry can post (the Telegram queue is idempotent anyway).
        await store.release(key).catch(() => undefined)
        return { status: 'error', discord: 'error', error: err instanceof Error ? err.message : String(err), xText: result.xText }
      }
      result.discord = 'posted'
      // The message is out: whatever happens to the bookkeeping, the claim stays so it is never posted twice.
      try {
        await store.update(key, { postedChannelId: channelId, discordMessageId: sent.id })
      } catch (err) {
        console.error('[live-announce] posted but could not record the message id:', err instanceof Error ? err.message : err)
        result.note = 'Posted, but the message could not be recorded, so a later stream link cannot be added by editing it.'
      }
    }
  }

  const tgText = renderTemplate(settings.get('calls.liveAnnounceTelegramTemplate'), buildVars(row, 'plain', env))
  if (tgText) {
    const q = await (deps.enqueue ?? enqueueMirror)(
      {
        kind: 'live',
        sourceId: key,
        text: tgText,
        ...(row.extraCityKeys?.length ? { extraCityKeys: row.extraCityKeys } : row.randomCityKey ? { extraCityKeys: [row.randomCityKey] } : {}),
        // The hosts chat gets its own reminder once the call tweet is known (runHostsChatReminder).
        ...(hostsChatKey(settings, env) ? { excludeCityKeys: [hostsChatKey(settings, env)!] } : {}),
        expiresAt: new Date(input.ctx.startedAt.getTime() + LIVE_POST_TTL_MS),
      },
      env,
    )
    result.telegramQueued = q.queued
    result.telegram = q.queued > 0 ? 'queued' : q.reason === 'no-cities' ? 'none' : 'off'
    if (q.queued > 0) await deps.kick?.().catch(() => undefined)
  } else {
    result.telegram = 'none'
  }

  // Automatic announcement only: ask the hosts (once, with the claim) to run /live with the X stream link.
  const askChannel = ((settings.get('calls.liveStreamAskChannelId') as string | undefined) ?? '').trim()
  if (input.mode === 'auto' && askChannel && !row.streamLink) {
    const t = discordTarget(askChannel, env)
    const text = ((settings.get('calls.liveStreamAskTemplate') as string | undefined) ?? '').trim()
    if (t && text) {
      try {
        await (deps.postDiscord ?? postDiscordMessage)({ kind: 'bot', channelId: t.channelId, botToken: t.botToken }, { content: text, allowed_mentions: { parse: [] } })
      } catch (err) {
        console.error('[live-announce] stream link ask failed:', err instanceof Error ? err.message : err)
      }
    }
  }
  return result
}

/** Where an announced link came from; a higher rank is never replaced by a lower one on the automatic path. */
export type LinkOrigin = 'command' | LiveLinkSource | 'auto'
const ORIGIN_RANK: Record<string, number> = { command: 3, override: 2, 'host-chat': 1, chat: 0, auto: 0 }
const originRank = (source: string | null | undefined) => ORIGIN_RANK[source ?? ''] ?? 0

/**
 * Whether an automatic link may replace a different link already announced:
 *   - a /live link ('command') never: only another /live changes it;
 *   - a session override replaces anything below it; another override only from the same session, or
 *     from a session that started later (a recorder restart), so two overlapping recorders cannot flip it;
 *   - a host's chat broadcast replaces only a plain chat link (never an override or /live link);
 *   - a plain chat link never replaces anything.
 */
export async function autoMayReplace(
  linkFrom: LiveLinkSource | undefined,
  existing: Pick<AnnounceRow, 'source' | 'sessionId'>,
  ctx: Pick<LiveContext, 'sessionId' | 'startedAt'>,
  store: Pick<LiveStore, 'sessionStartedAt'>,
): Promise<boolean> {
  const have = originRank(existing.source)
  if (existing.source === 'command') return false
  if (linkFrom === 'override') {
    if (have < ORIGIN_RANK.override) return true
    if (!existing.sessionId || existing.sessionId === ctx.sessionId) return true
    if (!ctx.sessionId) return false
    const prev = await store.sessionStartedAt(existing.sessionId).catch(() => undefined)
    if (prev === undefined) return false // cannot tell: keep what is there
    return !prev || ctx.startedAt.getTime() > prev.getTime()
  }
  if (linkFrom === 'host-chat') return have < ORIGIN_RANK['host-chat']
  return false
}

// ---------------------------------------------------------------------------------------------
// Reminder

/** Queue the due Telegram reminders (once each). Returns how many occurrences were handled. */
export async function runLiveReminders(deps: LiveDeps = {}, onlyKey?: string): Promise<number> {
  const env = deps.env ?? process.env
  const now = (deps.now ?? (() => new Date()))()
  if (!liveAnnounceMayPost(env)) return 0
  const settings = deps.settings ?? (await loadSettings())
  if (!resolveToggle('calls.liveReminderEnabled', settings, env)) return 0
  const store = deps.store ?? prismaLiveStore
  const due = await store.dueReminders(now, onlyKey)
  let handled = 0
  for (const row of due) {
    if (!(await store.claimReminder(row.occurrenceKey, now))) continue
    handled += 1
    const text = renderTemplate(settings.get('calls.liveReminderTemplate'), buildVars(row, 'plain', env))
    if (text) {
      const q = await (deps.enqueue ?? enqueueMirror)(
        { kind: 'liverem', sourceId: row.occurrenceKey, text, ...(hostsChatKey(settings, env) ? { excludeCityKeys: [hostsChatKey(settings, env)!] } : {}), sendAfter: row.reminderDueAt, expiresAt: new Date(row.startedAt.getTime() + LIVE_POST_TTL_MS) },
        env,
      )
      if (q.queued > 0) await deps.kick?.().catch(() => undefined)
    }
  }
  return handled
}

// ---------------------------------------------------------------------------------------------
// Hosts chat: the reminder that waits for the call tweet

/**
 * Queue the hosts-chat reminder once: as soon as a tweet link is known (the stream link, when it is a
 * /status/ link), or when the longest wait has passed (with no link, if calls.liveHostsChatWithoutTweet).
 * Claimed with a conditional update, so concurrent ticks queue it once. Never throws.
 */
export async function runHostsChatReminder(key: string, session: { streamLink: string | null }, deps: LiveDeps = {}): Promise<'queued' | 'waiting' | 'off' | 'done'> {
  try {
    const env = deps.env ?? process.env
    if (!liveAnnounceMayPost(env)) return 'off'
    const settings = deps.settings ?? (await loadSettings())
    const hostsKey = hostsChatKey(settings, env)
    if (!hostsKey) return 'off'
    const store = deps.store ?? prismaLiveStore
    const now = (deps.now ?? (() => new Date()))()
    const row = await store.get(key)
    if (!row || row.hostsChatQueuedAt) return 'done'
    const age = now.getTime() - row.startedAt.getTime()
    if (age > LIVE_POST_TTL_MS) return 'done'
    const tweetLink = tweetLinkOf(row.streamLink) ?? tweetLinkOf(session.streamLink)
    const waited = age >= (settings.get('calls.liveHostsChatWaitMinutes') as number) * 60_000
    if (!tweetLink && !(waited && settings.get('calls.liveHostsChatWithoutTweet'))) return 'waiting'
    const text = renderTemplate(settings.get('calls.liveHostsChatTemplate') as string, { ...buildVars(row, 'plain', env), tweetLink: tweetLink ?? '' })
    if (!text) return 'done'
    if (!(await store.claimHostsChat(key, now))) return 'done'
    let q: EnqueueResult
    try {
      q = await (deps.enqueue ?? enqueueMirror)(
        { kind: 'livehost', sourceId: key, text, extraCityKeys: [hostsKey], expiresAt: new Date(row.startedAt.getTime() + LIVE_POST_TTL_MS) },
        env,
      )
    } catch {
      q = { queued: 0, reason: 'error' }
    }
    if (q.queued === 0) {
      // Nothing was queued: give the claim back so a later tick retries (the outbox row is unique per city, so a retry cannot double post).
      await store.releaseHostsChat(key).catch(() => undefined)
      return 'waiting'
    }
    await deps.kick?.().catch(() => undefined)
    return 'queued'
  } catch (err) {
    console.error('[live-announce] hosts chat reminder failed:', err instanceof Error ? err.message : err)
    return 'off'
  }
}

// ---------------------------------------------------------------------------------------------
// Recorder tick

export interface TickSession {
  sessionId: string
  eventId: string | null
  channelId: string | null
  crewId: string | null
  hidden: boolean
  endedAt: Date | null
  startedAt: Date
  streamLink: string | null
  streamLinkOverride?: string | null
  /** A broadcast link a host posted in the call chat (checked by the app). */
  welcomeStreamLink?: string | null
}

/** The link the automatic path uses and where it came from: the host's override, a host's chat broadcast, else the first chat link. */
export function tickStreamLink(s: Pick<TickSession, 'streamLink' | 'streamLinkOverride' | 'welcomeStreamLink'>): { link: string | null; from: LiveLinkSource } {
  if (s.streamLinkOverride) return { link: s.streamLinkOverride, from: 'override' }
  if (s.welcomeStreamLink) return { link: s.welcomeStreamLink, from: 'host-chat' }
  return { link: s.streamLink, from: 'chat' }
}

/**
 * Called after each recorder heartbeat (the live-session tick): the automatic announcement when the
 * Community Call starts, and the reminder when it is due. Never throws.
 */
export async function liveAnnounceTick(s: TickSession | null, deps: LiveDeps = {}): Promise<void> {
  try {
    if (!s || s.hidden || s.endedAt) return
    const env = deps.env ?? process.env
    if (!liveAnnounceMayPost(env)) return
    const settings = deps.settings ?? (await loadSettings())
    const now = (deps.now ?? (() => new Date()))()
    const isCommunity = isLiveAnnounceCrew(s.crewId, settings)
    if (!isCommunity) return
    // A session without an event id shares the occurrence with /live through the call channel's Discord event.
    let eventId = s.eventId
    let dayAt: Date | undefined
    if (!eventId && s.channelId && deps.resolveEvent) {
      const ev = await deps.resolveEvent(s.channelId).catch(() => null)
      if (ev) {
        eventId = ev.id
        dayAt = ev.startsAt
      }
    }
    const ctx: LiveContext = { eventId, voiceChannelId: s.channelId, sessionId: s.sessionId, startedAt: s.startedAt, ...(dayAt ? { dayAt } : {}) }
    const age = now.getTime() - s.startedAt.getTime()
    const { link, from } = tickStreamLink(s)
    if (resolveToggle('calls.liveAnnounceAutoEnabled', settings, env)) {
      if (age <= AUTO_MAX_SESSION_AGE_MS) {
        await runLiveAnnounce({ mode: 'auto', ctx, streamLink: link, linkFrom: from }, { ...deps, settings, env })
      } else if (age <= LIVE_POST_TTL_MS && link && from !== 'chat') {
        // Later in the call: never a first post, but a host's corrected link still fixes the announcement.
        await runLiveAnnounce({ mode: 'auto', ctx, streamLink: link, linkFrom: from, editOnly: true }, { ...deps, settings, env })
      }
    }
    const key = occurrenceKey(ctx, env)
    if (key) await runLiveReminders({ ...deps, settings, env }, key)
    if (key) await runHostsChatReminder(key, { streamLink: link }, { ...deps, settings, env })
  } catch (err) {
    console.error('[live-announce] tick failed:', err instanceof Error ? err.message : err)
  }
}
