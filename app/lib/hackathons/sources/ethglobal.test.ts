// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('@/app/lib/db')

import { prisma } from '@/app/lib/db'
import { clearRobotsCache, netDeps } from '../http'
import { parseEthglobalEvents, runEthglobalSource } from './ethglobal'
import type { SourceCtx } from './shared'

netDeps.lookup = async () => ['93.184.216.34']
const dir = join(process.cwd(), 'app/lib/hackathons/__fixtures__')
const html = readFileSync(join(dir, 'ethglobal.html'), 'utf8')
const linksOnly = readFileSync(join(dir, 'ethglobal-links-only.html'), 'utf8')
const now = new Date('2026-11-30T12:00:00Z')
const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>
const ctx = (over: Partial<SourceCtx> = {}): SourceCtx => ({ now, dryRun: false, fetchImpl: vi.fn() as unknown as typeof fetch, model: 'm', maxNew: 15, deadline: Date.now() + 60_000, ...over })

beforeEach(() => {
  vi.clearAllMocks()
  clearRobotsCache()
  p.hackathonSourceState.findUnique.mockResolvedValue(null)
  p.hackathonSighting.findUnique.mockResolvedValue(null)
  p.hackathon.findUnique.mockResolvedValue(null)
  p.hackathon.create.mockResolvedValue({ id: 'h1' })
})

describe('parseEthglobalEvents', () => {
  it('reads structured events, skips finished ones and normalizes the link', () => {
    const events = parseEthglobalEvents(html, now)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ title: 'Example Global Hack 2027', url: 'https://ethglobal.com/events/example-global', organizer: 'ETHGlobal', location: 'Lisbon' })
  })

  it('falls back to event links', () => {
    const events = parseEthglobalEvents(linksOnly, now)
    expect(events.map((e) => e.url)).toEqual(['https://ethglobal.com/events/links-only-hack'])
  })

  it('finds nothing in unrelated pages without throwing', () => {
    expect(parseEthglobalEvents('<html></html>', now)).toEqual([])
    expect(parseEthglobalEvents('<script type="application/ld+json">{bad</script>', now)).toEqual([])
  })
})

describe('runEthglobalSource', () => {
  it('queues the listed events when the site allows a read', async () => {
    const fetchImpl = vi.fn(async (u: string) => new Response(u.endsWith('robots.txt') ? 'User-agent: *\nDisallow:' : html)) as unknown as typeof fetch
    const r = await runEthglobalSource(ctx({ fetchImpl }))
    expect(r).toMatchObject({ ok: true, queued: 1 })
  })

  it('stops quietly at a bot check and never tries to get past it', async () => {
    const fetchImpl = vi.fn(async () => new Response('<title>Just a moment...</title>', { status: 403 })) as unknown as typeof fetch
    const r = await runEthglobalSource(ctx({ fetchImpl }))
    expect(r.ok).toBe(false)
    expect(r.notes?.[0]).toMatch(/did not allow an automated read/)
    expect(p.hackathon.create).not.toHaveBeenCalled()
    // robots.txt was the only request: the events page was never fetched.
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1)
  })

  it('reports a page that changed shape', async () => {
    const fetchImpl = vi.fn(async (u: string) => new Response(u.endsWith('robots.txt') ? '' : '<html>new</html>', { status: u.endsWith('robots.txt') ? 404 : 200 })) as unknown as typeof fetch
    expect((await runEthglobalSource(ctx({ fetchImpl }))).error).toBe('no_events_found_page_changed')
  })
})
