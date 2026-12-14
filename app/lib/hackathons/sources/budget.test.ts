// @vitest-environment node
// The time budget is NOT mocked here: the real runner, the real sources and the real shared logic, with only the
// network, the database, the settings and the model stubbed. Each source must get a real share of the time.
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
import { clearRobotsCache, netDeps } from '../http'
import { runHackathonSources, SOURCE_NAMES } from './run'
import { MAX_MODEL_MS, MIN_MODEL_MS, modelBudget, ingestText, type SourceCtx } from './shared'
import { runTelegramChannel } from './telegram-preview'
import { emptyResult } from '../types'
import { MIN_CALL_MS } from '@/app/lib/ai/structured'

const dir = join(process.cwd(), 'app/lib/hackathons/__fixtures__')
const fixture = (n: string) => readFileSync(join(dir, n), 'utf8')
const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>
const GUILD = '999999999999999999'
const CH = '111111111111111111'
const prod = { VERCEL_ENV: 'production', DISCORD_BOT_TOKEN: 'tok' }

const route = (url: string): Response => {
  if (url.endsWith('/robots.txt')) return new Response('', { status: 404 })
  if (url.includes('api.devfolio.co')) return new Response(fixture('devfolio.json'))
  if (url.includes('devpost.com/api/hackathons')) return new Response(fixture('devpost.json'))
  if (url.includes('ethglobal.com/events')) return new Response(fixture('ethglobal.html'))
  if (url.includes('t.me/s/')) return new Response(fixture('telegram-preview.html'))
  if (url.includes('discord.com/api/v10/guilds/')) return new Response(JSON.stringify([{ id: GUILD, permissions: '1024' }]))
  if (url.includes('/messages')) return new Response(JSON.stringify([{ id: '1580000000000000001', content: 'Join https://sample-chain-hack.devpost.com', author: { id: '42' } }]))
  if (url.includes('discord.com/api/v10/channels/')) return new Response(JSON.stringify({ id: CH, guild_id: GUILD, type: 0, permission_overwrites: [] }))
  return new Response('', { status: 404 })
}

const extractor = () =>
  vi.fn(async (i: { text: string; budgetMs?: number }) =>
    i.text.includes('Arena')
      ? { title: 'Example Agent Arena', url: 'https://dorahacks.io/hackathon/example-agent-arena', kind: 'HACKATHON' as const }
      : { title: `Hack ${i.text.length}`, url: i.text.includes('devpost') ? 'https://sample-chain-hack.devpost.com' : '', kind: 'HACKATHON' as const },
  )

beforeEach(() => {
  vi.clearAllMocks()
  clearRobotsCache()
  netDeps.lookup = async () => ['93.184.216.34']
  settingsState.set = new Set(SOURCE_NAMES.map((n) => `hackathons.source.${n}Enabled`))
  settingsState.values = {
    'hackathons.model': '', 'hackathons.maxNewCandidatesPerRun': 15, 'hackathons.watchChannelIds': [CH], 'hackathons.telegramChannels': ['examplewire'], 'hackathons.rssFeeds': [],
    ...Object.fromEntries(SOURCE_NAMES.map((n) => [`hackathons.source.${n}Enabled`, true])),
  }
  p.hackathonSourceState.findUnique.mockResolvedValue(null)
  p.hackathonSighting.findUnique.mockResolvedValue(null)
  p.hackathonSighting.create.mockResolvedValue({})
  p.hackathonSighting.upsert.mockResolvedValue({})
  p.hackathon.findUnique.mockResolvedValue(null)
  let n = 0
  p.hackathon.create.mockImplementation(async () => ({ id: `h${++n}` }))
  p.callRecording.findMany.mockResolvedValue([{ id: 'rec1', summary: 'We should enter the Sample Chain hackathon next month.', actionItems: [] }])
})

describe('the time budget of a real run', () => {
  for (const budgetMs of [50_000, 100_000]) {
    it(`all the sources get to ingest within a ${budgetMs / 1000} s budget`, async () => {
      const extract = extractor()
      const results = await runHackathonSources({ env: prod, fetchImpl: (async (u: string) => route(String(u))) as unknown as typeof fetch, extract: extract as never, budgetMs })
      expect(results.map((r) => r.key).sort()).toEqual([...SOURCE_NAMES].sort())
      for (const r of results) {
        expect(r.ok, `${r.key}: ${r.error ?? ''}`).toBe(true)
        expect(r.queued, `${r.key} queued`).toBeGreaterThan(0)
        expect(r.notes?.some((n) => /out of time/.test(n)), r.key).toBeFalsy()
      }
      // The model sources really called the model, each with a budget the call can keep to.
      expect(extract).toHaveBeenCalled()
      for (const [input] of extract.mock.calls) {
        expect(input.budgetMs).toBeGreaterThanOrEqual(MIN_MODEL_MS)
        expect(input.budgetMs).toBeLessThanOrEqual(MAX_MODEL_MS)
      }
    })
  }

  it('hands time a quick source did not use to the later ones (deadlines are shares of what is left)', async () => {
    const deadlines: Record<string, number> = {}
    const extract = vi.fn(async () => null)
    const started = Date.now()
    await runHackathonSources({
      env: prod,
      fetchImpl: (async (u: string) => {
        const url = String(u)
        if (url.includes('t.me/s/')) deadlines.sawTelegramAt = Date.now() - started
        return route(url)
      }) as unknown as typeof fetch,
      extract: extract as never,
      budgetMs: 40_000,
    })
    expect(deadlines.sawTelegramAt).toBeLessThan(5_000)
  })
})

describe('model calls', () => {
  const ctx = (msLeft: number): SourceCtx => ({ now: new Date(), dryRun: false, fetchImpl: vi.fn() as never, model: 'm', maxNew: 15, deadline: Date.now() + msLeft })

  it('the model budget leaves a margin before the deadline and never exceeds the cap', () => {
    expect(modelBudget(ctx(120_000))).toBe(MAX_MODEL_MS)
    const mid = modelBudget(ctx(30_000))!
    expect(mid).toBeGreaterThanOrEqual(26_000)
    expect(mid).toBeLessThan(30_000)
    expect(MIN_MODEL_MS).toBe(21_000) // generateStructured refuses under 20 s: a call needs one second more than its minimum
    expect(modelBudget(ctx(22_000))).toBeNull() // 22 s left minus the margin is under the minimum a call needs
    expect(modelBudget(ctx(0))).toBeNull()
  })

  it('skips the model (and says so) when there is not enough time, instead of starting a call that outlives the run', async () => {
    const extract = vi.fn()
    const result = emptyResult('x')
    const go = await ingestText({ ...ctx(15_000), extract: extract as never }, result, { text: 'hackathon', links: [], source: 'DISCORD', sourceRef: 'discord:1:2', excerpt: 'x' }, { n: 0 })
    expect(go).toBe(false)
    expect(extract).not.toHaveBeenCalled()
    expect(result.notes).toEqual(['stopped: out of time'])
  })

  it('remembers a prefilter match that is not a hackathon, so it is not sent to the model again; a model error is not remembered', async () => {
    const result = emptyResult('x')
    const input = { text: 'the hackathon of the week was fun', links: [], source: 'DISCORD' as const, sourceRef: 'discord:1:2', excerpt: 'x' }
    await ingestText({ ...ctx(60_000), extract: vi.fn(async () => null) as never }, result, input, { n: 0 })
    expect(p.hackathonSighting.upsert.mock.calls[0][0].create).toMatchObject({ source: 'DISCORD', sourceRef: 'discord:1:2', extracted: { noHackathon: true } })
    expect(p.hackathonSighting.upsert.mock.calls[0][0].create.hackathonId).toBeUndefined()
    p.hackathonSighting.upsert.mockClear()
    await ingestText({ ...ctx(60_000), extract: vi.fn(async () => 'error') as never }, result, { ...input, sourceRef: 'discord:1:3' }, { n: 0 })
    // Only a failure count is kept (the post is still to be retried), never a "no hackathon" marker.
    expect(p.hackathonSighting.upsert.mock.calls[0][0].create.extracted).toEqual({ errors: 1 })
    // A marked post is skipped without a model call next run.
    p.hackathonSighting.findUnique.mockResolvedValue({ id: 's' })
    const again = vi.fn()
    await ingestText({ ...ctx(60_000), extract: again as never }, result, input, { n: 0 })
    expect(again).not.toHaveBeenCalled()
  })

  it('a dry run writes no marker', async () => {
    await ingestText({ ...ctx(60_000), dryRun: true, extract: vi.fn(async () => null) as never }, emptyResult('x'), { text: 'hackathon', links: [], source: 'DISCORD', sourceRef: 'discord:1:4', excerpt: 'x' }, { n: 0 })
    expect(p.hackathonSighting.upsert).not.toHaveBeenCalled()
  })
})

describe('the model budget needs more than the minimum a call accepts', () => {
  it('a budget of exactly the structured-call minimum is refused; one second more is allowed', () => {
    const now = Date.now()
    const spy = vi.spyOn(Date, 'now').mockReturnValue(now)
    const at = (left: number): SourceCtx => ({ now: new Date(now), dryRun: false, fetchImpl: vi.fn() as never, model: 'm', maxNew: 15, deadline: now + left })
    expect(modelBudget(at(23_000))).toBeNull() // 20 000 after the 3 s margin: exactly MIN_CALL_MS
    expect(modelBudget(at(23_999))).toBeNull()
    expect(modelBudget(at(24_000))).toBe(21_000)
    expect(MIN_MODEL_MS).toBe(MIN_CALL_MS + 1_000)
    spy.mockRestore()
  })
})

describe('Telegram when the run stops early', () => {
  it('still advances the cursor past what it handled and leaves the rest for the next run', async () => {
    const calls: number[] = []
    // Two model-worthy posts (102, 103). The first extraction uses up the time, so the second is not attempted.
    const c: SourceCtx = { now: new Date(), dryRun: false, fetchImpl: (async (u: string) => route(String(u))) as never, model: 'm', maxNew: 15, deadline: Date.now() + 60_000 }
    const live: SourceCtx = { ...c }
    const extract = vi.fn(async () => {
      calls.push(1)
      live.deadline = Date.now() + 5_000 // from now on there is not enough time for another model call
      return { title: 'Example Agent Arena', url: 'https://dorahacks.io/hackathon/example-agent-arena', kind: 'HACKATHON' as const }
    })
    live.extract = extract as never
    const r = await runTelegramChannel(live, 'examplewire', [])
    expect(calls).toHaveLength(1)
    expect(r.queued).toBe(1)
    expect(r.notes).toContain('stopped: out of time')
    const saved = p.hackathonSourceState.upsert.mock.calls.at(-1)![0].update
    // 101 (a grant, not a match) and 102 (queued) are done; 103 is the first one left.
    expect(saved.cursor).toBe('102')
    expect(saved.cursor).not.toBe('0')
  })

  it('advances past plain posts even when it stops at the very first model-worthy one', async () => {
    const c: SourceCtx = { now: new Date(), dryRun: false, fetchImpl: (async (u: string) => route(String(u))) as never, model: 'm', maxNew: 15, deadline: Date.now() + 5_000 }
    const extract = vi.fn()
    await runTelegramChannel({ ...c, extract: extract as never }, 'examplewire', [])
    expect(extract).not.toHaveBeenCalled()
    expect(p.hackathonSourceState.upsert.mock.calls.at(-1)![0].update.cursor).toBe('101')
  })
})
