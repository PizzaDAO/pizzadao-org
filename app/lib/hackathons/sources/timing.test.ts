// @vitest-environment node
// Slow and hanging networks: nothing may start or wait past the source's deadline, so the whole run stays inside
// the route's maxDuration. Real timers, a small budget, fetches that hang until they are aborted.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('@/app/lib/db')
const settingsState = vi.hoisted(() => ({ values: {} as Record<string, unknown>, set: new Set<string>() }))
vi.mock('@/app/lib/settings', () => ({
  loadSettings: vi.fn(async () => ({ readFailed: false, invalidKeys: [], isSet: (k: string) => settingsState.set.has(k), get: (k: string) => settingsState.values[k] })),
}))
vi.mock('@/app/lib/calls/summarize', () => ({ summaryModel: () => 'default/model' }))

import { prisma } from '@/app/lib/db'
import { MIN_REQUEST_MS, clearRobotsCache, netDeps, politeFetch, requestTimeout, robotsAllows } from '../http'
import { runHackathonSources, SOURCE_NAMES } from './run'
import { runDiscordSource } from './discord'
import { runTelegramChannel } from './telegram-preview'
import { runCallsSource } from './calls'
import type { SourceCtx } from './shared'

const dir = join(process.cwd(), 'app/lib/hackathons/__fixtures__')
const fixture = (n: string) => readFileSync(join(dir, n), 'utf8')
const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>
const GUILD = '999999999999999999'
const CH = '111111111111111111'

/** A fetch that never answers on its own: it rejects only when its signal aborts (as a real timeout does). */
const hanging = () =>
  vi.fn((_u: string, init?: RequestInit) => new Promise<Response>((_res, rej) => {
    init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
  })) as unknown as typeof fetch

const base = (over: Partial<SourceCtx> = {}): SourceCtx => ({ now: new Date(), dryRun: false, fetchImpl: hanging(), model: 'm', maxNew: 15, deadline: Date.now() + 4_000, ...over })

beforeEach(() => {
  vi.clearAllMocks()
  clearRobotsCache()
  netDeps.lookup = async () => ['93.184.216.34']
  settingsState.set = new Set(SOURCE_NAMES.map((n) => `hackathons.source.${n}Enabled`))
  settingsState.values = {
    'hackathons.model': '', 'hackathons.maxNewCandidatesPerRun': 15, 'hackathons.watchChannelIds': [CH, '222222222222222222'], 'hackathons.telegramChannels': ['a1234', 'b1234', 'c1234'], 'hackathons.rssFeeds': ['https://f1.example/feed', 'https://f2.example/feed'],
    ...Object.fromEntries(SOURCE_NAMES.map((n) => [`hackathons.source.${n}Enabled`, true])),
  }
  p.hackathonSourceState.findUnique.mockResolvedValue(null)
  p.hackathonSighting.findUnique.mockResolvedValue(null)
  p.hackathon.findUnique.mockResolvedValue(null)
  p.callRecording.findMany.mockResolvedValue([])
  p.hackathonSighting.upsert.mockResolvedValue({})
})

describe('request time limits', () => {
  it('a request timeout is the usual cap cut to what is left before the deadline, minus a margin', () => {
    const now = 1_000_000
    expect(requestTimeout(undefined, 8000, now)).toBe(8000)
    expect(requestTimeout(now + 60_000, 8000, now)).toBe(8000)
    expect(requestTimeout(now + 3_000, 8000, now)).toBe(2_500)
    expect(requestTimeout(now + 100, 8000, now)).toBeLessThan(MIN_REQUEST_MS)
  })

  it('robots.txt and every redirect hop are clamped to the deadline (a hanging site cannot hold the run past it)', async () => {
    const t0 = Date.now()
    const r = await robotsAllows(hanging(), 'https://slow.test/x', Date.now(), Date.now() + 2_000)
    expect(r.ok).toBe(false)
    expect(Date.now() - t0).toBeLessThan(2_500)
    clearRobotsCache()
    // A robots.txt that answers, then a page that hangs: the page request is cut to the deadline.
    const f = vi.fn((u: string, init?: RequestInit) => (u.endsWith('robots.txt') ? Promise.resolve(new Response('', { status: 404 })) : new Promise<Response>((_a, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))))))
    const t1 = Date.now()
    const page = await politeFetch(f as unknown as typeof fetch, 'https://slow.test/page', { deadline: Date.now() + 2_500 })
    expect(page).toMatchObject({ ok: false, error: 'network' })
    expect(Date.now() - t1).toBeLessThan(3_000)
  })

  it('does not start a request with no time left, and a DNS lookup that hangs is abandoned at the deadline', async () => {
    const f = vi.fn()
    expect(await politeFetch(f as unknown as typeof fetch, 'https://x.test/p', { deadline: Date.now() + 200 })).toMatchObject({ ok: false, error: 'timeout' })
    expect(f).not.toHaveBeenCalled()
    netDeps.lookup = () => new Promise(() => {})
    const t = Date.now()
    expect(await politeFetch(f as unknown as typeof fetch, 'https://x.test/p', { deadline: Date.now() + 2_000 })).toMatchObject({ ok: false })
    expect(Date.now() - t).toBeLessThan(2_500)
    expect(f).not.toHaveBeenCalled()
  })
})

describe('sources with slow, timing-out fetches stay inside their deadline', () => {
  it('Telegram: several channels and two feeds, all hanging, finish within the deadline and never start new work after it', async () => {
    const fetchImpl = hanging()
    const t0 = Date.now()
    const ctx = base({ fetchImpl, deadline: Date.now() + 4_000 })
    const r = await runTelegramChannel(ctx, 'a1234', ['https://f1.example/feed', 'https://f2.example/feed'])
    expect(Date.now() - t0).toBeLessThan(4_600)
    expect(r.ok).toBe(false)
    // After the deadline, a second channel and the fallback are not even attempted.
    const callsAfter = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length
    await runTelegramChannel({ ...ctx, deadline: Date.now() + 500 }, 'b1234', ['https://f1.example/feed'])
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsAfter)
  })

  it('Discord: sequential requests share the deadline, so two hanging channels finish by it', async () => {
    const t0 = Date.now()
    const r = await runDiscordSource(base({ deadline: Date.now() + 4_000 }), [CH, '222222222222222222'], 'tok')
    expect(Date.now() - t0).toBeLessThan(4_600)
    expect(r.ok).toBe(false)
  })

  it('a whole run (all five sources, everything hanging) ends inside its budget, far under the 120 s route limit', async () => {
    const t0 = Date.now()
    const results = await runHackathonSources({ env: { VERCEL_ENV: 'production', DISCORD_BOT_TOKEN: 'tok' }, fetchImpl: hanging(), budgetMs: 9_000, extract: vi.fn(async () => null) as never })
    const took = Date.now() - t0
    expect(took).toBeLessThan(9_000 + 1_500)
    // Every source reported (none threw), and none succeeded against a dead network except the empty calls source.
    expect(results.map((x) => x.key).sort()).toEqual([...SOURCE_NAMES].sort())
    expect(results.filter((x) => x.key !== 'calls').every((x) => !x.ok)).toBe(true)
  }, 20_000)

  it('the default budget plus the final writes fits maxDuration 120 for both routes', async () => {
    const { DEFAULT_BUDGET_MS } = await import('./run')
    const fs = await import('node:fs')
    expect(DEFAULT_BUDGET_MS + 10_000).toBeLessThan(120_000)
    for (const f of ['../../../api/cron/hackathons/route.ts', '../../../api/admin/hackathons/route.ts']) {
      expect(fs.readFileSync(new URL(f, import.meta.url), 'utf8')).toMatch(/maxDuration = 120/)
    }
    expect(fs.readFileSync(new URL('../../../api/admin/hackathons/route.ts', import.meta.url), 'utf8')).toMatch(/budgetMs: 100_000/)
  })
})

describe('a post that fails every time cannot block its source forever', () => {
  const tg = (previous: unknown) => {
    // The sighting lookup for post 102 (the model-worthy one) reports the failures so far.
    p.hackathonSighting.findUnique.mockImplementation(async ({ where }: { where: { source_sourceRef: { sourceRef: string } } }) => (where.source_sourceRef.sourceRef === 'tg:examplewire/102' && previous ? { id: 's', extracted: previous } : null))
    const f = vi.fn(async (u: string) => new Response(u.endsWith('robots.txt') ? '' : fixture('telegram-preview.html'), { status: u.endsWith('robots.txt') ? 404 : 200 })) as unknown as typeof fetch
    return runTelegramChannel(base({ fetchImpl: f, extract: vi.fn(async () => 'error' as const) as never, deadline: Date.now() + 60_000 }), 'examplewire', [])
  }

  it('failures 1 and 2 are counted and the cursor stays before the post', async () => {
    await tg(null)
    expect(p.hackathonSighting.upsert.mock.calls[0][0].create.extracted).toEqual({ errors: 1 })
    expect(p.hackathonSourceState.upsert.mock.calls.at(-1)![0].update.cursor).toBe('101')
    vi.clearAllMocks()
    await tg({ errors: 1 })
    expect(p.hackathonSighting.upsert.mock.calls[0][0].update.extracted).toEqual({ errors: 2 })
    expect(p.hackathonSourceState.upsert.mock.calls.at(-1)![0].update.cursor).toBe('101')
  })

  it('the 3rd failure records a "no hackathon" marker with a note and the cursor moves past the post', async () => {
    const r = await tg({ errors: 2 })
    const up = p.hackathonSighting.upsert.mock.calls[0][0]
    expect(up.update.extracted).toMatchObject({ noHackathon: true, errors: 3, note: expect.stringMatching(/gave up after 3 model errors/) })
    expect(r.notes?.some((n) => /gave up on tg:examplewire\/102/.test(n))).toBe(true)
    // It carried on past post 102 (and tried 103, which fails once and stops there): the cursor passed 102.
    expect(Number(p.hackathonSourceState.upsert.mock.calls.at(-1)![0].update.cursor)).toBeGreaterThanOrEqual(102)
  })

  it('a given-up post is treated as seen from then on, and a counting marker is not', async () => {
    const { errorCount } = await import('../ingest')
    expect(errorCount({ errors: 2 })).toBe(2)
    expect(errorCount({ errors: 3, noHackathon: true })).toBeNull()
    expect(errorCount({ kind: 'HACKATHON' })).toBeNull()
    expect(errorCount(null)).toBeNull()
  })
})

describe('a model error stops the source and keeps its cursor before the errored post', () => {
  const erroring = () => vi.fn(async () => 'error' as const)

  it('Discord', async () => {
    const msgs = [
      { id: '1580000000000000001', content: 'gm', author: { id: '1' } },
      { id: '1580000000000000002', content: 'Join https://sample-chain-hack.devpost.com', author: { id: '2' } },
      { id: '1580000000000000003', content: 'another hackathon https://other-hack.devpost.com', author: { id: '3' } },
    ]
    const fetchImpl = vi.fn(async (u: string) =>
      new Response(JSON.stringify(u.includes('/messages') ? msgs : u.includes('/roles') ? [{ id: GUILD, permissions: '1024' }] : { id: CH, guild_id: GUILD, type: 0, permission_overwrites: [] }))) as unknown as typeof fetch
    const extract = erroring()
    await runDiscordSource(base({ fetchImpl, extract: extract as never, deadline: Date.now() + 60_000 }), [CH], 'tok')
    expect(extract).toHaveBeenCalledTimes(1) // it stopped at the first error: nothing after it was tried
    const saved = p.hackathonSourceState.upsert.mock.calls.at(-1)![0].update.cursor
    expect(BigInt(saved)).toBeLessThan(BigInt('1580000000000000002'))
    expect(p.hackathonSighting.upsert.mock.calls[0][0].create.extracted).toEqual({ errors: 1 }) // counted, never "not a hackathon"
  })

  it('Telegram', async () => {
    const f = vi.fn(async (u: string) => new Response(u.endsWith('robots.txt') ? '' : fixture('telegram-preview.html'), { status: u.endsWith('robots.txt') ? 404 : 200 })) as unknown as typeof fetch
    const extract = erroring()
    const r = await runTelegramChannel(base({ fetchImpl: f, extract: extract as never, deadline: Date.now() + 60_000 }), 'examplewire', [])
    expect(extract).toHaveBeenCalledTimes(1)
    expect(r.notes).toContain('stopped: model error')
    // Posts 101 (plain) is past; 102 (the errored one) is not.
    expect(p.hackathonSourceState.upsert.mock.calls.at(-1)![0].update.cursor).toBe('101')
  })

  it('RSS fallback: the feed cursor does not move', async () => {
    const f = vi.fn(async (u: string) => new Response(u.endsWith('robots.txt') ? '' : u.includes('/s/') ? '<html></html>' : fixture('feed.xml'), { status: u.endsWith('robots.txt') ? 404 : 200 })) as unknown as typeof fetch
    const extract = erroring()
    await runTelegramChannel(base({ fetchImpl: f, extract: extract as never, deadline: Date.now() + 60_000 }), 'examplewire', ['https://signal.example.test/feed'])
    expect(extract).toHaveBeenCalledTimes(1)
    expect(p.hackathonSourceState.upsert.mock.calls.some((c) => c[0].where.key === 'rss:signal.example.test')).toBe(false)
  })

  it('Calls: the call is not marked read, so the next run retries it', async () => {
    p.callRecording.findMany.mockResolvedValue([{ id: 'rec1', summary: 'We should enter the Sample Chain hackathon.\nAnother hackathon idea for later in the year.', actionItems: [] }])
    const extract = erroring()
    await runCallsSource(base({ extract: extract as never, deadline: Date.now() + 60_000 }))
    expect(extract).toHaveBeenCalledTimes(1)
    expect(p.hackathonSourceState.upsert).not.toHaveBeenCalled()
  })
})
