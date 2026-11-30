/**
 * Public Telegram channels through their web preview (https://t.me/s/<channel>): no login, no bot, no
 * personal account. The parser is tolerant but strict about one thing: if the page has no messages at all
 * the markup has probably changed, so it says so (the run then falls back to the RSS feed and shows the
 * error in the admin Sources tab) instead of quietly finding nothing.
 */
import * as cheerio from 'cheerio'
import { politeFetch, type Fetch } from '../http'
import { passesPrefilter } from '../prefilter'
import { emptyResult, type SourceResult } from '../types'
import { fetchRssItems, rssBlocks } from './rss'
import { ingestText, loadCursor, saveState, shortExcerpt, timeLeft, type SourceCtx } from './shared'

export interface TelegramPost {
  id: number
  channel: string
  /** ISO datetime from the page, or null. */
  at: string | null
  text: string
  links: string[]
  url: string
}

export type TelegramParse = { ok: true; posts: TelegramPost[]; oldest: number | null } | { ok: false; error: string }

/** Parse one preview page. Posts are returned oldest first. */
export function parseTelegramPreview(html: string, channel: string): TelegramParse {
  let $: cheerio.CheerioAPI
  try {
    $ = cheerio.load(html)
  } catch {
    return { ok: false, error: 'unparseable_html' }
  }
  const wraps = $('.tgme_widget_message[data-post]')
  if (wraps.length === 0) {
    // A channel with no public preview, or changed markup: both are "nothing we can read".
    return { ok: false, error: $('.tgme_channel_info').length ? 'no_posts_on_page' : 'markup_changed_or_preview_disabled' }
  }
  const posts: TelegramPost[] = []
  wraps.each((_, el) => {
    const node = $(el)
    const ref = node.attr('data-post') ?? ''
    const m = /^([A-Za-z0-9_]+)\/(\d+)$/.exec(ref)
    if (!m || m[1].toLowerCase() !== channel.toLowerCase()) return
    const textEl = node.find('.tgme_widget_message_text').first()
    textEl.find('br').replaceWith('\n')
    const text = textEl.text().replace(/ /g, ' ').replace(/[ \t]+\n/g, '\n').trim()
    const links: string[] = []
    textEl.find('a[href]').each((_i, a) => {
      const href = $(a).attr('href')
      if (href && /^https?:\/\//i.test(href) && !links.includes(href)) links.push(href)
    })
    const preview = node.find('a.tgme_widget_message_link_preview').attr('href')
    if (preview && /^https?:\/\//i.test(preview) && !links.includes(preview)) links.push(preview)
    const at = node.find('.tgme_widget_message_date time').attr('datetime') ?? null
    posts.push({ id: Number(m[2]), channel: m[1], at, text, links, url: `https://t.me/${m[1]}/${m[2]}` })
  })
  if (posts.length === 0) return { ok: false, error: 'markup_changed_or_preview_disabled' }
  posts.sort((a, b) => a.id - b.id)
  return { ok: true, posts, oldest: posts[0].id }
}

/** A feed fetch is not started with less than this left (robots.txt and the feed, each clamped to the deadline). */
const MIN_FEED_MS = 3_000
const EXTRA = /\b(competitions?|bount(?:y|ies))\b/i

async function fetchPreviewPage(fetchImpl: Fetch, channel: string, deadline: number, before?: number): Promise<TelegramParse> {
  const url = `https://t.me/s/${encodeURIComponent(channel)}${before ? `?before=${before}` : ''}`
  const r = await politeFetch(fetchImpl, url, { deadline })
  if (!r.ok) return { ok: false, error: `${r.error}${r.detail ? `:${r.detail}` : ''}` }
  return parseTelegramPreview(r.res.text, channel)
}

/** Run one public channel. The first run reads two pages back; later runs read what is newer than the cursor. */
export async function runTelegramChannel(ctx: SourceCtx, channel: string, rssFeeds: readonly string[]): Promise<SourceResult> {
  const key = `tg:${channel.toLowerCase()}`
  const result = emptyResult(key)
  const cursorRaw = await loadCursor(key)
  const cursor = cursorRaw && /^\d+$/.test(cursorRaw) ? Number(cursorRaw) : 0

  let page = await fetchPreviewPage(ctx.fetchImpl, channel, ctx.deadline)
  const posts: TelegramPost[] = []
  if (page.ok) {
    posts.push(...page.posts)
    // First run: one more page back. Later runs: keep going back only while everything on the page is new.
    const pages = cursor === 0 ? 2 : 4
    for (let i = 1; i < pages && page.ok && page.oldest && (cursor === 0 || page.oldest > cursor) && timeLeft(ctx) > 12_000; i++) {
      page = await fetchPreviewPage(ctx.fetchImpl, channel, ctx.deadline, page.oldest)
      if (page.ok) posts.push(...page.posts)
    }
  }
  if (posts.length === 0) {
    const reason = page.ok ? 'no_posts' : page.error
    // The preview did not work: try the feeds (the same pipeline), and report why in the state. Only with time left.
    const viaRss = timeLeft(ctx) > MIN_FEED_MS ? await runRssFallback(ctx, key, rssFeeds) : { ...emptyResult(`${key}:rss`), ok: false, error: 'out_of_time' }
    result.seen += viaRss.seen
    result.matched += viaRss.matched
    result.queued += viaRss.queued
    result.attached += viaRss.attached
    result.skipped += viaRss.skipped
    if (viaRss.wouldQueue) result.wouldQueue = viaRss.wouldQueue
    result.notes = [`preview unreadable (${reason}); used RSS fallback`, ...(viaRss.notes ?? [])]
    if (!viaRss.ok) {
      result.ok = false
      result.error = `preview: ${reason}; rss: ${viaRss.error ?? 'failed'}`
    }
    await saveState(ctx, key, { error: result.ok ? `preview: ${reason}` : result.error, stats: { ...result, wouldQueue: undefined } }).catch(() => {})
    return result
  }

  const seen = new Set<number>()
  const fresh = posts.filter((p) => p.id > cursor && !seen.has(p.id) && !!seen.add(p.id)).sort((a, b) => a.id - b.id)
  const modelCalls = { n: 0 }
  let maxId = cursor
  for (const p of fresh) {
    result.seen++
    maxId = Math.max(maxId, p.id)
    const pf = passesPrefilter(`${p.text}\n${p.links.join('\n')}`, { extraWords: EXTRA })
    if (!pf.pass) continue
    result.matched++
    const go = await ingestText(
      ctx,
      result,
      { text: p.text, links: [...pf.links, ...p.links.filter((l) => !pf.links.includes(l))], source: 'TELEGRAM', sourceRef: `tg:${p.channel.toLowerCase()}/${p.id}`, sourceUrl: p.url, excerpt: shortExcerpt(p.text) },
      modelCalls,
    )
    if (!go) {
      // Out of room: stop here and leave the cursor before the unread rest so the next run resumes.
      maxId = Math.min(maxId, p.id - 1)
      break
    }
  }
  await saveState(ctx, key, { cursor: String(maxId), error: null, stats: { seen: result.seen, matched: result.matched, queued: result.queued } })
  return result
}

async function runRssFallback(ctx: SourceCtx, key: string, feeds: readonly string[]): Promise<SourceResult> {
  const result = emptyResult(`${key}:rss`)
  if (feeds.length === 0) {
    result.ok = false
    result.error = 'no_feeds_configured'
    return result
  }
  const modelCalls = { n: 0 }
  let lastError: string | undefined
  for (const feed of feeds) {
    if (timeLeft(ctx) <= MIN_FEED_MS) {
      lastError = 'out_of_time'
      break
    }
    const r = await fetchRssItems(ctx.fetchImpl, feed, ctx.deadline)
    if (!r.ok) {
      lastError = r.error
      continue
    }
    lastError = undefined
    const stateKey = `rss:${new URL(feed).host}`
    const since = await loadCursor(stateKey)
    const items = r.items.filter((i) => !since || (i.at && i.at > since)).slice(0, since ? 10 : 3)
    let newest = since
    for (const item of items) {
      for (const [n, block] of rssBlocks(item).entries()) {
        result.seen++
        const pf = passesPrefilter(`${block.text}\n${block.links.join('\n')}`, { extraWords: EXTRA })
        if (!pf.pass) continue
        result.matched++
        const go = await ingestText(
          ctx,
          result,
          { text: block.text, links: [...pf.links, ...block.links.filter((l) => !pf.links.includes(l))], source: 'RSS', sourceRef: `rss:${item.guid}#${n}`, sourceUrl: item.link, excerpt: shortExcerpt(block.text) },
          modelCalls,
        )
        if (!go) return result
      }
      if (item.at && (!newest || item.at > newest)) newest = item.at
    }
    await saveState(ctx, stateKey, { cursor: newest, error: null, stats: { seen: result.seen, queued: result.queued } })
  }
  if (lastError) {
    result.ok = false
    result.error = lastError
  }
  return result
}
