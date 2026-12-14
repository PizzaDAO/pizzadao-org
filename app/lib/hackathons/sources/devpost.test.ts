// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('@/app/lib/db')

import { prisma } from '@/app/lib/db'
import { clearRobotsCache, netDeps } from '../http'
import { mapDevpostHit, parseDevpostPeriod, runDevpostSource } from './devpost'
import type { SourceCtx } from './shared'

netDeps.lookup = async () => ['93.184.216.34']
const fixture = JSON.parse(readFileSync(join(process.cwd(), 'app/lib/hackathons/__fixtures__/devpost.json'), 'utf8')) as { hackathons: unknown[] }
const hits = fixture.hackathons as never[]
const now = new Date('2026-12-14T12:00:00Z')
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

describe('parseDevpostPeriod', () => {
  it('reads the date shapes Devpost uses', () => {
    expect(parseDevpostPeriod('Jan 08 - 10, 2027')).toEqual({ start: new Date('2027-01-08T00:00:00Z'), end: new Date('2027-01-10T23:59:59Z') })
    expect(parseDevpostPeriod('Oct 27 - Dec 22, 2026')).toEqual({ start: new Date('2026-10-27T00:00:00Z'), end: new Date('2026-12-22T23:59:59Z') })
    expect(parseDevpostPeriod('Nov 11, 2026 - Jan 11, 2027')).toEqual({ start: new Date('2026-11-11T00:00:00Z'), end: new Date('2027-01-11T23:59:59Z') })
    expect(parseDevpostPeriod('Dec 5, 2026')).toEqual({ start: new Date('2026-12-05T00:00:00Z'), end: new Date('2026-12-05T23:59:59Z') })
    expect(parseDevpostPeriod('Dec 28 - Jan 03, 2027')).toEqual({ start: new Date('2026-12-28T00:00:00Z'), end: new Date('2027-01-03T23:59:59Z') })
    expect(parseDevpostPeriod('soon')).toEqual({ start: null, end: null })
    expect(parseDevpostPeriod(undefined)).toEqual({ start: null, end: null })
  })
})

describe('mapDevpostHit', () => {
  it('maps a web3 hackathon with dates, prize, themes and its event link', () => {
    const f = mapDevpostHit(hits[1], now)!
    expect(f).toMatchObject({ title: expect.stringContaining('ATM: Agents'), url: 'https://atmhackathon.devpost.com/', kind: 'HACKATHON', online: false, location: 'Highline Beta Hub', prizeText: '$CAD 2,223', confidence: 'high', tags: ['blockchain', 'fintech', 'machine learning/ai'] })
    expect(f.startsAt?.toISOString()).toBe('2027-02-21T00:00:00.000Z')
    expect(f.endsAt?.toISOString()).toBe('2027-02-28T23:59:59.000Z')
    expect(f.submissionEndsAt).toEqual(f.endsAt)
    expect(mapDevpostHit(hits[0], now)).toMatchObject({ title: "DeFy'27", online: false, location: expect.any(String) })
  })

  it('skips non-web3, ended and already-over listings', () => {
    expect(mapDevpostHit(hits[2], now)).toBeNull() // general AI
    expect(mapDevpostHit(hits[3], now)).toBeNull() // open_state ended
    expect(mapDevpostHit(hits[4], now)).toBeNull() // period over, still listed open
    expect(mapDevpostHit({ title: 'Crypto Hack', url: 'https://evil.example.com/', open_state: 'open', themes: [{ name: 'Blockchain' }] } as never, now)).toBeNull()
    for (const u of ['https://devpost.com/', 'https://www.devpost.com/', 'https://api.devpost.com/x']) {
      expect(mapDevpostHit({ title: 'Crypto Hack', url: u, open_state: 'open', themes: [{ name: 'Blockchain' }] } as never, now)).toBeNull()
    }
  })
})

describe('runDevpostSource', () => {
  const fetchOk = () =>
    vi.fn(async (url: string) => new Response(url.endsWith('robots.txt') ? 'User-agent: *\nDisallow:' : JSON.stringify({ ...fixture, meta: { per_page: 99 } }), { status: 200 })) as unknown as typeof fetch

  it('queues the relevant open/upcoming hackathons once, deduped across queries', async () => {
    const fetchImpl = fetchOk()
    const r = await runDevpostSource(ctx({ fetchImpl }))
    expect(r).toMatchObject({ ok: true, seen: 5, matched: 2, queued: 2 })
    const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) => String(c[0]).includes('/api/hackathons'))
    expect(calls).toHaveLength(2)
    expect(String(calls[0][0])).toContain('themes[]=Blockchain')
    expect(calls[0][1].headers['User-Agent']).toMatch(/PizzaDAOHackathonBot/)
    expect(p.hackathon.create).toHaveBeenCalledTimes(2)
  })

  it('keeps what it already fetched when a later query fails', async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      url.endsWith('robots.txt') ? new Response('User-agent: *\nDisallow:', { status: 200 })
      : url.includes('themes[]=Blockchain') ? new Response(JSON.stringify({ ...fixture, meta: { per_page: 99 } }), { status: 200 })
      : new Response('down', { status: 503 })) as unknown as typeof fetch
    const r = await runDevpostSource(ctx({ fetchImpl }))
    expect(r).toMatchObject({ ok: false, queued: 2 })
    expect(r.error).toMatch(/503/)
    expect(p.hackathon.create).toHaveBeenCalledTimes(2)
  })

  it('stops at the maxNew cap', async () => {
    const r = await runDevpostSource(ctx({ fetchImpl: fetchOk(), maxNew: 1 }))
    expect(r.queued).toBe(1)
    expect(p.hackathon.create).toHaveBeenCalledTimes(1)
  })

  it('a dry run writes nothing', async () => {
    const r = await runDevpostSource(ctx({ fetchImpl: fetchOk(), dryRun: true }))
    expect(r.wouldQueue).toHaveLength(2)
    expect(p.hackathon.create).not.toHaveBeenCalled()
    expect(p.hackathonSourceState.upsert).not.toHaveBeenCalled()
  })

  it('stops quietly on a bot check, a robots block and a bad answer', async () => {
    const challenge = vi.fn(async (u: string) => (u.endsWith('robots.txt') ? new Response('User-agent: *\nDisallow:', { status: 200 }) : new Response('<title>Just a moment...</title>', { status: 403 }))) as unknown as typeof fetch
    const a = await runDevpostSource(ctx({ fetchImpl: challenge }))
    expect(a).toMatchObject({ ok: false, error: 'bot_check:http 403', queued: 0 })
    expect(a.notes?.[0]).toMatch(/did not allow/)
    clearRobotsCache()
    const blocked = vi.fn(async (u: string) => new Response(u.endsWith('robots.txt') ? 'User-agent: *\nDisallow: /api' : '[]', { status: 200 })) as unknown as typeof fetch
    expect(await runDevpostSource(ctx({ fetchImpl: blocked }))).toMatchObject({ ok: false, error: 'robots:disallowed_by_robots' })
    clearRobotsCache()
    const bad = vi.fn(async (u: string) => new Response(u.endsWith('robots.txt') ? '' : 'not json', { status: u.endsWith('robots.txt') ? 404 : 200 })) as unknown as typeof fetch
    expect((await runDevpostSource(ctx({ fetchImpl: bad }))).error).toBe('unexpected_response')
    expect(p.hackathon.create).not.toHaveBeenCalled()
  })
})
