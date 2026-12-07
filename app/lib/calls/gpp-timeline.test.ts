// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { daysBetween, daysUntilParty, loadGppTimeline, parseTimelineDate, parseTimelineRows, timelineStage, todayNewYork } from './gpp-timeline'

const ROWS = [
  ['223', 'days from Bitcoin Pizza Day', '', ''],
  ['Date', 'Item', 'Crew', 'Status'],
  ['Jan 4, 2027', 'Start Regional Host Calls', 'Ops', ''],
  ['Sep 1, 2026', 'Start Global Sponsor Conversations', 'Biz Dev', 'Complete'],
  ['Dec 5, 2026', '2027 GPP Graphic Ready', 'Creative', ''],
  ['', 'No date', 'Ops', ''],
  ['not a date', 'Bad date', 'Ops', ''],
  ['Feb 1, 2027', '', 'Ops', ''],
  ['Oct 10, 2026', 'Pending thing', 'Ops', 'Pending'],
]

describe('parseTimelineDate', () => {
  it('reads sheet, ISO and GViz dates', () => {
    expect(parseTimelineDate('Sep 1, 2026')).toBe('2026-09-01')
    expect(parseTimelineDate('September 1 2026')).toBe('2026-09-01')
    expect(parseTimelineDate('2026-09-01')).toBe('2026-09-01')
    expect(parseTimelineDate('Date(2026,8,1)')).toBe('2026-09-01')
  })
  it('rejects non-dates', () => {
    expect(parseTimelineDate('')).toBeNull()
    expect(parseTimelineDate('Feb 30, 2027')).toBeNull()
    expect(parseTimelineDate('Foo 1, 2027')).toBeNull()
    expect(parseTimelineDate(null)).toBeNull()
  })
})

describe('parseTimelineRows', () => {
  it('finds the header below a title row, sorts by date, skips blanks', () => {
    const items = parseTimelineRows(ROWS)
    expect(items.map((i) => i.date)).toEqual(['2026-09-01', '2026-10-10', '2026-12-05', '2027-01-04'])
    expect(items[0]).toEqual({ date: '2026-09-01', item: 'Start Global Sponsor Conversations', crew: 'Biz Dev', status: 'Complete' })
    expect(items[3].status).toBe('')
  })
  it('returns [] without a header, and tolerates reordered columns', () => {
    expect(parseTimelineRows([['a', 'b'], ['Sep 1, 2026', 'x']])).toEqual([])
    expect(parseTimelineRows([['Item', 'Date'], ['Thing', 'Sep 1, 2026']])).toEqual([{ date: '2026-09-01', item: 'Thing', crew: '', status: '' }])
  })
  it('keeps sheet order for the same date', () => {
    const items = parseTimelineRows([['Date', 'Item'], ['Sep 1, 2026', 'B'], ['Sep 1, 2026', 'A']])
    expect(items.map((i) => i.item)).toEqual(['B', 'A'])
  })
})

describe('timelineStage', () => {
  const items = parseTimelineRows(ROWS)
  it('picks current, next and counts earlier items not Complete', () => {
    const s = timelineStage(items, '2026-12-07')
    expect(s.current?.item).toBe('2027 GPP Graphic Ready')
    expect(s.next?.item).toBe('Start Regional Host Calls')
    expect(s.incompleteCount).toBe(2) // Oct 10 pending, Dec 5 blank
  })
  it('an item dated today is the current stage and not counted as earlier', () => {
    const s = timelineStage(items, '2026-12-05')
    expect(s.current?.date).toBe('2026-12-05')
    expect(s.incompleteCount).toBe(1)
  })
  it('before everything: no current', () => {
    const s = timelineStage(items, '2026-08-01')
    expect(s.current).toBeNull()
    expect(s.next?.date).toBe('2026-09-01')
  })
  it('after everything: no next', () => {
    expect(timelineStage(items, '2027-06-01').next).toBeNull()
  })
})

describe('day count', () => {
  it('counts calendar days', () => {
    expect(daysBetween('2026-12-07', '2027-05-22')).toBe(166)
    expect(daysBetween('2026-12-07', '2026-12-07')).toBe(0)
    expect(daysBetween('2027-05-23', '2027-05-22')).toBe(-1)
  })
  it('uses the New York date, not UTC', () => {
    // 2026-12-07 03:00 UTC is still Dec 6 evening in New York
    const now = Date.UTC(2026, 11, 7, 3, 0, 0)
    expect(todayNewYork(now)).toBe('2026-12-06')
    expect(daysUntilParty('2027-05-22', now)).toBe(167)
  })
  it('is null when unset or invalid', () => {
    expect(daysUntilParty('')).toBeNull()
    expect(daysUntilParty('soon')).toBeNull()
  })
})

describe('loadGppTimeline', () => {
  const now = Date.UTC(2026, 11, 7, 17, 0, 0)
  const gviz = (rows: string[][]) => (async () => ({ table: { rows: rows.map((r) => ({ c: r.map((v) => ({ v })) })) } })) as never
  const boom = (async () => {
    throw new Error('x')
  }) as never
  it('combines date and sheet', async () => {
    const r = await loadGppTimeline({ gppDate: '2027-05-22', sheetId: 'abc', tab: 'T' }, now, gviz(ROWS))
    expect(r?.daysLeft).toBe(166)
    expect(r?.current?.item).toBe('2027 GPP Graphic Ready')
    expect(r?.sheetUrl).toContain('/d/abc')
  })
  it('falls back to just the date when the fetch fails', async () => {
    const r = await loadGppTimeline({ gppDate: '2027-05-22', sheetId: 'abc', tab: 'T' }, now, boom)
    expect(r?.daysLeft).toBe(166)
    expect(r?.current).toBeNull()
  })
  it('is null when both are missing', async () => {
    expect(await loadGppTimeline({ gppDate: '', sheetId: '', tab: '' }, now)).toBeNull()
    expect(await loadGppTimeline({ gppDate: '', sheetId: 'abc', tab: 'T' }, now, boom)).toBeNull()
  })
})
