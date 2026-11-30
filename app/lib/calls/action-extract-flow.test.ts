// @vitest-environment node
// The v2 action item flow around the model (mocked: no paid API is ever called) and the reviewer PATCH.
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/app/lib/db')
vi.mock('@/app/lib/crew-mappings', () => ({ getCrewMappings: vi.fn(async () => ({ cached: true, crews: [] })) }))
vi.mock('@/app/lib/session', () => ({ getSession: vi.fn() }))
vi.mock('./recap-refresh', () => ({ requestRecapRefresh: vi.fn(async () => true) }))
vi.mock('@/app/lib/mission-review-access', () => ({ isDreadPizzaRoberts: vi.fn() }))
vi.mock('ai', () => ({ generateText: vi.fn(), Output: { object: vi.fn((o: unknown) => ({ kind: 'object', ...(o as object) })) } }))
vi.mock('@/app/lib/settings', async (orig) => ({ ...(await orig<typeof import('@/app/lib/settings')>()), loadSettings: vi.fn() }))

import { generateText } from 'ai'
import { prisma } from '@/app/lib/db'
import { loadSettings, type Settings } from '@/app/lib/settings'
import { SETTINGS, type SettingKey } from '@/app/lib/settings/registry'
import { getSession } from '@/app/lib/session'
import { isDreadPizzaRoberts } from '@/app/lib/mission-review-access'
import { PATCH as summaryPATCH } from '@/app/api/admin/calls/[id]/summary/route'
import { candidatesSchema, mergedSchema } from './action-extract'
import { generateCallSummary, buildTranscriptText } from './summarize'
import { extractActionItemsForRecording, extractV2Items, generateAndStoreSummaryResult, keepItemExtras } from './recordings'
import { liveCredit, mergeLiveActionItems, visibleLiveItems } from './live-items'
import { attachKeys, removeStep, stepsByKey } from '@/app/admin/calls/ReviewActions'
import type { TranscriptSegment } from './ingest-schema'

const m = (f: unknown) => f as ReturnType<typeof vi.fn>
const db = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>
const ANN = '111111111111111111'
const BOB = '222222222222222222'
const SESSION = 'sess-aaaaaa-1'
const segments: TranscriptSegment[] = [
  { discordId: ANN, startMs: 65_000, endMs: 70_000, text: 'We ship on Friday so please test the signup form' },
  { discordId: BOB, startMs: 75_000, endMs: 80_000, text: 'I will test the signup form' },
]
const rec = { sessionId: SESSION, redactedSpeakerIds: [] as string[], transcriptLanguage: 'en', speakers: [{ discordId: ANN, displayName: 'Ann' }, { discordId: BOB, displayName: 'Bob' }] }

function settingsWith(over: Partial<Record<SettingKey, unknown>>): Settings {
  return { readFailed: false, invalidKeys: [], isSet: (k) => k in over, get: ((k: SettingKey) => (k in over ? over[k] : SETTINGS[k].default)) as Settings['get'] }
}
const V2 = { 'calls.actionExtractEnabled': true }
const item = { text: 'Test the signup form', details: ['check the email field'], ownerLabel: 'S2', ownerGroup: false, suggestedByLabel: 'S1', kind: 'task', quote: null, startMs: 75_000, confidence: 'high' }
const summary = { title: 'T', summary: 'S', actionItems: [{ text: 'Old summary item', owner: null, suggestedBy: null }], chapters: [] }

function answer(opts: { failV2?: boolean } = {}) {
  m(generateText).mockImplementation(async (a: { output: { schema: unknown } }) => {
    if (a.output.schema === candidatesSchema) {
      if (opts.failV2) throw new Error('gateway down')
      return { output: { candidates: [item] } }
    }
    if (a.output.schema === mergedSchema) return { output: { items: [{ ...item, from: ['A1', 'L1'] }] } }
    return { output: summary }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('VERCEL_ENV', 'production')
  m(loadSettings).mockResolvedValue(settingsWith({}))
})

describe('extractV2Items', () => {
  it('is off by default and never calls the model', async () => {
    expect(await extractV2Items(rec, segments, 100_000)).toBeNull()
    expect(generateText).not.toHaveBeenCalled()
  })

  it('with the setting on, runs the two passes and maps labels back to names', async () => {
    m(loadSettings).mockResolvedValue(settingsWith(V2))
    db.callLiveItem.findMany.mockResolvedValue([{ text: 'Test signup', owner: null, source: 'speech', speakerIds: [BOB], messageId: null, startMs: 75_000, endMs: 80_000 }])
    answer()
    const items = await extractV2Items(rec, segments, 100_000)
    expect(generateText).toHaveBeenCalledTimes(2)
    expect(items).toEqual([{ text: 'Test the signup form', owner: 'Bob', suggestedBy: 'Ann', details: ['check the email field'], kind: 'task', confidence: 'high' }])
    expect(m(generateText).mock.calls[1][0].prompt).toContain('L1: Test signup')
  })

  it('a live item of a hidden speaker is not sent to the model', async () => {
    m(loadSettings).mockResolvedValue(settingsWith(V2))
    db.callLiveItem.findMany.mockResolvedValue([{ text: 'Secret thing', owner: null, source: 'speech', speakerIds: [BOB], messageId: null, startMs: 75_000, endMs: 80_000 }])
    answer()
    await extractV2Items({ ...rec, redactedSpeakerIds: [BOB] }, segments, 100_000)
    expect(m(generateText).mock.calls[1][0].prompt).not.toContain('Secret thing')
  })

  it('returns null (keep the summary items) when the model fails, with no throw', async () => {
    m(loadSettings).mockResolvedValue(settingsWith(V2))
    db.callLiveItem.findMany.mockResolvedValue([])
    answer({ failV2: true })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await extractV2Items(rec, segments, 100_000)).toBeNull()
    expect(warn.mock.calls.some((c) => String(c[0]).includes('[calls/actions] v2 failed'))).toBe(true)
  })

  it('is skipped when too little time is left', async () => {
    m(loadSettings).mockResolvedValue(settingsWith(V2))
    expect(await extractV2Items(rec, segments, 5_000)).toBeNull()
    expect(generateText).not.toHaveBeenCalled()
  })

  it('unreadable settings turn it off', async () => {
    m(loadSettings).mockResolvedValue({ ...settingsWith(V2), readFailed: true })
    expect(await extractV2Items(rec, segments, 100_000)).toBeNull()
  })
})

describe('the summary step never runs v2', () => {
  const row = { id: 'rec1', sessionId: SESSION, status: 'PROCESSING', actionItems: null, transcript: segments, transcriptLanguage: 'en', redactedSpeakerIds: [], redactedSegmentIds: [], speakers: rec.speakers }
  it('even with the switch on, the summary makes one model call and stores the summary items', async () => {
    m(loadSettings).mockResolvedValue(settingsWith(V2))
    db.callRecording.findUnique.mockResolvedValue({ ...row, sessionId: null })
    db.callRecording.updateMany.mockResolvedValue({ count: 1 })
    answer()
    expect(await generateAndStoreSummaryResult('rec1')).toBe('ok')
    expect(generateText).toHaveBeenCalledTimes(1)
    const data = db.callRecording.updateMany.mock.calls.find((c) => 'title' in c[0].data)![0].data
    expect(data.actionItems).toEqual([{ text: 'Old summary item', owner: null, suggestedBy: null, key: expect.any(String) }])
  })
})

describe('the separate v2 step (extractActionItemsForRecording)', () => {
  const stored = { id: 'rec1', sessionId: SESSION, status: 'IN_REVIEW', actionItems: [{ text: 'Old summary item', owner: null, key: 'aaaaaaaa' }], transcript: segments, transcriptLanguage: 'en', redactedSpeakerIds: [], redactedSegmentIds: [], summary: 'S', summaryEditedAt: null, summaryGeneratedAt: new Date(1000), speakers: rec.speakers }
  const written = () => db.callRecording.updateMany.mock.calls.map((c) => c[0])

  it('is off by default: no read, no model call', async () => {
    expect(await extractActionItemsForRecording('rec1', { budgetMs: 200_000 })).toBe('off')
    expect(db.callRecording.findUnique).not.toHaveBeenCalled()
    expect(generateText).not.toHaveBeenCalled()
  })

  it('writes only the action items, guarded on the summary it read', async () => {
    m(loadSettings).mockResolvedValue(settingsWith(V2))
    db.callRecording.findUnique.mockResolvedValue(stored)
    db.callRecording.updateMany.mockResolvedValue({ count: 1 })
    db.callLiveItem.findMany.mockResolvedValue([])
    answer()
    expect(await extractActionItemsForRecording('rec1', { budgetMs: 200_000 })).toBe('written')
    const w = db.callRecording.update.mock.calls[0][0]
    expect(Object.keys(w.data)).toEqual(['actionItems'])
    expect(w.data.actionItems[0]).toMatchObject({ text: 'Test the signup form', owner: 'Bob', details: ['check the email field'], key: expect.any(String) })
  })

  it('a done toggle and evidence link made while the model ran are carried over, not undone', async () => {
    m(loadSettings).mockResolvedValue(settingsWith(V2))
    const fresh = { ...stored, actionItems: [{ text: 'Test the signup form', owner: null, key: 'aaaaaaaa', done: true, evidence: [{ url: 'https://github.com/o/r/pull/5' }] }] }
    db.callRecording.findUnique.mockResolvedValueOnce(stored).mockResolvedValueOnce(fresh)
    db.callLiveItem.findMany.mockResolvedValue([])
    answer()
    expect(await extractActionItemsForRecording('rec1', { budgetMs: 200_000 })).toBe('written')
    const out = db.callRecording.update.mock.calls[0][0].data.actionItems
    expect(out[0]).toMatchObject({ text: 'Test the signup form', done: true, evidence: [{ url: 'https://github.com/o/r/pull/5' }], key: 'aaaaaaaa' })
  })

  it('a reviewer edit or a publish that landed while the model ran stops the write', async () => {
    m(loadSettings).mockResolvedValue(settingsWith(V2))
    db.callLiveItem.findMany.mockResolvedValue([])
    answer()
    for (const over of [{ summaryEditedAt: new Date() }, { status: 'PUBLISHED' }, { summaryGeneratedAt: new Date(2000) }]) {
      db.callRecording.update.mockClear()
      db.callRecording.findUnique.mockResolvedValueOnce(stored).mockResolvedValueOnce({ ...stored, ...over })
      expect(await extractActionItemsForRecording('rec1', { budgetMs: 200_000 })).toBe('skipped')
      expect(db.callRecording.update).not.toHaveBeenCalled()
    }
  })

  it.each([
    ['a reviewer edited the summary', { summaryEditedAt: new Date() }],
    ['the call is published', { status: 'PUBLISHED' }],
    ['the call is rejected', { status: 'REJECTED' }],
    ['there is no summary yet', { summary: null }],
  ])('does nothing when %s', async (_n, over) => {
    m(loadSettings).mockResolvedValue(settingsWith(V2))
    db.callRecording.findUnique.mockResolvedValue({ ...stored, ...over })
    expect(await extractActionItemsForRecording('rec1', { budgetMs: 200_000 })).toBe('skipped')
    expect(generateText).not.toHaveBeenCalled()
    expect(db.callRecording.update).not.toHaveBeenCalled()
  })

  it('keeps the stored items when the model fails (no write, no throw), and skips with too little time', async () => {
    m(loadSettings).mockResolvedValue(settingsWith(V2))
    db.callRecording.findUnique.mockResolvedValue(stored)
    db.callLiveItem.findMany.mockResolvedValue([])
    answer({ failV2: true })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await extractActionItemsForRecording('rec1', { budgetMs: 200_000 })).toBe('kept')
    expect(db.callRecording.update).not.toHaveBeenCalled()
    expect(await extractActionItemsForRecording('rec1', { budgetMs: 10_000 })).toBe('skipped')
  })
})

describe('live items of the stricter rules keep everyone in the span', () => {
  const lines: TranscriptSegment[] = [
    { discordId: ANN, startMs: 1000, endMs: 4000, text: 'We should order stickers' },
    { discordId: BOB, startMs: 2000, endMs: 5000, text: 'We should order stickers' },
  ]
  const item = { text: 'Order stickers', owner: null, source: 'speech-by', speakerIds: [ANN, BOB], messageId: null, startMs: 1500, endMs: 4500 }

  it('is credited to the first person, and hiding either person removes it', () => {
    expect(liveCredit(item)).toBe(ANN)
    expect(visibleLiveItems([item], lines, [])).toHaveLength(1)
    expect(visibleLiveItems([item], lines, [ANN])).toHaveLength(0)
    expect(visibleLiveItems([item], lines, [BOB])).toHaveLength(0)
    expect(mergeLiveActionItems([], [item], lines, [], 30, { [ANN]: 'Ann', [BOB]: 'Bob' })[0].suggestedBy).toBe('Ann')
  })
  it('several speakers on a plain speech item stay uncredited (unclear)', () => {
    expect(liveCredit({ source: 'speech', speakerIds: [ANN, BOB] })).toBeNull()
  })
})

describe('reviewer edits keep the v2 fields', () => {
  const ctx = { params: Promise.resolve({ id: 'rec1' }) }
  const patch = (body: unknown) => summaryPATCH(new Request('https://x/api', { method: 'PATCH', body: JSON.stringify(body) }), ctx)
  beforeEach(() => {
    m(getSession).mockResolvedValue({ discordId: '9' })
    m(isDreadPizzaRoberts).mockResolvedValue(true)
    db.callRecording.findUnique.mockResolvedValue({ id: 'rec1', status: 'IN_REVIEW' })
  })

  it('stores details, atMs, kind and confidence; caps details at 20 x 200 and drops malformed values', async () => {
    const details = [...Array.from({ length: 25 }, (_, i) => `step ${i} ${'x'.repeat(250)}`), 5, '  ']
    expect((await patch({ actionItems: [{ text: 'A', details, atMs: 12_000, kind: 'build', confidence: 'low' }, { text: 'B', details: 'nope', atMs: -4, kind: 'other', confidence: 'sure' }] })).status).toBe(200)
    const out = db.callRecording.update.mock.calls[0][0].data.actionItems
    expect(out[0]).toMatchObject({ text: 'A', atMs: 12_000, kind: 'build', confidence: 'low' })
    expect(out[0].details).toHaveLength(20)
    expect(out[0].details.every((d: string) => d.length <= 200)).toBe(true)
    expect(out[1]).toEqual({ key: expect.any(String), text: 'B' })
  })

  it('accepts up to 40 action items but not 41', async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ text: `Item ${i}` }))
    expect((await patch({ actionItems: many(40) })).status).toBe(200)
    expect((await patch({ actionItems: many(41) })).status).toBe(400)
  })

  const prevItems = [{ text: 'Launch checklist', owner: 'Ann', key: 'aaaaaaaa', details: ['one', 'two', 'three'], atMs: 5000, kind: 'build', confidence: 'medium' }]

  it('a reworded item keeps its steps, time, kind and confidence because its key survives (matched by key, not text)', async () => {
    db.callRecording.findUnique.mockResolvedValue({ id: 'rec1', status: 'IN_REVIEW', actionItems: prevItems })
    expect((await patch({ actionItems: [{ text: 'Launch the checklist', owner: 'Ann' }] })).status).toBe(200)
    const out = db.callRecording.update.mock.calls[0][0].data.actionItems
    expect(out[0]).toMatchObject({ key: 'aaaaaaaa', text: 'Launch the checklist', details: ['one', 'two', 'three'], atMs: 5000, kind: 'build', confidence: 'medium' })
  })

  it('removing one step keeps the others; an empty list removes all of them', async () => {
    db.callRecording.findUnique.mockResolvedValue({ id: 'rec1', status: 'IN_REVIEW', actionItems: prevItems })
    await patch({ actionItems: [{ text: 'Launch checklist', owner: 'Ann', key: 'aaaaaaaa', details: ['one', 'three'] }] })
    expect(db.callRecording.update.mock.calls[0][0].data.actionItems[0].details).toEqual(['one', 'three'])
    await patch({ actionItems: [{ text: 'Launch checklist', owner: 'Ann', key: 'aaaaaaaa', details: [] }] })
    expect(db.callRecording.update.mock.calls[1][0].data.actionItems[0]).not.toHaveProperty('details')
  })

  it('rewording an item and removing one of its steps in the same save keeps the step removed', async () => {
    db.callRecording.findUnique.mockResolvedValue({ id: 'rec1', status: 'IN_REVIEW', actionItems: prevItems })
    // The editor sends the reworded text with no details of its own, plus the reviewer's steps by the key it loaded.
    expect((await patch({ actionItems: [{ text: 'Launch the checklist', owner: 'Ann' }], steps: { aaaaaaaa: ['one', 'three'] } })).status).toBe(200)
    const out = db.callRecording.update.mock.calls[0][0].data.actionItems
    expect(out[0]).toMatchObject({ key: 'aaaaaaaa', text: 'Launch the checklist', details: ['one', 'three'], atMs: 5000 })
    expect(out[0].details).not.toContain('two')
    // every step removed in the same save as a reword
    await patch({ actionItems: [{ text: 'Launch the checklist', owner: 'Ann' }], steps: { aaaaaaaa: [] } })
    expect(db.callRecording.update.mock.calls[1][0].data.actionItems[0]).not.toHaveProperty('details')
  })

  it('steps for a key the item does not end up with change nothing, and a bad steps body is a 400', async () => {
    db.callRecording.findUnique.mockResolvedValue({ id: 'rec1', status: 'IN_REVIEW', actionItems: prevItems })
    await patch({ actionItems: [{ text: 'Launch checklist', owner: 'Ann' }], steps: { zzzzzzzz: ['x'], notakey: ['y'] } })
    expect(db.callRecording.update.mock.calls[0][0].data.actionItems[0].details).toEqual(['one', 'two', 'three'])
    expect((await patch({ steps: [1] })).status).toBe(400)
  })

  it('an item with a new key gets nothing inherited, and keepItemExtras leaves other fields alone', () => {
    expect(keepItemExtras(prevItems, [{ key: 'bbbbbbbb', text: 'New' }])).toEqual([{ key: 'bbbbbbbb', text: 'New' }])
    expect(keepItemExtras(null, [{ key: 'bbbbbbbb', text: 'New' }])).toEqual([{ key: 'bbbbbbbb', text: 'New' }])
  })

  it('the editor removes one step from the list it sends, keeping the item and its other steps', () => {
    const loaded = [{ text: 'Launch checklist', key: 'aaaaaaaa', details: ['one', 'two', 'three'] }]
    const steps = removeStep(stepsByKey(loaded), 'aaaaaaaa', 1)
    expect(steps).toEqual({ aaaaaaaa: ['one', 'three'] })
    expect(attachKeys([{ text: 'Launch checklist' }], loaded, steps)[0].details).toEqual(['one', 'three'])
    // removing the last one sends an empty list, which tells the server it was on purpose
    expect(attachKeys([{ text: 'Launch checklist' }], loaded, removeStep({ aaaaaaaa: ['one'] }, 'aaaaaaaa', 0))[0].details).toEqual([])
  })

  it('the editor puts details back on the item with the same key', () => {
    const loaded = [{ text: 'Checklist', key: 'aaaaaaaa', details: ['one', 'two'], atMs: 5000, kind: 'build' as const, confidence: 'medium' as const }]
    expect(attachKeys([{ text: 'Checklist' }], loaded)[0]).toEqual({ text: 'Checklist', key: 'aaaaaaaa', details: ['one', 'two'], atMs: 5000, kind: 'build', confidence: 'medium' })
  })
})

describe('phase 1 rules in the summary (calls.actionItemsRulesEnabled)', () => {
  const chatSegs: TranscriptSegment[] = [
    ...segments,
    { discordId: BOB, startMs: 90_000, endMs: 90_000, text: '@Metalhead please post the agenda', kind: 'chat', id: 'c:1', name: 'Bob' },
    { discordId: ANN, startMs: 91_000, endMs: 95_000, text: 'We ship on Friday so please test the signup form' },
  ]
  const names = { [ANN]: 'Ann', [BOB]: 'Bob' }
  const out = { title: 'T', summary: 'S', chapters: [], actionItems: [{ text: 'Post the agenda', owner: 'Metalhead', suggestedBy: 'Bob' }, { text: 'Test', owner: 'Ghost', suggestedBy: 'Ann' }] }

  it('off by default: same transcript, same prompt, items untouched', async () => {
    m(generateText).mockResolvedValue({ output: out })
    const res = await generateCallSummary(chatSegs, names)
    const call = m(generateText).mock.calls[0][0]
    expect(call.prompt).toContain('(chat) Bob: @Metalhead')
    expect(call.prompt).not.toContain('to the bot')
    expect(call.system).not.toContain('Action item rules')
    expect(res.actionItems[0].owner).toBe('Metalhead')
  })

  it('on: rules in the prompt, bot requests marked, echo dropped, owners checked against the call', async () => {
    m(loadSettings).mockResolvedValue(settingsWith({ 'calls.actionItemsRulesEnabled': true }))
    m(generateText).mockResolvedValue({ output: out })
    const res = await generateCallSummary(chatSegs, names)
    const call = m(generateText).mock.calls[0][0]
    expect(call.system).toContain('Action item rules')
    expect(call.prompt).toContain('(chat, to the bot) Bob: @Metalhead')
    expect(call.prompt.match(/We ship on Friday/g)).toHaveLength(2)
    expect(res.actionItems.map((a) => a.owner)).toEqual([null, null])
    expect(res.actionItems.map((a) => a.suggestedBy)).toEqual(['Bob', 'Ann'])
  })

  it('buildTranscriptText without bot names is byte-for-byte the old format', () => {
    expect(buildTranscriptText(segments, names)).toBe('[01:05] Ann: We ship on Friday so please test the signup form\n[01:15] Bob: I will test the signup form')
  })
})
