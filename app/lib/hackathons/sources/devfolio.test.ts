// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('@/app/lib/db')

import { prisma } from '@/app/lib/db'
import { clearRobotsCache, netDeps } from '../http'
import { mapDevfolioHit, runDevfolioSource } from './devfolio'
import type { SourceCtx } from './shared'

netDeps.lookup = async () => ['93.184.216.34']
const fixture = JSON.parse(readFileSync(join(process.cwd(), 'app/lib/hackathons/__fixtures__/devfolio.json'), 'utf8')) as { hits: { hits: Array<{ _source: never }> } }
const hits = fixture.hits.hits.map((h) => h._source)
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

describe('mapDevfolioHit', () => {
  it('maps a web3 hackathon with dates, prize, themes and its event link', () => {
    const f = mapDevfolioHit(hits[0], now)!
    expect(f).toMatchObject({ title: 'Example Onchain Build Week', url: 'https://example-onchain.devfolio.co/', kind: 'HACKATHON', online: true, prizeText: '$25,000 total', confidence: 'high', tags: ['defi', 'ai agents'] })
    expect(f.startsAt?.toISOString()).toBe('2027-02-10T04:00:00.000Z')
    expect(f.registrationEndsAt?.toISOString()).toBe('2027-02-05T18:29:00.000Z')
    expect(f.submissionEndsAt).toBeNull()
  })

  it('skips unrelated, finished and non-hackathon listings', () => {
    expect(mapDevfolioHit(hits[1], now)).toBeNull() // campus robotics: not web3/AI
    expect(mapDevfolioHit(hits[2], now)).toBeNull() // already over
    expect(mapDevfolioHit(hits[3], now)).toBeNull() // a meetup
    expect(mapDevfolioHit({ name: 'Crypto Hack', hackathon_setting: { subdomain: 'bad sub!' } } as never, now)).toBeNull()
  })
})

describe('runDevfolioSource', () => {
  const fetchOk = () => vi.fn(async (url: string) => new Response(url.endsWith('robots.txt') ? 'User-agent: *\nDisallow:' : JSON.stringify(fixture), { status: 200 })) as unknown as typeof fetch

  it('queues the relevant listing only, with the POST to the public search', async () => {
    const fetchImpl = fetchOk()
    const r = await runDevfolioSource(ctx({ fetchImpl }))
    expect(r).toMatchObject({ ok: true, seen: 4, matched: 1, queued: 1 })
    const post = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.find((c) => String(c[0]).includes('api/search/hackathons'))!
    expect(post[1].method).toBe('POST')
    expect(post[1].headers['User-Agent']).toMatch(/PizzaDAOHackathonBot/)
    expect(p.hackathon.create).toHaveBeenCalledTimes(1)
  })

  it('a dry run writes nothing', async () => {
    const r = await runDevfolioSource(ctx({ fetchImpl: fetchOk(), dryRun: true }))
    expect(r.wouldQueue?.map((w) => w.title)).toEqual(['Example Onchain Build Week'])
    expect(p.hackathon.create).not.toHaveBeenCalled()
    expect(p.hackathonSourceState.upsert).not.toHaveBeenCalled()
  })

  it('is idempotent: a second run attaches nothing new', async () => {
    p.hackathonSighting.findUnique.mockResolvedValue({ id: 's' })
    const r = await runDevfolioSource(ctx({ fetchImpl: fetchOk() }))
    expect(r.queued).toBe(0)
    expect(p.hackathon.create).not.toHaveBeenCalled()
  })

  it('fails soft on a bad answer, a block and a network error', async () => {
    const bad = vi.fn(async (u: string) => new Response(u.endsWith('robots.txt') ? '' : 'not json', { status: u.endsWith('robots.txt') ? 404 : 200 })) as unknown as typeof fetch
    expect((await runDevfolioSource(ctx({ fetchImpl: bad }))).error).toBe('unexpected_response')
    clearRobotsCache()
    const blocked = vi.fn(async (u: string) => new Response(u.endsWith('robots.txt') ? 'User-agent: *\nDisallow: /api' : '', { status: 200 })) as unknown as typeof fetch
    expect((await runDevfolioSource(ctx({ fetchImpl: blocked }))).ok).toBe(false)
    clearRobotsCache()
    const down = vi.fn(async () => { throw new Error('x') }) as unknown as typeof fetch
    expect((await runDevfolioSource(ctx({ fetchImpl: down }))).ok).toBe(false)
  })
})
