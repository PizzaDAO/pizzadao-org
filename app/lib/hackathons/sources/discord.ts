/**
 * Hackathon links in the Discord channels an admin chose to watch (hackathons.watchChannelIds): public
 * channels only, plus the private ones listed in hackathons.privateWatchChannelIds (of those only the link,
 * title, dates and kind are kept, never any message text). Read-only, newest messages since a cursor. Only a short excerpt of a message that passes
 * the prefilter is ever kept; bots and webhooks are skipped. Needs the bot's Message Content intent (the
 * recorder bot already has it).
 */
import { fetchCapped } from '@/app/lib/mission-verify/net'
import { MIN_REQUEST_MS, requestTimeout } from '../http'
import { passesPrefilter } from '../prefilter'
import { emptyResult, type SourceResult } from '../types'
import { ingestText, loadCursor, saveState, shortExcerpt, timeLeft, type SourceCtx } from './shared'

const API = 'https://discord.com/api/v10'
const VIEW_CHANNEL = BigInt(1) << BigInt(10)
const DISCORD_EPOCH = BigInt(1420070400000)
export const FIRST_RUN_DAYS = 14
export const MAX_PAGES = 3

export interface DiscordMessage {
  id: string
  content?: string
  author?: { id: string; bot?: boolean }
  webhook_id?: string
  embeds?: Array<{ url?: string; title?: string; description?: string }>
  type?: number
}

export function snowflakeFromDate(d: Date): string {
  return ((BigInt(d.getTime()) - DISCORD_EPOCH) << BigInt(22)).toString()
}

const cmp = (a: string, b: string) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0)

/** The text of a message worth reading: its content plus the link and title of its embeds. */
export function messageText(m: DiscordMessage): string {
  const parts = [m.content ?? '']
  for (const e of m.embeds ?? []) parts.push([e.title, e.url, e.description].filter(Boolean).join(' '))
  return parts.join('\n').trim()
}

/** Channel types we read: text and announcement channels. Threads (10, 11, 12) inherit privacy we do not check; forums have no messages of their own. */
const READABLE_TYPES = new Set([0, 5])
const ADMINISTRATOR = BigInt(1) << BigInt(3)

/**
 * Whether a member holding only the @everyone role can see the channel: the guild's @everyone permissions,
 * then the channel's own @everyone overwrite (deny, then allow). Administrator sees everything.
 */
export function everyoneCanView(channel: { guild_id?: string; permission_overwrites?: Array<{ id: string; type: number; allow?: string; deny?: string }> }, everyonePermissions: string): boolean {
  let perms = BigInt(everyonePermissions || '0')
  if (perms & ADMINISTRATOR) return true
  const ow = (channel.permission_overwrites ?? []).find((o) => o.type === 0 && o.id === channel.guild_id)
  if (ow) perms = (perms & ~BigInt(ow.deny || '0')) | BigInt(ow.allow || '0')
  return (perms & VIEW_CHANNEL) !== BigInt(0)
}

async function getJson(ctx: SourceCtx, token: string, path: string): Promise<{ status: number; json: unknown } | null> {
  // Every request gets what is left before the source's deadline, never a fresh 8 s; none starts without room.
  const timeoutMs = requestTimeout(ctx.deadline)
  if (timeoutMs < MIN_REQUEST_MS) return null
  const r = await fetchCapped(ctx.fetchImpl, `${API}${path}`, { headers: { Authorization: `Bot ${token}`, Accept: 'application/json' } }, { timeoutMs, maxBytes: 2 * 1024 * 1024 })
  if (!r) return null
  try {
    return { status: r.status, json: JSON.parse(r.text) }
  } catch {
    return { status: r.status, json: null }
  }
}

export async function runDiscordSource(ctx: SourceCtx, channelIds: readonly string[], token: string | undefined, privateChannelIds: readonly string[] = []): Promise<SourceResult> {
  const result = emptyResult('discord')
  if (!token) {
    result.ok = false
    result.error = 'discord_not_configured'
    return result
  }
  // Private channels are read on their own list; a channel on both lists is treated as private.
  const privateIds = new Set(privateChannelIds)
  const allIds = [...new Set([...channelIds, ...privateChannelIds])]
  if (allIds.length === 0) {
    result.notes = ['no channels are watched']
    return result
  }
  const modelCalls = { n: 0 }
  const errors: string[] = []
  const everyoneByGuild = new Map<string, string | null>()
  const everyonePerms = async (guildId: string): Promise<string | null> => {
    if (!everyoneByGuild.has(guildId)) {
      const r = await getJson(ctx, token, `/guilds/${guildId}/roles`)
      const role = r && r.status === 200 && Array.isArray(r.json) ? (r.json as Array<{ id: string; permissions?: string }>).find((x) => x.id === guildId) : undefined
      everyoneByGuild.set(guildId, role ? String(role.permissions ?? '0') : null)
    }
    return everyoneByGuild.get(guildId) ?? null
  }
  for (const channelId of allIds) {
    const isPrivate = privateIds.has(channelId)
    // One channel needs two small requests before any message is read.
    if (result.queued >= ctx.maxNew) break
    if (timeLeft(ctx) < 10_000) {
      errors.push(`${channelId}: not read, out of time`)
      continue
    }
    const key = `discord:${channelId}`
    let channelError: string | null = null
    let newest: string | null = null
    try {
      const info = await getJson(ctx, token, `/channels/${channelId}`)
      const channel = info?.json as { guild_id?: string; type?: number; permission_overwrites?: never } | null | undefined
      if (!info || info.status !== 200 || !channel) {
        channelError = `channel unreadable (${info?.status ?? 'network'})`
      } else if (channel.type === undefined || !READABLE_TYPES.has(channel.type)) {
        channelError = 'not a text channel (threads and forums are never read)'
      } else {
        // Fail closed: the channel must be provably visible to @everyone, unless an admin listed it as private.
        const perms = isPrivate ? '' : channel.guild_id ? await everyonePerms(channel.guild_id) : null
        if (!isPrivate && (perms === null || !everyoneCanView(channel, perms))) channelError = 'private channel or permissions unreadable: not read'
      }
      if (channelError) {
        errors.push(`${channelId}: ${channelError}`)
        await saveState(ctx, key, { error: channelError })
        continue
      }
      let cursor = (await loadCursor(key)) ?? snowflakeFromDate(new Date(ctx.now.getTime() - FIRST_RUN_DAYS * 86_400_000))
      newest = cursor
      let noContentSeen = 0
      for (let page = 0; page < MAX_PAGES && timeLeft(ctx) > 10_000; page++) {
        const res = await getJson(ctx, token, `/channels/${channelId}/messages?after=${cursor}&limit=100`)
        if (!res || res.status !== 200 || !Array.isArray(res.json)) {
          channelError = `messages unreadable (${res?.status ?? 'network'})`
          break
        }
        const msgs = (res.json as DiscordMessage[]).filter((m) => /^\d+$/.test(m.id)).sort((a, b) => cmp(a.id, b.id))
        if (msgs.length === 0) break
        let stoppedEarly = false
        for (const m of msgs) {
          result.seen++
          newest = cmp(m.id, newest) > 0 ? m.id : newest
          if (m.author?.bot || m.webhook_id || !m.author) continue
          const text = messageText(m)
          if (!text) {
            noContentSeen++
            continue
          }
          const pf = passesPrefilter(text)
          if (!pf.pass) continue
          result.matched++
          const go = await ingestText(
            ctx,
            result,
            { text, links: pf.links, source: 'DISCORD', sourceRef: `discord:${channelId}:${m.id}`, sourceUrl: null, excerpt: isPrivate ? '' : shortExcerpt(text), byDiscordId: m.author.id, private: isPrivate },
            modelCalls,
          )
          if (!go) {
            // Resume from just before this message next time.
            newest = (BigInt(m.id) - BigInt(1)).toString()
            stoppedEarly = true
            break
          }
        }
        cursor = newest
        // Save after every batch: a run cut off later keeps what it finished.
        await saveState(ctx, key, { cursor: newest })
        if (stoppedEarly || msgs.length < 100) break
      }
      if (noContentSeen > 0 && noContentSeen === result.seen) result.notes = [...(result.notes ?? []), `${channelId}: messages came back without text (is the Message Content intent on?)`]
    } catch (e) {
      channelError = e instanceof Error ? e.message.slice(0, 100) : 'failed'
    }
    if (channelError) errors.push(`${channelId}: ${channelError}`)
    // The final save keeps the error (it is what the Sources tab shows).
    await saveState(ctx, key, { ...(newest ? { cursor: newest } : {}), error: channelError, stats: { seen: result.seen, matched: result.matched, queued: result.queued } })
  }
  if (errors.length) {
    result.ok = false
    result.error = errors.join('; ').slice(0, 300)
  }
  return result
}
