// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/app/lib/db')
const settingsState = vi.hoisted(() => ({ values: {} as Record<string, unknown>, set: new Set<string>(), readFailed: false }))
vi.mock('@/app/lib/settings', () => ({
  loadSettings: vi.fn(async () => ({
    readFailed: settingsState.readFailed,
    invalidKeys: [],
    isSet: (k: string) => settingsState.set.has(k),
    get: (k: string) => settingsState.values[k],
  })),
}))
vi.mock('@/app/lib/calls/summarize', () => ({ summaryModel: () => 'default/model' }))
const src = vi.hoisted(() => ({ discord: vi.fn(), calls: vi.fn(), ethglobal: vi.fn(), devfolio: vi.fn(), devpost: vi.fn(), tg: vi.fn() }))
vi.mock('./discord', () => ({ runDiscordSource: src.discord }))
vi.mock('./calls', () => ({ runCallsSource: src.calls }))
vi.mock('./ethglobal', () => ({ runEthglobalSource: src.ethglobal }))
vi.mock('./devfolio', () => ({ runDevfolioSource: src.devfolio }))
vi.mock('./devpost', () => ({ runDevpostSource: src.devpost }))
vi.mock('./telegram-preview', () => ({ runTelegramChannel: src.tg }))

import { runHackathonSources } from './run'

const ok = (key: string) => ({ key, ok: true, seen: 1, matched: 0, queued: 0, attached: 0, skipped: 0 })
const prod = { VERCEL_ENV: 'production', DISCORD_BOT_TOKEN: 't' }

beforeEach(() => {
  vi.clearAllMocks()
  settingsState.readFailed = false
  settingsState.set = new Set()
  settingsState.values = {
    'hackathons.source.discordEnabled': false, 'hackathons.source.callsEnabled': false, 'hackathons.source.telegramEnabled': false,
    'hackathons.source.ethglobalEnabled': false, 'hackathons.source.devfolioEnabled': false,
    'hackathons.source.devpostEnabled': false,
    'hackathons.model': '', 'hackathons.maxNewCandidatesPerRun': 15, 'hackathons.watchChannelIds': ['123456789012345678'],
    'hackathons.telegramChannels': ['cryptograntwire', 'otherchannel'], 'hackathons.rssFeeds': ['https://f.example/feed'],
  }
  for (const [k, f] of Object.entries(src)) f.mockImplementation(async () => ok(k))
})

const turnOn = (...names: string[]) => names.forEach((n) => { settingsState.values[`hackathons.source.${n}Enabled`] = true; settingsState.set.add(`hackathons.source.${n}Enabled`) })

describe('runHackathonSources', () => {
  it('runs nothing while every switch is off', async () => {
    expect(await runHackathonSources({ env: prod })).toEqual([])
    for (const f of Object.values(src)) expect(f).not.toHaveBeenCalled()
  })

  it('runs only the sources that are switched on (production writes)', async () => {
    turnOn('devfolio', 'discord')
    const r = await runHackathonSources({ env: prod })
    expect(r.map((x) => x.key).sort()).toEqual(['devfolio', 'discord'])
    expect(src.devfolio.mock.calls[0][0]).toMatchObject({ dryRun: false, model: 'default/model', maxNew: 15 })
    expect(src.discord.mock.calls[0][1]).toEqual(['123456789012345678'])
    expect(src.calls).not.toHaveBeenCalled()
  })

  it('one failing source never blocks the others', async () => {
    turnOn('devfolio', 'ethglobal', 'calls')
    src.ethglobal.mockRejectedValue(new Error('boom'))
    const r = await runHackathonSources({ env: prod })
    expect(r.find((x) => x.key === 'ethglobal')).toMatchObject({ ok: false, error: 'boom' })
    expect(r.find((x) => x.key === 'devfolio')?.ok).toBe(true)
    expect(r.find((x) => x.key === 'calls')?.ok).toBe(true)
  })

  it('anywhere but production a run is a dry run, even with the switch on', async () => {
    turnOn('devfolio')
    // On a preview the saved switch is ignored: only the env var turns a source on.
    expect(await runHackathonSources({ env: { VERCEL_ENV: 'preview' } })).toEqual([])
    await runHackathonSources({ env: { VERCEL_ENV: 'preview', HACKATHON_SOURCE_DEVFOLIO_ENABLED: '1' } })
    expect(src.devfolio.mock.calls[0][0].dryRun).toBe(true)
  })

  it('runs the Devpost source when its switch is on', async () => {
    turnOn('devpost')
    const r = await runHackathonSources({ env: prod })
    expect(r.map((x) => x.key).sort()).toEqual(['devpost'])
    expect(src.devpost).toHaveBeenCalledTimes(1)
  })

  it('force (admin run now) runs a switched-off source, but only as a dry run in every environment', async () => {
    await runHackathonSources({ env: prod, force: true, dryRun: true, only: ['devfolio'] })
    expect(src.devfolio.mock.calls[0][0].dryRun).toBe(true)
  })

  it('the env kill switch beats the saved switch', async () => {
    turnOn('devfolio')
    expect(await runHackathonSources({ env: { ...prod, HACKATHON_SOURCE_DEVFOLIO_ENABLED: 'off' } })).toEqual([])
  })

  it('runs each configured Telegram channel with the RSS fallback feeds, and merges the results', async () => {
    turnOn('telegram')
    src.tg.mockResolvedValueOnce({ ...ok('a'), queued: 2 }).mockResolvedValueOnce({ ...ok('b'), ok: false, error: 'preview: x' })
    const r = await runHackathonSources({ env: prod })
    expect(src.tg.mock.calls.map((c) => c[1])).toEqual(['cryptograntwire', 'otherchannel'])
    expect(src.tg.mock.calls[0][2]).toEqual(['https://f.example/feed'])
    expect(r[0]).toMatchObject({ key: 'telegram', ok: false, queued: 2, error: 'preview: x' })
  })

  it('reads nothing when the settings cannot be read', async () => {
    turnOn('devfolio')
    settingsState.readFailed = true
    expect(await runHackathonSources({ env: prod })).toEqual([])
  })
})
