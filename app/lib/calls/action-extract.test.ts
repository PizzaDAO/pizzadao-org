// @vitest-environment node
// Synthetic fixture only (action-extract-synthetic.json): no real call text is used anywhere in these tests.
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@/app/lib/settings'
import { SETTINGS, type SettingKey } from '@/app/lib/settings/registry'
import { EVERYONE_OWNER, actionRulesConfigFrom, applyRosterRules, isBotName, markEcho, mentionsBot, parseBotNames } from './action-rules'
import {
  buildRoster,
  chunkWindows,
  droppedCandidates,
  extractActionItems,
  labelledTranscript,
  validateItems,
  type Candidate,
  type MergedItem,
  type ModelRunner,
} from './action-extract'
import type { TranscriptSegment } from './ingest-schema'
import fixture from './__fixtures__/action-extract-synthetic.json'
import { mentionNames, type RecapPeople } from './recap'

const names = fixture.names as Record<string, string>
const segments = fixture.segments as TranscriptSegment[]
const [HOST, TOMAS, NINA, PETE, BOT] = Object.keys(names)
const BOTS = ['metalhead']

beforeAll(() => void vi.stubEnv('VERCEL_ENV', 'production'))
afterAll(() => void vi.unstubAllEnvs())

function fakeSettings(over: Partial<Record<SettingKey, unknown>> = {}, readFailed = false): Settings {
  return {
    readFailed,
    invalidKeys: [],
    isSet: (k) => k in over,
    get: ((k: SettingKey) => (k in over ? over[k] : SETTINGS[k].default)) as Settings['get'],
  }
}

const base = { ownerLabel: null, ownerGroup: false, suggestedByLabel: null, kind: 'task' as const, quote: null, startMs: 0, confidence: 'high' as const, details: [] as string[] }
const cand = (o: Partial<Candidate> & { text: string }): Candidate => ({ ...base, ...o })

describe('settings', () => {
  it('is all off by default', () => {
    expect(actionRulesConfigFrom(fakeSettings())).toMatchObject({ rules: false, v2: false, echo: false, botNames: [] })
  })
  it('rules on: bot names and echo filter come from settings', () => {
    expect(actionRulesConfigFrom(fakeSettings({ 'calls.actionItemsRulesEnabled': true }))).toMatchObject({ rules: true, v2: false, echo: true, botNames: ['metalhead'], chunkMinutes: 12 })
    expect(actionRulesConfigFrom(fakeSettings({ 'calls.actionItemsRulesEnabled': true, 'calls.actionExtractEchoFilter': false, 'calls.botNames': 'Metalhead, PizzaBot' }))).toMatchObject({ echo: false, botNames: ['metalhead', 'pizzabot'] })
  })
  it('v2 implies the rules; unreadable settings turn everything off', () => {
    expect(actionRulesConfigFrom(fakeSettings({ 'calls.actionExtractEnabled': true }))).toMatchObject({ rules: true, v2: true })
    expect(actionRulesConfigFrom(fakeSettings({ 'calls.actionExtractEnabled': true }, true))).toMatchObject({ rules: false, v2: false })
    expect(actionRulesConfigFrom(undefined).rules).toBe(false)
    expect(parseBotNames(' Ab, cd ,, AB, x')).toEqual(['ab', 'cd'])
  })
})

describe('bot names', () => {
  it('matches a decorated bot display name but not a person', () => {
    expect(isBotName('Metalhead 🔴 REC', BOTS)).toBe(true)
    expect(isBotName('Rosa Basil', BOTS)).toBe(false)
    expect(isBotName(null, BOTS)).toBe(false)
  })
  it('detects a mention of the bot in chat', () => {
    expect(mentionsBot('@Metalhead please do it', BOTS)).toBe(true)
    expect(mentionsBot('Metalhead should show it', BOTS)).toBe(true)
    expect(mentionsBot('metalheads rock', BOTS)).toBe(false)
  })
})

describe('markEcho', () => {
  it('drops a line that repeats another speaker within 3 s, keeps the original', () => {
    const out = markEcho(segments)
    expect(out.some((s) => s.discordId === PETE)).toBe(false)
    expect(out.filter((s) => s.discordId === HOST)).toHaveLength(segments.filter((s) => s.discordId === HOST).length)
  })
  it('keeps real agreement and different words', () => {
    const out = markEcho(segments)
    expect(out.find((s) => s.text === 'Yeah, exactly.')).toBeDefined()
    expect(out.find((s) => s.text.startsWith('A csv is easiest'))).toBeDefined()
  })
  it('keeps a repeat that is far away in time and never drops chat', () => {
    const a: TranscriptSegment = { discordId: 'a', startMs: 0, endMs: 3000, text: 'please send the invoice to the venue today' }
    const far: TranscriptSegment = { discordId: 'b', startMs: 10_000, endMs: 13_000, text: 'please send the invoice to the venue today' }
    const chat: TranscriptSegment = { discordId: 'c', startMs: 1000, endMs: 1000, text: 'please send the invoice to the venue today', kind: 'chat' }
    expect(markEcho([a, far, chat])).toHaveLength(3)
  })
  it('does not touch the input array', () => {
    const copy = [...segments]
    markEcho(segments)
    expect(segments).toEqual(copy)
  })
})

describe('roster and transcript labels', () => {
  const visible = markEcho(segments)
  const roster = buildRoster(visible, names, BOTS)
  it('labels people by first appearance, marks chat-only people and the bot', () => {
    expect(roster.byLabel.get('S1')?.name).toBe('Rosa Basil')
    expect(roster.text).toContain('Nina Oregano (chat only)')
    expect(roster.text).toContain('Metalhead (bot)')
    expect(roster.byLabel.get(roster.labelById.get(BOT)!)?.bot).toBe(true)
  })
  it('marks chat and requests to the bot, and sends labels not names', () => {
    const t = labelledTranscript(visible, roster, BOTS)
    expect(t).toMatch(/\(chat, to the bot\) S\d: @Metalhead please add a reminder/)
    expect(t).toMatch(/\(chat, to the bot\) S\d: Metalhead should show the next event/)
    expect(t).toMatch(/\(chat\) S\d: We really need a way/)
    expect(t).not.toContain('Rosa Basil:')
  })
})

describe('chunkWindows', () => {
  it('uses one window for a short call', () => {
    expect(chunkWindows(20 * 60_000, 12)).toEqual([{ fromMs: 0, toMs: 20 * 60_000 }])
  })
  it('splits a long call with 2 minutes of overlap and covers the end', () => {
    const w = chunkWindows(44 * 60_000, 12)
    expect(w).toHaveLength(4)
    expect(w[1].fromMs).toBe(10 * 60_000)
    expect(w[0].toMs).toBe(12 * 60_000)
    expect(w[w.length - 1].toMs).toBe(44 * 60_000)
  })
})

describe('validateItems', () => {
  const roster = buildRoster(markEcho(segments), names, BOTS)
  const label = (id: string) => roster.labelById.get(id)!
  const ctx = { roster, botNames: BOTS, visibleText: segments.map((s) => s.text).join(' ').toLowerCase(), durationMs: 110_000 }

  it('maps labels to names; a bot or an unknown label is never an owner, and a bot request needs a builder', () => {
    const [a, b, c] = validateItems(
      [
        cand({ text: 'Show the build', ownerLabel: label(TOMAS), suggestedByLabel: label(TOMAS) }),
        cand({ text: 'Add a reminder command', ownerLabel: label(BOT), suggestedByLabel: label(TOMAS) }),
        cand({ text: 'Fix the footer links', ownerLabel: 'S99', suggestedByLabel: label(BOT) }),
      ],
      ctx,
    )
    expect(a).toMatchObject({ owner: 'Tomas Crust', suggestedBy: 'Tomas Crust', kind: 'task' })
    expect(b).toMatchObject({ owner: null, suggestedBy: 'Tomas Crust', kind: 'build' })
    expect(c).toMatchObject({ owner: null, suggestedBy: null })
  })
  it('accepts a chat-only author as suggestedBy and a group ask as everyone', () => {
    const [a, b] = validateItems(
      [cand({ text: 'Export the attendee list', suggestedByLabel: `${label(NINA)} (Nina)` }), cand({ text: 'Read the rules page', ownerGroup: true })],
      ctx,
    )
    expect(a.suggestedBy).toBe('Nina Oregano')
    expect(b.owner).toBe(EVERYONE_OWNER)
  })
  it('a group flag never overrides a named person', () => {
    expect(validateItems([cand({ text: 'Do the thing', ownerLabel: label(HOST), ownerGroup: true })], ctx)[0].owner).toBe('Rosa Basil')
  })
  it('keeps atMs only for a quote found in the transcript; an invented quote lowers confidence', () => {
    const out = validateItems(
      [
        cand({ text: 'Move the signup button', quote: 'move the signup button above the fold', startMs: 11_000 }),
        cand({ text: 'Invented thing', quote: 'this sentence was never said anywhere', startMs: 5000 }),
        cand({ text: 'No quote thing', startMs: 5000 }),
      ],
      ctx,
    )
    const [ok, bad, none] = ['Move the signup button', 'Invented thing', 'No quote thing'].map((t) => out.find((i) => i.text === t)!)
    expect(out[out.length - 1].text).toBe('Invented thing')
    expect(ok.atMs).toBe(11_000)
    expect(bad.atMs).toBeUndefined()
    expect(bad.confidence).toBe('low')
    expect(none.atMs).toBeUndefined()
    expect(none.confidence).toBe('high')
  })
  it('caps details at 20 x 200 and drops blank ones', () => {
    const [it] = validateItems([cand({ text: 'Big list', details: [...Array.from({ length: 30 }, (_, i) => `step number ${i} ${'x'.repeat(300)}`), '  ', ''] })], ctx)
    expect(it.details).toHaveLength(20)
    expect(it.details!.every((d) => d.length <= 200)).toBe(true)
  })
  it('dedupes near-identical top-level items, keeping the steps of both, and sorts low confidence last', () => {
    const out = validateItems(
      [
        cand({ text: 'Fix the launch page checklist', confidence: 'low', details: ['one step'] }),
        cand({ text: 'Send the invoice to the venue' }),
        cand({ text: 'Fix the launch page checklist', details: ['another step'] }),
      ],
      ctx,
    )
    expect(out).toHaveLength(2)
    expect(out[0].text).toBe('Send the invoice to the venue')
    expect(out[1].details).toEqual(['one step', 'another step'])
  })
  it('caps the list at 40', () => {
    const many = Array.from({ length: 60 }, (_, i) => cand({ text: `Unique task number ${i}${'abcdefghij'[i % 10]} ${i * 7919}` }))
    expect(validateItems(many, ctx).length).toBeLessThanOrEqual(40)
  })
})

describe('droppedCandidates', () => {
  it('reports candidates no merged item lists', () => {
    expect(droppedCandidates(['A1', 'A2', 'L1'], [{ from: ['A1', 'l1'] }])).toEqual(['A2'])
  })
})

describe('applyRosterRules (phase 1)', () => {
  it('clears owners that are the bot or not on the call, keeps chat-only suggesters', () => {
    const out = applyRosterRules(
      [
        { text: 'a', owner: 'Metalhead', suggestedBy: 'Nina Oregano' },
        { text: 'b', owner: 'Somebody Else', suggestedBy: 'rosa basil' },
        { text: 'c', owner: 'Tomas Crust', suggestedBy: null },
      ],
      names,
      BOTS,
    )
    expect(out.map((i) => [i.owner, i.suggestedBy])).toEqual([[null, 'Nina Oregano'], [null, 'rosa basil'], ['Tomas Crust', null]])
  })
})

describe('extractActionItems (stub model, synthetic call)', () => {
  const roster = buildRoster(markEcho(segments), names, BOTS)
  const L = (id: string) => roster.labelById.get(id)!
  const steps = ['Change the page title', 'Move the signup button', 'Replace the hero picture', 'Add date and city', 'Footer links in a new tab', 'Alt text on pictures', 'Shorten the intro', 'Link to the rules page']

  const passA: Candidate[] = [
    cand({ text: 'Launch page checklist', details: steps, ownerLabel: null, suggestedByLabel: L(HOST), quote: 'step one, the page title needs to say launch night', startMs: 6000 }),
    cand({ text: 'Show the new banner build', ownerLabel: L(TOMAS), suggestedByLabel: L(TOMAS), quote: 'i will show you the build of the new banner', startMs: 50_000 }),
    cand({ text: 'Attendee export', suggestedByLabel: L(HOST), startMs: 55_000 }),
    cand({ text: 'Export a csv of attendees', suggestedByLabel: L(HOST), startMs: 71_000 }),
    cand({ text: 'Reminder command for the weekly call', ownerLabel: L(BOT), suggestedByLabel: L(TOMAS), startMs: 84_000 }),
    cand({ text: 'Everyone reads the rules page', ownerGroup: true, suggestedByLabel: L(HOST), startMs: 92_000 }),
    cand({ text: 'Pizza party on the roof', suggestedByLabel: L(HOST), startMs: 98_000, confidence: 'low' }),
  ]
  const passB: MergedItem[] = [
    { ...passA[0], from: ['A1'] },
    { ...passA[1], from: ['A2'] },
    { ...cand({ text: 'Attendee export as a csv with name, city and event date', details: ['name', 'city', 'event date'], suggestedByLabel: L(NINA), startMs: 52_000 }), from: ['A3', 'A4'] },
    { ...passA[4], from: ['A5'] },
    { ...passA[5], from: ['A6'] },
  ]
  const runner = (): ModelRunner => {
    return (async (schema: unknown) => {
      return 'candidates' in (schema as { shape: object }).shape ? { candidates: passA } : { items: passB }
    }) as unknown as ModelRunner
  }
  const config = { botNames: BOTS, echo: true, chunkMinutes: 12 }

  it('produces the properties the plan asks for', async () => {
    const res = await extractActionItems({ segments, names, live: [], config }, runner())
    const byText = (s: string) => res.items.find((i) => i.text.startsWith(s))!
    expect(byText('Launch page checklist').details).toHaveLength(8)
    expect(res.items.every((i) => !isBotName(i.owner, BOTS))).toBe(true)
    expect(byText('Reminder command')).toMatchObject({ owner: null, kind: 'build' })
    expect(byText('Attendee export')).toMatchObject({ suggestedBy: 'Nina Oregano' })
    expect(res.items.filter((i) => /export/i.test(i.text))).toHaveLength(1)
    expect(byText('Show the new banner build')).toMatchObject({ owner: 'Tomas Crust', atMs: 50_000 })
    expect(byText('Everyone reads')).toMatchObject({ owner: EVERYONE_OWNER })
    expect(res.items.some((i) => /party/i.test(i.text))).toBe(false)
    expect(res.items.some((i) => i.owner === 'Pete Pesto' || i.suggestedBy === 'Pete Pesto')).toBe(false)
    expect(res.dropped).toEqual(['A7'])
    expect(res.candidates).toBe(7)
  })

  it('does not show the echoed speaker to the model', async () => {
    const seen: string[] = []
    const spy: ModelRunner = (async (schema: unknown, _s: string, prompt: string) => {
      seen.push(prompt)
      return 'candidates' in (schema as { shape: object }).shape ? { candidates: [] } : { items: [] }
    }) as unknown as ModelRunner
    await extractActionItems({ segments, names, live: [{ text: 'Order stickers', owner: null, speakerIds: [TOMAS] }], config }, spy)
    expect(seen[0]).not.toContain('Pete Pesto')
    expect(seen[1]).toContain('L1: Order stickers')
    expect(seen[1]).toContain(`by ${roster.labelById.get(TOMAS)} (found live`)
  })

  it('with live items only still runs the merge', async () => {
    const run = vi.fn(async (schema: { shape: object }) => ('candidates' in schema.shape ? { candidates: [] } : { items: [{ ...cand({ text: 'Order stickers' }), from: ['L1'] }] })) as unknown as ModelRunner
    const res = await extractActionItems({ segments, names, live: [{ text: 'Order stickers', owner: null, speakerIds: [] }], config }, run)
    expect(res.items.map((i) => i.text)).toEqual(['Order stickers'])
  })

  it('throws when the model fails, so the caller keeps the summary items', async () => {
    const boom: ModelRunner = (async () => {
      throw new Error('gateway down')
    }) as unknown as ModelRunner
    await expect(extractActionItems({ segments, names, live: [], config }, boom)).rejects.toThrow('gateway down')
  })
})

describe('"everyone on the call"', () => {
  it('never becomes a mention in a recap', () => {
    const people: RecapPeople = { speakers: [{ discordId: HOST, displayName: 'Rosa Basil' }, { discordId: TOMAS, displayName: 'Tomas Crust' }], members: [] }
    expect(mentionNames(EVERYONE_OWNER, people)).toBe(EVERYONE_OWNER)
  })
})

describe('switches', () => {
  it('only the production deploy reads the saved setting; the env var off always wins', () => {
    const s = fakeSettings({ 'calls.actionItemsRulesEnabled': true })
    expect(actionRulesConfigFrom(s, { VERCEL_ENV: 'preview' }).rules).toBe(false)
    expect(actionRulesConfigFrom(s, { VERCEL_ENV: 'production' }).rules).toBe(true)
    expect(actionRulesConfigFrom(s, { VERCEL_ENV: 'production', CALL_ACTION_ITEMS_RULES_ENABLED: 'off' }).rules).toBe(false)
    expect(actionRulesConfigFrom(fakeSettings({ 'calls.actionExtractEnabled': true }), { VERCEL_ENV: 'production', CALL_ACTION_EXTRACT_ENABLED: 'off' }).v2).toBe(false)
  })
})
