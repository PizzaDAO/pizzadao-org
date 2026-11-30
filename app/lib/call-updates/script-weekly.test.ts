import { describe, expect, it, vi } from 'vitest'
import type { CrewOption } from '@/app/lib/crew-mappings'
import { EMPTY_POST_FILTER, type PostFilter } from '@/app/lib/calls/post-filters'
import { buildUpdatesScript, seededRandom, type LastCallData, type UpdatesDeps, type UpdatesSettings } from './script'
import type { WeekCall } from './crew-calls'

const NOW = new Date('2026-11-29T20:00:00Z')
const DAY = 86_400_000
const crew = (id: string, label: string): CrewOption => ({ id, label, turtles: [] })
const CREWS = [crew('ops', 'Ops Crew'), crew('art', 'Art Crew'), crew('community_call', 'Community Call')]

const settings: UpdatesSettings = {
  maxSeconds: 90,
  sections: ['last-call', 'task-changes'],
  intro: 'Automated call updates for the {crew} call.',
  outro: "That's the update.",
  announcements: '',
  itemChars: 110,
  weeklyCrews: ['community_call'],
}

const last = (over: Partial<LastCallData> = {}): LastCallData => ({
  items: [{ text: 'Book the venue', owner: 'Sam' }],
  startedAt: new Date(NOW.getTime() - 14 * DAY),
  redactionsStale: false,
  redactedNames: [],
  ...over,
})

const week = (over: Partial<WeekCall> = {}): WeekCall => ({
  id: 'c1',
  source: 'DISCORD',
  crewId: 'ops',
  crewLabel: 'Ops Crew',
  eventName: null,
  title: 'Venue and budget',
  summary: null,
  actionItems: [{ text: 'a', done: true }, { text: 'b' }, { text: 'c' }],
  chapters: null,
  publishedAt: null,
  startedAt: new Date(NOW.getTime() - 2 * DAY),
  ...over,
})

function deps(over: Partial<UpdatesDeps> = {}): UpdatesDeps {
  return {
    loadFilter: async () => EMPTY_POST_FILTER,
    crews: async () => CREWS,
    lastCall: async () => last(),
    taskChanges: async () => ({ done: ['Ship the logo'], created: [] }),
    openTasks: async () => ({ tasks: [], error: false }),
    upcomingEvents: async () => [],
    now: () => NOW,
    dayLabel: () => 'on Friday',
    ...over,
  }
}

describe('last call is the call that actually happened last', () => {
  it('newest call published: wording unchanged (golden)', async () => {
    const r = await buildUpdatesScript('ops', settings, deps({ newestCall: async () => ({ startedAt: last().startedAt, status: 'PUBLISHED' }) }))
    expect(r.kind === 'script' && r.text).toBe(
      "Automated call updates for the Ops Crew call.\n\nFrom last call, 1 action item is still open. Still open: Book the venue, with Sam.\n\nSince the last call, 1 task was completed. Completed: Ship the logo.\n\nThat's the update.",
    )
  })

  it('no newestCall dependency behaves as before', async () => {
    const a = await buildUpdatesScript('ops', settings, deps())
    const b = await buildUpdatesScript('ops', settings, deps({ newestCall: async () => ({ startedAt: last().startedAt, status: 'PUBLISHED' }) }))
    expect(a.kind === 'script' && a.text).toBe(b.kind === 'script' && b.text)
  })

  it('a newer call in review: last call is not read or mentioned, task window starts at the newer call', async () => {
    const taskChanges = vi.fn(async () => ({ done: ['Ship the logo'], created: [] }))
    const newer = new Date(NOW.getTime() - 7 * DAY)
    const r = await buildUpdatesScript('ops', settings, deps({ newestCall: async () => ({ startedAt: newer, status: 'IN_REVIEW' }), taskChanges }))
    expect(r.kind).toBe('script')
    if (r.kind !== 'script') return
    expect(r.text).not.toContain('From last call')
    expect(r.text).not.toContain('Book the venue')
    expect(r.text).not.toMatch(/review/i)
    expect(taskChanges).toHaveBeenCalledWith('ops', newer)
  })

  it('an unpublished newer call is treated the same whatever its status (held reads as in review)', async () => {
    for (const status of ['IN_REVIEW', 'PROCESSING', 'RECORDED']) {
      const r = await buildUpdatesScript('ops', settings, deps({ newestCall: async () => ({ startedAt: new Date(NOW.getTime() - 7 * DAY), status }) }))
      expect(r.kind === 'script' && r.text).not.toContain('From last call')
    }
  })

  it('the task window never reaches back more than 14 days', async () => {
    const taskChanges = vi.fn(async () => ({ done: [], created: ['x'] }))
    await buildUpdatesScript('ops', settings, deps({ lastCall: async () => last({ startedAt: new Date(NOW.getTime() - 30 * DAY) }), taskChanges }))
    expect(taskChanges).toHaveBeenCalledWith('ops', new Date(NOW.getTime() - 14 * DAY))
  })

  it('a published call older than the cap is skipped', async () => {
    const r = await buildUpdatesScript('ops', { ...settings, lastCallMaxAgeDays: 7 }, deps())
    expect(r.kind === 'script' && r.text).not.toContain('From last call')
    const ok = await buildUpdatesScript('ops', { ...settings, lastCallMaxAgeDays: 21 }, deps())
    expect(ok.kind === 'script' && ok.text).toContain('From last call')
  })

  it('only a rejected newer call: it is not even asked about (the dependency ignores rejected rows)', async () => {
    const r = await buildUpdatesScript('ops', settings, deps({ newestCall: async () => ({ startedAt: last().startedAt, status: 'PUBLISHED' }) }))
    expect(r.kind === 'script' && r.text).toContain('From last call')
  })
})

describe('crew-calls section', () => {
  const s = { ...settings, sections: ['crew-calls' as const] }
  const wk = (rows: WeekCall[], importedOk = false) => async () => ({ rows, importedOk })

  it('speaks one line per other crew, oldest first, on the Community Call only', async () => {
    const rows = [week({ crewId: 'art', crewLabel: 'Art Crew', title: 'Poster ideas', startedAt: new Date(NOW.getTime() - DAY) }), week(), week({ crewId: 'community_call', crewLabel: 'Community Call', title: 'Own call' })]
    const r = await buildUpdatesScript('community_call', s, deps({ weekCrewCalls: wk(rows) }))
    expect(r.kind === 'script' && r.text).toContain("Here's what the crews did this week. Ops Crew met on")
    expect(r.kind === 'script' && r.text).toMatch(/Ops Crew met on \w+: Venue and budget\. Art Crew met on \w+: Poster ideas\./)
    expect(r.kind === 'script' && r.text).not.toContain('Own call')
    expect(r.kind === 'script' && r.text).not.toMatch(/action item/)
    // another crew never gets it
    const other = await buildUpdatesScript('ops', s, deps({ weekCrewCalls: wk(rows) }))
    expect(other.kind).toBe('none')
  })

  it('is absent when not listed in the sections', async () => {
    const r = await buildUpdatesScript('community_call', { ...settings, sections: ['last-call'] }, deps({ weekCrewCalls: wk([week()]) }))
    expect(r.kind === 'script' && r.text).not.toContain('crews did this week')
  })

  it('counts only when asked, and never names owners', async () => {
    const rows = [week({ actionItems: [{ text: 'a', owner: 'Pat', done: true }, { text: 'b', owner: 'Sam' }] })]
    const r = await buildUpdatesScript('community_call', { ...s, crewCallsCounts: true }, deps({ weekCrewCalls: wk(rows) }))
    expect(r.kind === 'script' && r.text).toContain('2 action items, 1 done.')
    expect(r.kind === 'script' && r.text).not.toMatch(/Pat|Sam/)
  })

  it('pending line only when asked, and it names no crew', async () => {
    const weekPendingCalls = vi.fn(async () => 2)
    const off = await buildUpdatesScript('community_call', s, deps({ weekCrewCalls: wk([week()]), weekPendingCalls }))
    expect(off.kind === 'script' && off.text).not.toContain('being reviewed')
    const on = await buildUpdatesScript('community_call', { ...s, crewCallsPending: true }, deps({ weekCrewCalls: wk([week()]), weekPendingCalls }))
    expect(on.kind === 'script' && on.text).toContain('Two more crew calls are still being reviewed.')
    expect(weekPendingCalls).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'community_call')
  })

  it('excluded crews and blocked titles are filtered', async () => {
    const filter: PostFilter = { ...EMPTY_POST_FILTER, excludedCrewIds: ['art'], blockedTerms: ['secret'] }
    const rows = [week({ crewId: 'art', crewLabel: 'Art Crew' }), week({ title: 'The secret plan', summary: null })]
    const r = await buildUpdatesScript('community_call', s, deps({ loadFilter: async () => filter, weekCrewCalls: wk(rows) }))
    expect(r.kind === 'script' && r.text).not.toContain('Art Crew met')
    expect(r.kind === 'script' && r.text).not.toContain('secret')
    expect(r.kind === 'script' && r.text).toMatch(/Ops Crew met on \w+\./)
  })

  it('is trimmed to two crew lines before any whole section is dropped', async () => {
    const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot']
    const rows = names.map((n, i) => week({ id: n, crewId: n.toLowerCase(), crewLabel: `${n} Crew`, title: `${n} topic words that make this line fairly long indeed`, startedAt: new Date(NOW.getTime() - (6 - i) * 3_600_000) }))
    const base = { ...s, sections: ['last-call' as const, 'crew-calls' as const] }
    const full = await buildUpdatesScript('community_call', { ...base, maxSeconds: 180 }, deps({ weekCrewCalls: wk(rows) }))
    expect(full.kind === 'script' && full.text).toContain('Foxtrot Crew met')
    const tight = await buildUpdatesScript('community_call', { ...base, maxSeconds: 30 }, deps({ weekCrewCalls: wk(rows) }))
    expect(tight.kind).toBe('script')
    if (tight.kind !== 'script') return
    expect(tight.text).toContain('Alpha Crew met')
    expect(tight.text).toContain('Bravo Crew met')
    expect(tight.text).not.toContain('Charlie Crew met')
    expect(tight.dropped).not.toContain('crew-calls')
  })
})

describe('schedule section', () => {
  const s = { ...settings, sections: ['schedule' as const] }
  const events = [
    { crewId: 'art', crewLabel: 'Art Crew', startsAt: new Date(NOW.getTime() + 2 * DAY) },
    { crewId: 'ops', crewLabel: 'Ops Crew', startsAt: new Date(NOW.getTime() + DAY) },
    { crewId: 'community_call', crewLabel: 'Community Call', startsAt: new Date(NOW.getTime() + 7 * DAY - 1000) },
  ]

  it('ends the updates with this week\'s calls, soonest first, minus the current crew', async () => {
    const r = await buildUpdatesScript('community_call', { ...s, sections: ['last-call', 'schedule'] }, deps({ weekSchedule: async () => events }))
    expect(r.kind === 'script' && r.text).toContain('Crew calls this week: Ops Crew on Friday, Art Crew on Friday.')
    expect(r.kind === 'script' && r.text.split('\n\n').slice(-2)[0]).toContain('Crew calls this week')
  })

  it('skips excluded crews and stays off for crews not listed', async () => {
    const filter: PostFilter = { ...EMPTY_POST_FILTER, excludedCrewIds: ['art'] }
    const r = await buildUpdatesScript('community_call', s, deps({ loadFilter: async () => filter, weekSchedule: async () => events }))
    expect(r.kind === 'script' && r.text).not.toContain('Art Crew')
    const other = await buildUpdatesScript('ops', s, deps({ weekSchedule: async () => events }))
    expect(other.kind).toBe('none')
  })
})

describe('seeded lead-ins', () => {
  const lead = { ...settings, sections: ['last-call' as const, 'task-changes' as const], leadIns: ['Dude, check it out:', 'Gnarly news, dudes:', 'Okay dudes,'], leadInChance: 100 }

  it('same seed gives the same text and hash; no seed keeps Math.random', async () => {
    const a = await buildUpdatesScript('ops', lead, deps(), { seed: 'ops:2026-11-29' })
    const b = await buildUpdatesScript('ops', lead, deps(), { seed: 'ops:2026-11-29' })
    expect(a.kind === 'script' && b.kind === 'script' && a.hash === b.hash && a.text === b.text).toBe(true)
    const spy = vi.spyOn(Math, 'random').mockReturnValue(0)
    await buildUpdatesScript('ops', lead, deps())
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('seededRandom is stable and in [0, 1)', () => {
    const r1 = seededRandom('x')
    const r2 = seededRandom('x')
    const xs = [r1(), r1(), r1()]
    expect(xs).toEqual([r2(), r2(), r2()])
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true)
    expect(seededRandom('y')()).not.toBe(xs[0])
  })
})
