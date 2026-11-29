import { describe, expect, it } from 'vitest'
import { EMPTY_POST_FILTER } from '@/app/lib/calls/post-filters'
import { crewCallLines, inWeekWindow, MAX_CREW_CALLS, parseCrewList, pendingLine, WEEK_MS, type WeekCall } from './crew-calls'
import { speakable } from './script'

const NOW = new Date('2026-11-29T20:00:00Z')
const base: Omit<WeekCall, 'id'> = {
  source: 'DISCORD', crewId: 'ops', crewLabel: 'Ops Crew', eventName: null, title: 'Venue', summary: null, actionItems: null, chapters: null, publishedAt: null,
  startedAt: new Date(NOW.getTime() - 3_600_000),
}
const row = (id: string, over: Partial<WeekCall> = {}): WeekCall => ({ ...base, id, ...over })
const opts = { filter: EMPTY_POST_FILTER, importedOk: false, ownCrewId: 'community_call', now: NOW, counts: false, say: (s: string | null | undefined) => speakable(s, 110), weekday: () => 'Tuesday' }

describe('inWeekWindow', () => {
  it('includes exactly 7 days back and excludes now and the future', () => {
    expect(inWeekWindow(new Date(NOW.getTime() - WEEK_MS), NOW)).toBe(true)
    expect(inWeekWindow(new Date(NOW.getTime() - WEEK_MS - 1), NOW)).toBe(false)
    expect(inWeekWindow(NOW, NOW)).toBe(false)
  })
})

describe('crewCallLines', () => {
  it('uses the title; falls back to a summary sentence; then to just the weekday', () => {
    expect(crewCallLines([row('a')], opts)).toEqual(['Ops Crew met on Tuesday: Venue.'])
    const summary = 'The crew planned the spring flyer run. They agreed on a budget today. Printing starts soon.'
    expect(crewCallLines([row('a', { title: null, summary })], opts)[0]).toMatch(/^Ops Crew met on Tuesday: The crew planned the spring flyer run\.$/)
    expect(crewCallLines([row('a', { title: null, summary: null })], opts)).toEqual(['Ops Crew met on Tuesday.'])
    const blocked = { ...EMPTY_POST_FILTER, blockedTerms: ['venue'] }
    expect(crewCallLines([row('a')], { ...opts, filter: blocked })).toEqual(['Ops Crew met on Tuesday.'])
  })

  it('drops excluded crews, blocked labels, stale redactions and imported calls (unless allowed)', () => {
    const f = { ...EMPTY_POST_FILTER, excludedCrewIds: ['ops'] }
    expect(crewCallLines([row('a')], { ...opts, filter: f })).toEqual([])
    expect(crewCallLines([row('a', { crewLabel: 'Secret Crew' })], { ...opts, filter: { ...EMPTY_POST_FILTER, blockedTerms: ['secret'] } })).toEqual([])
    const stale = row('a', { redactionsUpdatedAt: new Date(NOW.getTime() - 1000), summaryGeneratedAt: new Date(NOW.getTime() - 5000) })
    expect(crewCallLines([stale], opts)).toEqual([])
    const imported = row('a', { source: 'IMPORT' })
    expect(crewCallLines([imported], opts)).toEqual([])
    expect(crewCallLines([imported], { ...opts, importedOk: true })).toHaveLength(1)
  })

  it('leaves out the own crew, and calls outside the week', () => {
    expect(crewCallLines([row('a', { crewId: 'community_call', crewLabel: 'Community Call' })], opts)).toEqual([])
    expect(crewCallLines([row('a', { startedAt: new Date(NOW.getTime() - WEEK_MS - 1) })], opts)).toEqual([])
  })

  it('one line per crew, with "met again", counts and a cap', () => {
    const two = [row('a'), row('b', { startedAt: new Date(NOW.getTime() - 86_400_000) })]
    expect(crewCallLines(two, opts)).toHaveLength(1)
    expect(crewCallLines(two, opts)[0]).toContain('They met again later in the week.')
    const counted = row('a', { actionItems: [{ text: 'x', done: true }, { text: 'y' }] })
    expect(crewCallLines([counted], { ...opts, counts: true })[0]).toContain('2 action items, 1 done.')
    const many = Array.from({ length: 9 }, (_, i) => row(`r${i}`, { crewId: `c${i}`, crewLabel: `Crew ${i}`, startedAt: new Date(NOW.getTime() - (i + 1) * 3_600_000) }))
    const lines = crewCallLines(many, opts)
    expect(lines).toHaveLength(MAX_CREW_CALLS)
    expect(lines[0]).toContain('Crew 8') // oldest first
  })
})

describe('helpers', () => {
  it('pendingLine names no crew', () => {
    expect(pendingLine(0)).toBe('')
    expect(pendingLine(1)).toBe('One more crew call is still being reviewed.')
    expect(pendingLine(2)).toBe('Two more crew calls are still being reviewed.')
    expect(pendingLine(12)).toBe('12 more crew calls are still being reviewed.')
  })
  it('parseCrewList', () => {
    expect(parseCrewList('Community Call, ops\nArt')).toEqual(['community_call', 'ops', 'art'])
  })
})
