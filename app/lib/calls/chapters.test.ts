import { describe, expect, it } from 'vitest'
import { describeChapters, isLiveCard, normalizeChapters, parseClockToMs } from './chapters'

describe('parseClockToMs', () => {
  it('parses mm:ss and h:mm:ss', () => {
    expect(parseClockToMs('14:38')).toBe(878_000)
    expect(parseClockToMs('4:00')).toBe(240_000)
    expect(parseClockToMs('00:00')).toBe(0)
    expect(parseClockToMs('1:02:03')).toBe(3_723_000)
    expect(parseClockToMs(' [01:05:00] ')).toBe(3_900_000)
  })
  it('rejects non-clocks', () => {
    for (const v of ['', 'abc', '14', '14:75', '1:75:00', '1:2:3:4', null, undefined, 878000]) expect(parseClockToMs(v)).toBeNull()
  })
})

describe('normalizeChapters', () => {
  const dur = 3_600_000
  it('converts, sorts and keeps the stored shape', () => {
    expect(normalizeChapters([{ start: '14:38', title: 'B' }, { start: '0:00', title: 'A' }, { start: '1:00:00', title: 'C' }], dur)).toEqual([
      { startMs: 0, title: 'A' },
      { startMs: 878_000, title: 'B' },
      { startMs: 3_600_000, title: 'C' },
    ])
  })
  it('drops chapters past the end of the call', () => {
    expect(normalizeChapters([{ start: '10:00', title: 'ok' }, { start: '1:00:01', title: 'late' }], dur).map((c) => c.title)).toEqual(['ok'])
  })
  it('drops duplicate start times, keeping the first', () => {
    expect(normalizeChapters([{ start: '5:00', title: 'first' }, { start: '05:00', title: 'second' }], dur)).toEqual([{ startMs: 300_000, title: 'first' }])
  })
  it('drops numeric starts (the model must send clock strings)', () => {
    expect(normalizeChapters([{ start: 120_000, title: 'a' }, { startMs: 5, title: 'b' }], dur)).toEqual([])
  })
  it('drops unreadable or untitled entries and tolerates junk', () => {
    expect(normalizeChapters([{ start: 'soon', title: 'x' }, { start: '1:00', title: ' ' }, null, 5], dur)).toEqual([])
    expect(normalizeChapters(undefined, dur)).toEqual([])
  })
  it('has no upper bound when the duration is unknown', () => {
    expect(normalizeChapters([{ start: '9:59:59', title: 'x' }], null)).toHaveLength(1)
    expect(normalizeChapters([{ start: '9:59:59', title: 'x' }], 0)).toHaveLength(1)
  })
})

describe('isLiveCard', () => {
  const now = Date.parse('2026-12-10T00:00:00Z')
  it('is false without a posted card', () => {
    expect(isLiveCard(null, now)).toBe(false)
    expect(isLiveCard({ messageId: null, resolvedAt: null }, now)).toBe(false)
  })
  it('is true when unresolved or resolved within 3 days', () => {
    expect(isLiveCard({ messageId: 'm', resolvedAt: null }, now)).toBe(true)
    expect(isLiveCard({ messageId: 'm', resolvedAt: new Date(now - 86_400_000) }, now)).toBe(true)
  })
  it('is false once resolved longer than 3 days ago', () => {
    expect(isLiveCard({ messageId: 'm', resolvedAt: new Date(now - 4 * 86_400_000) }, now)).toBe(false)
  })
})

describe('describeChapters', () => {
  it('shows count, first and last start only', () => {
    expect(describeChapters([{ startMs: 0, title: 'x' }, { startMs: 3_723_000, title: 'y' }])).toBe('2 chapters, first 00:00, last 1:02:03')
    expect(describeChapters(null)).toBe('0 chapters')
  })
})
