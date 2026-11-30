// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { prepareUpcomingUpdates, type PrepDeps } from './prepare'
import type { Settings } from '@/app/lib/settings'
import type { ScriptResult } from './script'

const NOW = new Date('2026-11-29T23:30:00Z')
const SCRIPT: ScriptResult = {
  kind: 'script', crewId: 'ops', crewLabel: 'Ops', hash: 'h1', estSeconds: 10, dropped: [], text: 'x',
  sections: [{ key: 'intro', lines: ['Hi'] }, { key: 'outro', lines: ['Bye'] }],
}
const ev = (id: string, startsAt: Date) => ({ id, name: id, channelId: 'c', status: 1, startsAt })

function settingsWith(values: Record<string, unknown>): Settings {
  return { get: (k: string) => (k in values ? values[k] : k === 'calls.updatesPrepLeadMinutes' ? 60 : k === 'calls.updatesVoice' ? 'ash' : ''), isSet: (k: string) => k in values, readFailed: false, invalidKeys: [] } as unknown as Settings
}
const ON = { 'calls.updatesPrepEnabled': true, 'calls.updatesEnabled': true }

function deps(over: Partial<PrepDeps> = {}): PrepDeps {
  return {
    settings: async () => settingsWith(ON),
    env: { VERCEL_ENV: 'production' },
    now: () => NOW,
    events: vi.fn(async () => [ev('e1', new Date('2026-11-30T00:15:00Z'))]),
    resolveCrew: async () => 'ops',
    build: vi.fn(async () => SCRIPT),
    inspect: vi.fn(async () => ({ ready: 0, total: 2 })),
    render: vi.fn(async () => ({ clips: [], generated: 2, cached: 0 })),
    ...over,
  }
}

describe('prepareUpcomingUpdates', () => {
  it('renders the script into the call start day (UTC), seeded like the live run', async () => {
    const d = deps()
    const r = await prepareUpcomingUpdates(d)
    expect(r.outcomes).toEqual([{ status: 'prepared', crewId: 'ops', hash: 'h1', sections: 2, generated: 2, cached: 0 }])
    expect(d.build).toHaveBeenCalledWith('ops', expect.anything(), { seed: 'ops:2026-11-30' })
    expect(d.render).toHaveBeenCalledWith([{ label: 'intro', text: 'Hi' }, { label: 'outro', text: 'Bye' }], expect.anything(), { day: '2026-11-30' })
  })

  it('does nothing when the setting is off, updates are off, or on a preview deploy', async () => {
    for (const d of [deps({ settings: async () => settingsWith({ 'calls.updatesEnabled': true }) }), deps({ settings: async () => settingsWith({ 'calls.updatesPrepEnabled': true }) })]) {
      expect((await prepareUpcomingUpdates(d)).status).toBe('disabled')
      expect(d.render).not.toHaveBeenCalled()
    }
    const p = deps({ env: { VERCEL_ENV: 'preview', CALL_UPDATES_PREP_ENABLED: 'on', CALL_UPDATES_ENABLED: 'on' } })
    expect((await prepareUpcomingUpdates(p)).status).toBe('preview')
    expect(p.events).not.toHaveBeenCalled()
    expect(p.render).not.toHaveBeenCalled()
  })

  it('skips a crew with no script (excluded, empty) without rendering', async () => {
    const d = deps({ build: vi.fn(async () => ({ kind: 'none' as const, reason: 'excluded' as const })) })
    expect((await prepareUpcomingUpdates(d)).outcomes).toEqual([{ status: 'skipped', crewId: 'ops', reason: 'excluded' }])
    expect(d.render).not.toHaveBeenCalled()
  })

  it('an unchanged script is all cache hits: nothing is generated', async () => {
    const d = deps({ render: vi.fn(async () => ({ clips: [], generated: 0, cached: 2 })) })
    const r = await prepareUpcomingUpdates(d)
    expect(r.outcomes[0]).toMatchObject({ status: 'prepared', generated: 0, cached: 2 })
  })

  it('skips crews whose clips are all cached without counting them, so a third call still gets prepared', async () => {
    const d = deps({
      events: vi.fn(async () => [ev('a', new Date('2026-11-30T00:10:00Z')), ev('b', new Date('2026-11-30T00:20:00Z')), ev('c', new Date('2026-11-30T00:30:00Z'))]),
      resolveCrew: async (e) => e.id,
      inspect: vi.fn(async (_s, _v, _o) => ({ ready: 2, total: 2 })).mockResolvedValueOnce({ ready: 2, total: 2 }).mockResolvedValue({ ready: 0, total: 2 }),
    })
    const r = await prepareUpcomingUpdates(d)
    expect(r.outcomes.map((o) => `${o.crewId}:${o.status}`)).toEqual(['a:skipped', 'b:prepared', 'c:prepared'])
    expect(d.render).toHaveBeenCalledTimes(2)
  })

  it('resolves and dedupes before the cap: a crew with two events in the window does not use two slots', async () => {
    const d = deps({
      events: vi.fn(async () => [ev('a1', new Date('2026-11-30T00:10:00Z')), ev('a2', new Date('2026-11-30T00:12:00Z')), ev('b', new Date('2026-11-30T00:20:00Z')), ev('c', new Date('2026-11-30T00:30:00Z'))]),
      resolveCrew: async (e) => e.id.replace(/\d$/, ''),
    })
    const r = await prepareUpcomingUpdates(d)
    expect(r.outcomes.map((o) => o.crewId)).toEqual(['a', 'b'])
    expect(d.render).toHaveBeenCalledTimes(2)
  })

  it('one failure does not stop the next crew, and at most 2 crews are rendered per run', async () => {
    let n = 0
    const d = deps({
      events: vi.fn(async () => [ev('a', new Date('2026-11-30T00:10:00Z')), ev('b', new Date('2026-11-30T00:20:00Z')), ev('c', new Date('2026-11-30T00:30:00Z'))]),
      resolveCrew: async (e) => e.id,
      render: vi.fn(async () => {
        if (n++ === 0) throw new Error('tts down')
        return { clips: [], generated: 1, cached: 0 }
      }),
    })
    const r = await prepareUpcomingUpdates(d)
    expect(r.outcomes.map((o) => o.status)).toEqual(['failed', 'prepared'])
  })
})
