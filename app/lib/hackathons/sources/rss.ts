/** A small RSS/Atom reader (the fallback for a Telegram preview that breaks). Public feeds only. */
import * as cheerio from 'cheerio'
import { politeFetch, type Fetch } from '../http'
import { extractLinks } from '../prefilter'

export interface RssItem {
  guid: string
  title: string
  link: string | null
  /** ISO datetime, or null. */
  at: string | null
  /** The item body as HTML (content:encoded or description), or ''. */
  html: string
}

export type RssParse = { ok: true; items: RssItem[] } | { ok: false; error: string }

export function parseFeed(xml: string): RssParse {
  let $: cheerio.CheerioAPI
  try {
    $ = cheerio.load(xml, { xmlMode: true })
  } catch {
    return { ok: false, error: 'unparseable_xml' }
  }
  const nodes = $('item, entry')
  if (nodes.length === 0) return { ok: false, error: 'no_items_in_feed' }
  const items: RssItem[] = []
  nodes.each((_, el) => {
    const n = $(el)
    const title = n.children('title').first().text().trim()
    const link = n.children('link').first().text().trim() || n.children('link').first().attr('href') || null
    const guid = n.children('guid, id').first().text().trim() || link || title
    const date = n.children('pubDate, published, updated').first().text().trim()
    const t = date ? new Date(date) : null
    const html = (n.children('content\\:encoded').first().text() || n.children('content').first().text() || n.children('description, summary').first().text()).trim()
    if (!guid) return
    items.push({ guid: guid.slice(0, 150), title, link: link && /^https:\/\//.test(link) ? link : null, at: t && !Number.isNaN(t.getTime()) ? t.toISOString() : null, html })
  })
  items.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
  return { ok: true, items }
}

export async function fetchRssItems(fetchImpl: Fetch, feedUrl: string, deadline?: number): Promise<RssParse> {
  let host = ''
  try {
    const u = new URL(feedUrl)
    host = u.hostname
    if (u.protocol !== 'https:' || !host.includes('.') || /^\d+(\.\d+){3}$/.test(host)) return { ok: false, error: 'bad_feed_url' }
  } catch {
    return { ok: false, error: 'bad_feed_url' }
  }
  const r = await politeFetch(fetchImpl, feedUrl, { accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8', maxBytes: 2 * 1024 * 1024, deadline })
  if (!r.ok) return { ok: false, error: `${r.error}${r.detail ? `:${r.detail}` : ''}` }
  return parseFeed(r.res.text)
}

/** An item as text blocks (one per paragraph or list item) so a digest of many items is read one by one. */
export function rssBlocks(item: RssItem, max = 40): Array<{ text: string; links: string[] }> {
  const $ = cheerio.load(`<div id="r">${item.html}</div>`)
  const blocks: Array<{ text: string; links: string[] }> = []
  $('#r').find('li, p, h2, h3').each((_, el) => {
    const n = $(el)
    // A paragraph inside a list item is part of that item.
    if (el.tagName !== 'li' && n.closest('li').length) return
    const links = n
      .find('a[href]')
      .map((_i, a) => $(a).attr('href') ?? '')
      .get()
      .filter((h) => /^https?:\/\//i.test(h))
    const text = n.text().replace(/\s+/g, ' ').trim()
    if (text.length >= 20) blocks.push({ text, links: [...new Set([...links, ...extractLinks(text)])] })
  })
  if (blocks.length === 0) {
    const text = `${item.title}\n${cheerio.load(`<div>${item.html}</div>`).text()}`.replace(/\s+/g, ' ').trim()
    if (text) blocks.push({ text, links: [...(item.link ? [item.link] : []), ...extractLinks(text)] })
  }
  return blocks.slice(0, max)
}
