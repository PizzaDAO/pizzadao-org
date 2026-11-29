import { describe, expect, it } from 'vitest'
import { EMPTY_POST_FILTER } from '@/app/lib/calls/post-filters'
import { safeCalendarUrl, scheduleChatText, scheduleEntries, scheduleSpoken, MAX_SCHEDULE_CALLS, SCHEDULE_HORIZON_MS } from './schedule'

const NOW = new Date('2026-11-29T20:00:00Z')
const ev = (id: string, label: string, ms: number) => ({ crewId: id, crewLabel: label, startsAt: new Date(NOW.getTime() + ms) })

describe('scheduleEntries', () => {
  it('keeps the next 7 days, soonest first, minus own crew, excluded crews and blocked labels', () => {
    const events = [ev('b', 'B Crew', 2 * 86_400_000), ev('a', 'A Crew', 86_400_000), ev('own', 'Own', 1000), ev('past', 'Past', -1000), ev('far', 'Far', SCHEDULE_HORIZON_MS + 1), ev('x', 'X Crew', 1000), ev('s', 'Secret', 1000)]
    const filter = { ...EMPTY_POST_FILTER, excludedCrewIds: ['x'], blockedTerms: ['secret'] }
    expect(scheduleEntries(events, { filter, now: NOW, ownCrewId: 'own' }).map((e) => e.crewId)).toEqual(['a', 'b'])
  })
  it('caps the list', () => {
    const many = Array.from({ length: 12 }, (_, i) => ev(`c${i}`, `C${i}`, (i + 1) * 3_600_000))
    expect(scheduleEntries(many, { filter: EMPTY_POST_FILTER, now: NOW })).toHaveLength(MAX_SCHEDULE_CALLS)
  })
})

describe('scheduleSpoken / scheduleChatText', () => {
  const entries = [ev('a', 'A Crew', 86_400_000), ev('b', 'B *Crew* <@123>', 2 * 86_400_000)]
  it('speaks one line', () => {
    expect(scheduleSpoken(entries, { now: NOW, say: (s) => s.replace(/[*<>@\d]/g, '').trim(), dayLabel: () => 'tomorrow' })).toEqual(['Crew calls this week: A Crew tomorrow, B Crew tomorrow.'])
    expect(scheduleSpoken([], { now: NOW, say: (s) => s, dayLabel: () => 'x' })).toEqual([])
  })
  it('posts timestamps, no mentions or markdown, and the calendar link only on our hosts', () => {
    const text = scheduleChatText(entries, 'https://calendar.pizzadao.xyz')!
    expect(text).toContain('• A Crew: <t:')
    expect(text).not.toContain('<@')
    expect(text).not.toContain('*Crew*')
    expect(text.endsWith('Calendar: https://calendar.pizzadao.xyz/')).toBe(true)
    expect(scheduleChatText(entries, 'https://evil.example/x')).not.toContain('Calendar')
    expect(scheduleChatText([], 'https://calendar.pizzadao.xyz')).toBeNull()
  })
  it('safeCalendarUrl', () => {
    expect(safeCalendarUrl('http://calendar.pizzadao.xyz')).toBeNull()
    expect(safeCalendarUrl('https://user:pw@pizzadao.org')).toBeNull()
    expect(safeCalendarUrl('https://notpizzadao.org')).toBeNull()
    expect(safeCalendarUrl('https://pizzadao.org/x')).toBe('https://pizzadao.org/x')
  })
})
