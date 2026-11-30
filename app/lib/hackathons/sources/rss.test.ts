// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { clearRobotsCache, netDeps } from '../http'
import { fetchRssItems, parseFeed, rssBlocks } from './rss'

netDeps.lookup = async () => ['93.184.216.34']
const feed = readFileSync(join(process.cwd(), 'app/lib/hackathons/__fixtures__/feed.xml'), 'utf8')
beforeEach(() => clearRobotsCache())

describe('parseFeed', () => {
  it('reads items newest first with guid, link and date', () => {
    const r = parseFeed(feed)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.items.map((i) => i.guid)).toEqual(['digest-48', 'digest-47'])
    expect(r.items[0]).toMatchObject({ link: 'https://signal.example.test/p/digest-48', at: '2026-11-30T09:00:00.000Z' })
  })

  it('splits a digest into list items, each with its own links', () => {
    const r = parseFeed(feed)
    if (!r.ok) throw new Error('feed')
    const blocks = rssBlocks(r.items[0])
    const sample = blocks.find((b) => b.text.includes('Sample Chain hackathon'))!
    expect(sample.links).toContain('https://sample-chain-hack.devpost.com/')
    expect(blocks.length).toBe(3)
  })

  it('errors on junk and on a feed with no items', () => {
    expect(parseFeed('<html>nope</html>').ok).toBe(false)
    expect(parseFeed('').ok).toBe(false)
  })
})

describe('fetchRssItems', () => {
  it('refuses non-https and IP feeds, and fails soft on a network error', async () => {
    const f = vi.fn() as unknown as typeof fetch
    expect(await fetchRssItems(f, 'http://signal.example.test/feed')).toEqual({ ok: false, error: 'bad_feed_url' })
    expect(await fetchRssItems(f, 'https://10.0.0.1/feed')).toEqual({ ok: false, error: 'bad_feed_url' })
    expect(f).not.toHaveBeenCalled()
    const down = vi.fn(async () => { throw new Error('x') }) as unknown as typeof fetch
    expect((await fetchRssItems(down, 'https://signal.example.test/feed')).ok).toBe(false)
  })
})
