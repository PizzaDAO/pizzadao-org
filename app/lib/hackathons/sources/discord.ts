/**
 * Hackathon links in the Discord channels an admin chose to watch (hackathons.watchChannelIds): public
 * channels only, read-only, newest messages since a cursor. Only a short excerpt of a message that passes
 * the prefilter is ever kept; bots and webhooks are skipped. Needs the bot's Message Content intent (the
 * recorder bot already has it).
 */
import { fetchCapped } from '@/app/lib/mission-verify/net'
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

/** True when @everyone is denied View Channel on the channel itself (a private channel: never read). */
export function channelDeniesEveryone(channel: { guild_id?: string; permission_overwrites?: Array<{ id: string; type: number; deny: string }> }): boolean {
  const ow = (channel.permission_overwrites ?? []).find((o) => o.type === 0 && o.id === channel.guild_id)
  return !!ow && (BigInt(ow.deny || '0') & VIEW_CHANNEL) !== BigInt(0)
}

async function getJson(ctx: SourceCtx, token: string, path: string): Promise<{ status: number; json: unknown } | null> {
  const r = await fetchCapped(ctx.fetchImpl, `${API}${path}`, { headers: { Authorization: `Bot ${token}`, Accept: 'application/json' } }, { timeoutMs: 8000, maxBytes: 2 * 1024 * 1024 })
  if (!r) return null
  try {
    return { status: r.status, json: JSON.parse(r.text) }
  } catch {
    return { status: r.status, json: null }
  }
}

export async function runDiscordSource(ctx: SourceCtx, channelIds: readonly string[], token: string | undefined): Promise<SourceResult> {
  const result = emptyResult('discord')
  if (!token) {
    result.ok = false
    result.error = 'discord_not_configured'
    return result
  }
  if (channelIds.length === 0) {
    result.notes = ['no channels are watched']
    return result
  }
  const modelCalls = { n: 0 }
  const errors: string[] = []
  for (const channelId of channelIds) {
    if (timeLeft(ctx) < 25_000 || result.queued >= ctx.maxNew) break
    const key = `discord:${channelId}`
    try {
      const info = await getJson(ctx, token, `/channels/${channelId}`)
      if (!info || info.status !== 200 || !info.json) {
        errors.push(`${channelId}: channel unreadable (${info?.status ?? 'network'})`)
        await saveState(ctx, key, { error: `channel unreadable (${info?.status ?? 'network'})` })
        continue
      }
      if (channelDeniesEveryone(info.json as never)) {
        errors.push(`${channelId}: private channel skipped`)
        await saveState(ctx, key, { error: 'private channel: not read' })
        continue
      }
      let cursor = (await loadCursor(key)) ?? snowflakeFromDate(new Date(ctx.now.getTime() - FIRST_RUN_DAYS * 86_400_000))
      let newest = cursor
      let noContentSeen = 0
      for (let page = 0; page < MAX_PAGES; page++) {
        const res = await getJson(ctx, token, `/channels/${channelId}/messages?after=${cursor}&limit=100`)
        if (!res || res.status !== 200 || !Array.isArray(res.json)) {
          errors.push(`${channelId}: messages unreadable (${res?.status ?? 'network'})`)
          await saveState(ctx, key, { error: `messages unreadable (${res?.status ?? 'network'})` })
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
            { text, links: pf.links, source: 'DISCORD', sourceRef: `discord:${channelId}:${m.id}`, sourceUrl: null, excerpt: shortExcerpt(text), byDiscordId: m.author.id },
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
        if (stoppedEarly || msgs.length < 100) break
      }
      if (noContentSeen > 0 && noContentSeen === result.seen) result.notes = [...(result.notes ?? []), `${channelId}: messages came back without text (is the Message Content intent on?)`]
      await saveState(ctx, key, { cursor: newest, error: null, stats: { seen: result.seen, matched: result.matched, queued: result.queued } })
    } catch (e) {
      errors.push(`${channelId}: ${e instanceof Error ? e.message.slice(0, 100) : 'failed'}`)
    }
  }
  if (errors.length) {
    result.ok = false
    result.error = errors.join('; ').slice(0, 300)
  }
  return result
}
