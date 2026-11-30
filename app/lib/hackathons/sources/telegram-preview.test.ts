// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('@/app/lib/db')

import { prisma } from '@/app/lib/db'
import { clearRobotsCache, netDeps } from '../http'
import { parseTelegramPreview, runTelegramChannel } from './telegram-preview'
import type { SourceCtx } from './shared'

netDeps.lookup = async () => ['93.184.216.34']
const dir = join(process.cwd(), 'app/lib/hackathons/__fixtures__')
const html = readFileSync(join(dir, 'telegram-preview.html'), 'utf8')
const feed = readFileSync(join(dir, 'feed.xml'), 'utf8')
const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>

describe('parseTelegramPreview', () => {
  it('reads post numbers, times, text with line breaks and links, oldest first', () => {
    const r = parseTelegramPreview(html, 'examplewire')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.posts.map((x) => x.id)).toEqual([101, 102, 103, 104])
    expect(r.oldest).toBe(101)
    const arena = r.posts[1]
    expect(arena.at).toBe('2026-11-26T12:00:00+00:00')
    expect(arena.url).toBe('https://t.me/examplewire/102')
    expect(arena.text).toContain('Build onchain agents over 4 weeks.')
    expect(arena.text).toContain('Register on DoraHacks\nSubmissions close Jan 20.')
    expect(arena.links).toEqual(['https://dorahacks.io/hackathon/example-agent-arena/detail?ref=tg', 'https://dorahacks.io/hackathon/example-agent-arena/detail'])
    expect(r.posts[0].text.startsWith('Proposal: Example DAO EDP-7')).toBe(true)
  })

  it('ignores posts of another channel', () => {
    expect(parseTelegramPreview(html, 'someoneelse').ok).toBe(false)
  })

  it('reports changed markup, empty input and junk as an error, never a throw', () => {
    for (const bad of ['<html><body><p>hello</p></body></html>', '', '\u0000\u0001<<<>>>', '<div class="tgme_channel_info"></div>']) {
      const r = parseTelegramPreview(bad, 'examplewire')
      expect(r.ok).toBe(false)
    }
  })
})

const ctx = (over: Partial<SourceCtx> = {}): SourceCtx => ({
  now: new Date('2026-11-30T12:00:00Z'),
  dryRun: false,
  fetchImpl: vi.fn() as unknown as typeof fetch,
  model: 'm',
  maxNew: 15,
  deadline: Date.now() + 60_000,
  ...over,
})

const responder = (map: Record<string, { status?: number; body: string }>) =>
  vi.fn(async (url: string) => {
    for (const [needle, r] of Object.entries(map)) if (url.includes(needle)) return new Response(r.body, { status: r.status ?? 200 })
    return new Response('', { status: 404 })
  }) as unknown as typeof fetch

beforeEach(() => {
  vi.clearAllMocks()
  clearRobotsCache()
  p.hackathonSourceState.findUnique.mockResolvedValue(null)
  p.hackathonSighting.findUnique.mockResolvedValue(null)
  p.hackathon.findUnique.mockResolvedValue(null)
  p.hackathon.create.mockResolvedValue({ id: 'h1' })
})

describe('runTelegramChannel', () => {
  it('queues the hackathon-like posts, skips grants and chatter, and saves the cursor', async () => {
    const extract = vi.fn(async ({ text }: { text: string }) => (text.includes('Agent Arena') ? { title: 'Example Agent Arena', url: 'https://dorahacks.io/hackathon/example-agent-arena', kind: 'HACKATHON' as const } : { title: 'Sample Chain Hack', url: 'https://sample-chain-hack.devpost.com', kind: 'HACKATHON' as const }))
    const fetchImpl = responder({ 'robots.txt': { status: 404, body: '' }, 't.me/s/examplewire': { body: html } })
    const r = await runTelegramChannel(ctx({ fetchImpl, extract: extract as never }), 'examplewire', [])
    expect(r.ok).toBe(true)
    expect(r.seen).toBe(4)
    expect(r.matched).toBe(2)
    expect(r.queued).toBe(2)
    expect(extract).toHaveBeenCalledTimes(2)
    const state = p.hackathonSourceState.upsert.mock.calls.at(-1)![0]
    expect(state.update.cursor).toBe('104')
    expect(state.update.lastError).toBeNull()
  })

  it('only reads posts newer than the cursor', async () => {
    p.hackathonSourceState.findUnique.mockResolvedValue({ cursor: '103' })
    const extract = vi.fn(async () => null)
    const fetchImpl = responder({ 'robots.txt': { status: 404, body: '' }, 't.me/s/examplewire': { body: html } })
    const r = await runTelegramChannel(ctx({ fetchImpl, extract: extract as never }), 'examplewire', [])
    expect(r.seen).toBe(1)
    expect(extract).not.toHaveBeenCalled()
  })

  it('a dry run writes nothing but reports what it would queue', async () => {
    const extract = vi.fn(async () => ({ title: 'Example Agent Arena', url: 'https://dorahacks.io/hackathon/example-agent-arena', kind: 'HACKATHON' as const }))
    const fetchImpl = responder({ 'robots.txt': { status: 404, body: '' }, 't.me/s/examplewire': { body: html } })
    const r = await runTelegramChannel(ctx({ fetchImpl, dryRun: true, extract: extract as never }), 'examplewire', [])
    expect(r.wouldQueue?.length).toBeGreaterThan(0)
    expect(p.hackathon.create).not.toHaveBeenCalled()
    expect(p.hackathonSourceState.upsert).not.toHaveBeenCalled()
  })

  it('falls back to the RSS feed when the preview markup changed, and says why', async () => {
    const extract = vi.fn(async () => ({ title: 'Sample Chain Hack', url: 'https://sample-chain-hack.devpost.com', kind: 'HACKATHON' as const }))
    const fetchImpl = responder({ 'robots.txt': { status: 404, body: '' }, 't.me/s/examplewire': { body: '<html>new layout</html>' }, 'signal.example.test/feed': { body: feed } })
    const r = await runTelegramChannel(ctx({ fetchImpl, extract: extract as never }), 'examplewire', ['https://signal.example.test/feed'])
    expect(r.ok).toBe(true)
    expect(r.notes?.[0]).toMatch(/preview unreadable \(markup_changed/)
    expect(r.queued).toBe(1)
    const calls = p.hackathonSourceState.upsert.mock.calls.map((c) => c[0].where.key)
    expect(calls).toContain('rss:signal.example.test')
    expect(calls).toContain('tg:examplewire')
  })

  it('fails soft (ok false, no throw) when the preview and the feed both fail', async () => {
    const fetchImpl = responder({ 'robots.txt': { status: 404, body: '' }, 't.me/s/examplewire': { body: '<html></html>' } })
    const r = await runTelegramChannel(ctx({ fetchImpl }), 'examplewire', ['https://signal.example.test/feed'])
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/preview/)
    expect(p.hackathon.create).not.toHaveBeenCalled()
  })

  it('stops quietly on a network failure', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('offline') }) as unknown as typeof fetch
    const r = await runTelegramChannel(ctx({ fetchImpl }), 'examplewire', [])
    expect(r.ok).toBe(false)
  })
})
