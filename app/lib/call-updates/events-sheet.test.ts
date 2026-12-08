import { describe, expect, it } from 'vitest'
import { EMPTY_POST_FILTER } from '@/app/lib/calls/post-filters'
import type { CrewOption } from '@/app/lib/crew-mappings'
import { parseGvizJson } from '@/app/lib/gviz-parser'
import type { GvizCell, GvizRow } from '@/app/lib/types/gviz'
import { buildUpdatesScript, type UpdatesDeps, type UpdatesSettings } from './script'
import { cellDay, dayDiff, detectColumns, fetchSheetEvents, parseEventsTable, sheetDayLabel, todayDay, type SheetEvent } from './events-sheet'

// Shape of the real events.pizzadao.xyz "Events" tab: Tables feature, concatenated header labels.
const LABELS = [
  "PizzaDAO's Upcoming Events General Links: Budget Template Type",
  'Sponsor Menu Status',
  'Events Crew Host Playbook Date',
  'PizzaDAO Crew PizzaDAO Discord Event',
  'Party Presentation Host',
  'Chat',
  'City',
  'Attendance',
]
const d = (y: number, m: number, day: number, f: string) => ({ v: `Date(${y},${m},${day})`, f })
const s = (v: string) => ({ v })
const row = (...c: Array<GvizCell | null>): GvizRow => ({ c: c as GvizCell[] })
const SAMPLE = `/*O_o*/\ngoogle.visualization.Query.setResponse(${JSON.stringify({
  version: '0.6',
  status: 'ok',
  table: {
    cols: LABELS.map((label, i) => ({ id: String.fromCharCode(65 + i), label, type: i === 2 ? 'date' : 'string' })),
    rows: [
      row(null, s('Skip'), d(2026, 10, 4, 'Nov 4, 2026'), s('Devcon Mumbai'), s('Simarpreet')),
      row(null, s('Skip'), null, s('Bitcoin Amsterdam')),
      row(null, s('Seeking Team'), d(2026, 10, 19, 'Nov 19, 2026'), s('University Blockchain Conference, Austin'), s('Scrimmy'), null, s('Austin')),
      row(null, s('seeking team'), d(2026, 10, 29, 'Nov 29, 2026'), s('LaBitConf'), null, null, s('Buenos Aires')),
      row(s('PizzaDAO Produced'), s('Seeking Team'), null, s('ETHDenver')),
      row(null, s('SKIP'), d(2026, 11, 10, 'Dec 10, 2026'), s('Skipped Loudly')),
      row(null, null, d(2026, 11, 12, 'Dec 12, 2026'), null),
      row(null, null, null, null, null, null, null, null),
    ],
  },
})});`

describe('parseEventsTable', () => {
  it('finds the columns in mangled labels', () => {
    expect(detectColumns(LABELS)).toEqual({ status: 1, date: 2, name: 3, host: 4, city: 6 })
  })

  it('keeps dated, named, non-skipped rows only', () => {
    const ev = parseEventsTable(parseGvizJson(SAMPLE).table)
    expect(ev).toEqual([
      { name: 'University Blockchain Conference, Austin', day: '2026-11-19', city: 'Austin' },
      { name: 'LaBitConf', day: '2026-11-29', city: 'Buenos Aires' },
    ])
  })

  it('falls back to a header row inside the data when the labels are empty', () => {
    const table = {
      cols: LABELS.map(() => ({ label: '' })),
      rows: [row(...LABELS.map((l) => s(l))), row(null, s(''), d(2026, 10, 19, 'Nov 19, 2026'), s('Pizza Day'), null, null, s('Rome'))],
    }
    expect(parseEventsTable(table)).toEqual([{ name: 'Pizza Day', day: '2026-11-19', city: 'Rome' }])
  })

  it('reads the real headers=0 shape: empty labels, multi-row header, text dates', () => {
    const t = (v: string) => ({ v })
    const table = {
      cols: LABELS.map(() => ({ label: '' })),
      rows: [
        row(t("PizzaDAO's Upcoming Events"), null, null, null, null, null, null, null),
        row(t('General Links:'), null, t('Events Crew'), t('PizzaDAO Crew'), t('Party Presentation')),
        row(t('Budget Template'), t('Sponsor Menu'), t('Host Playbook'), t('PizzaDAO Discord')),
        row(t('Type'), t('Status'), t('Date'), t('Event'), t('Host'), t('Chat'), t('City'), t('Attendance')),
        row(null, t('Skip'), t('Nov 4, 2026'), t('Devcon Mumbai')),
        row(null, t('Seeking Team'), t('November 5-6'), t('Range Date Event')),
        row(null, t('Seeking Team'), t('Nov 19, 2026'), t('University Blockchain Conference, Austin'), t('Scrimmy'), null, t('Austin')),
      ],
    }
    expect(parseEventsTable(table)).toEqual([{ name: 'University Blockchain Conference, Austin', day: '2026-11-19', city: 'Austin' }])
  })

  it('returns [] for a table without a name or date column', () => {
    expect(parseEventsTable({ cols: [{ label: 'Foo' }], rows: [row(s('x'))] })).toEqual([])
    expect(parseEventsTable(null)).toEqual([])
  })

  it('reads dates from raw and formatted cells', () => {
    expect(cellDay({ v: 'Date(2026,0,5)' })).toBe('2026-01-05')
    expect(cellDay({ v: 'x', f: 'Nov 4, 2026' })).toBe('2026-11-04')
    expect(cellDay({ v: 'TBD' })).toBeNull()
  })
})

describe('fetchSheetEvents', () => {
  const ok = async () => parseGvizJson(SAMPLE)
  it('is off with an empty id and null on errors or timeouts', async () => {
    expect(await fetchSheetEvents({ sheetId: ' ', tab: 'Events', fetchImpl: ok })).toBeNull()
    expect(
      await fetchSheetEvents({
        sheetId: 'x',
        tab: 'Events',
        fetchImpl: async () => {
          throw new Error('boom')
        },
      }),
    ).toBeNull()
    expect(await fetchSheetEvents({ sheetId: 'x', tab: 'Events', timeoutMs: 10, fetchImpl: () => new Promise(() => {}) })).toBeNull()
    expect((await fetchSheetEvents({ sheetId: 'x', tab: 'Events', fetchImpl: ok }))?.length).toBe(2)
  })
})

describe('day helpers', () => {
  it('labels days', () => {
    expect(todayDay(new Date('2026-12-07T02:00:00Z'))).toBe('2026-12-06') // evening in New York
    expect(dayDiff('2026-12-07', '2026-12-10')).toBe(3)
    expect(sheetDayLabel('2026-12-10', 3)).toBe('on Thursday')
    expect(sheetDayLabel('2026-12-17', 7)).toBe('next Thursday')
    expect(sheetDayLabel('2026-12-07', 0)).toBe('today')
    expect(sheetDayLabel('2026-12-08', 1)).toBe('tomorrow')
    expect(sheetDayLabel('2026-12-06', -1)).toBe('yesterday')
    expect(sheetDayLabel('2026-12-04', -3)).toBe('3 days ago')
  })
})

describe('events section with the sheet', () => {
  const NOW = new Date('2026-11-12T17:00:00Z') // Thursday, Nov 12 in New York
  const crews: CrewOption[] = [{ id: 'ops', label: 'Ops Crew', turtles: [] }]
  const settings: UpdatesSettings = { maxSeconds: 90, sections: ['events'], intro: 'Hi.', outro: 'Bye.', announcements: '', itemChars: 110, eventsSheetId: 'sheet' }
  const ev = (name: string, day: string, city?: string): SheetEvent => ({ name, day, ...(city ? { city } : {}) })
  const run = async (sheet: SheetEvent[] | null | 'throw', discord: Array<{ name: string; startsAt: Date }> = [], over: Partial<UpdatesSettings> = {}, filter = EMPTY_POST_FILTER) => {
    const deps: UpdatesDeps = {
      loadFilter: async () => filter,
      crews: async () => crews,
      lastCall: async () => null,
      taskChanges: async () => ({ done: [], created: [] }),
      openTasks: async () => ({ tasks: [], error: false }),
      upcomingEvents: async () => discord,
      sheetEvents: async () => {
        if (sheet === 'throw') throw new Error('down')
        return sheet
      },
      now: () => NOW,
      dayLabel: () => 'on Friday',
    }
    const r = await buildUpdatesScript('ops', { ...settings, ...over }, deps)
    return r.kind === 'script' ? (r.sections.find((x) => x.key === 'events')?.lines ?? []) : []
  }

  it('reads upcoming sheet events with the city, and a recent one', async () => {
    const lines = await run([ev('LaBitConf', '2026-11-14', 'Buenos Aires'), ev('Pizza Day Party', '2026-11-10'), ev('Far Away', '2026-11-30')])
    expect(lines).toEqual(['Coming up: LaBitConf in Buenos Aires, on Saturday.', 'Recently: Pizza Day Party, 2 days ago.'])
  })

  it('windows: today and the 7-day edges count, 8 days out or back does not', async () => {
    const lines = await run([ev('Today Thing', '2026-11-12'), ev('Edge Ahead', '2026-11-19'), ev('Too Far', '2026-11-20'), ev('Edge Back', '2026-11-05'), ev('Too Old', '2026-11-04')])
    expect(lines).toEqual(['Coming up: Today Thing, today.', 'Coming up: Edge Ahead, next Thursday.', 'Recently: Edge Back, 7 days ago.'])
  })

  it('merges with Discord events soonest first, dedupes by normalized name (Discord wins), caps at three with one recent', async () => {
    const discord = [{ name: 'Pizza Party!', startsAt: new Date('2026-11-13T18:00:00Z') }]
    const lines = await run(
      [ev('pizza party', '2026-11-13'), ev('A', '2026-11-14'), ev('B', '2026-11-15'), ev('C', '2026-11-16'), ev('Old 1', '2026-11-11'), ev('Old 2', '2026-11-09')],
      discord,
    )
    expect(lines).toEqual(['Coming up: Pizza Party, on Friday.', 'Coming up: A, on Saturday.', 'Recently: Old 1, yesterday.'])
  })

  it('fills three upcoming when nothing is recent', async () => {
    const lines = await run([ev('A', '2026-11-14'), ev('B', '2026-11-15'), ev('C', '2026-11-16'), ev('D', '2026-11-17')])
    expect(lines.length).toBe(3)
  })

  it('applies blocked terms to the name and the city', async () => {
    const filter = { ...EMPTY_POST_FILTER, blockedTerms: ['secret'] }
    const lines = await run([ev('Secret Gala', '2026-11-14'), ev('Open Day', '2026-11-15', 'Secret Town')], [], {}, filter)
    expect(lines).toEqual(['Coming up: Open Day, on Sunday.'])
  })

  it('keeps Discord events when the sheet is off, empty, failing or null', async () => {
    const discord = [{ name: 'Pizza Party', startsAt: new Date('2026-11-13T18:00:00Z') }]
    const want = ['Coming up: Pizza Party, on Friday.']
    expect(await run(null, discord)).toEqual(want)
    expect(await run('throw', discord)).toEqual(want)
    expect(await run([ev('X', '2026-11-14')], discord, { eventsSheetId: '' })).toEqual(want)
  })
})
