// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db')
const access = vi.fn()
vi.mock('./live-access', () => ({ liveAccess: (...a: unknown[]) => access(...a) }))

import { prisma } from '@/app/lib/db'
import type { Settings } from '@/app/lib/settings'
import { SETTINGS, type SettingKey } from '@/app/lib/settings/registry'
import { EMPTY_POST_FILTER } from './post-filters'
import { clearQaCache } from './live-qa'
import { clearLiveViewCache, memberLiveView, parseCursor, publicLiveView, stoppedByOrder } from './live-view'

function fakeSettings(over: Partial<Record<SettingKey, unknown>> = {}): Settings {
  return { readFailed: false, invalidKeys: [], isSet: (k) => k in over, get: ((k: SettingKey) => (k in over ? over[k] : SETTINGS[k].default)) as Settings['get'] }
}
const ON = fakeSettings({ 'calls.liveViewEnabled': true, 'calls.liveStreamLinks': 'ops = https://x.com/i/broadcasts/fallback' })
const NOW = 1_700_000_100_000
const filterOk = async () => EMPTY_POST_FILTER

const session = {
  sessionId: 'evt-1',
  eventName: 'Ops call',
  crewId: 'ops',
  crewLabel: 'Ops',
  streamLink: null,
  streamLinkOverride: null,
  startedAt: new Date(NOW - 600_000),
  presence: [
    { discordId: '111111111111111', displayName: 'Ann', presentSec: 600, inChannel: true },
    { discordId: '222222222222222', displayName: 'Bob', presentSec: 120, inChannel: true },
    { discordId: '333333333333333', displayName: 'Cy', presentSec: 60, inChannel: false },
    { discordId: '444444444444444', displayName: 'Speaker 3', presentSec: 60, inChannel: true },
  ],
}
const second = { ...session, sessionId: 'evt-2', eventName: 'LATAM call', crewId: 'latam', crewLabel: 'LATAM', startedAt: new Date(NOW - 300_000), presence: [{ discordId: '555555555555555', displayName: 'Dee', presentSec: 30, inChannel: true }] }
const item = (id: string, over: Record<string, unknown> = {}) => ({ id, sessionId: 'evt-1', text: `item ${id}`, owner: null, source: 'speech', speakerIds: ['111111111111111'], createdAt: new Date(NOW - 1000), ...over })

beforeEach(() => {
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.clearAllMocks()
  clearLiveViewCache()
  clearQaCache()
  vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([session] as never)
  vi.mocked(prisma.callLiveItem.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.callLiveChunk.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.attendanceSummary.findMany).mockResolvedValue([{ discordId: '111111111111111', memberId: 'm-ann' }] as never)
  vi.mocked(prisma.callLiveQuestion.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.callLivePoll.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.callLiveQuestionVote.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.callLivePollVote.findMany).mockResolvedValue([] as never)
  access.mockResolvedValue({ actionItems: { visible: true, minLevel: 4 }, host: false })
})

const view = (over: { settings?: Settings; cursors?: Map<string, string>; filter?: () => Promise<never> | Promise<typeof EMPTY_POST_FILTER>; who?: string; now?: number } = {}) =>
  memberLiveView(over.settings ?? ON, { discordId: over.who ?? 'me' }, over.cursors ?? new Map(), { now: over.now ?? NOW, postFilter: (over.filter ?? filterOk) as never })

describe('public endpoint payload', () => {
  it('has title, crew, start, stream link and head count only: no names or member ids', async () => {
    const out = await publicLiveView(ON, NOW)
    expect(out.calls).toEqual([{ sessionId: 'evt-1', title: 'Ops call', crewLabel: 'Ops', crewId: 'ops', startedAt: session.startedAt.toISOString(), streamLink: 'https://x.com/i/broadcasts/fallback', presentCount: 3, recordingEnded: false }])
    const json = JSON.stringify(out)
    for (const leak of ['Ann', 'Bob', 'Cy', '111111111111111', 'presence', 'm-ann']) expect(json).not.toContain(leak)
  })
  it('says when the recording ended but the call is still live', async () => {
    vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([{ ...session, recordingEndedAt: new Date(NOW - 60_000) }] as never)
    expect((await publicLiveView(ON, NOW)).calls[0].recordingEnded).toBe(true)
  })
  it('is empty when nothing is live or the live view is off', async () => {
    vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([] as never)
    expect((await publicLiveView(ON, NOW)).calls).toEqual([])
    vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([session] as never)
    expect((await publicLiveView(fakeSettings({}), NOW)).calls).toEqual([])
  })
  it('lists every live call', async () => {
    vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([second, session] as never)
    expect((await publicLiveView(ON, NOW)).calls.map((c) => c.title)).toEqual(['LATAM call', 'Ops call'])
  })
  it('a host override wins, then the link from the call chat, then the crew setting', async () => {
    vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([{ ...session, streamLink: 'https://x.com/i/broadcasts/chat' }] as never)
    expect((await publicLiveView(ON, NOW)).calls[0].streamLink).toBe('https://x.com/i/broadcasts/chat')
    vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([{ ...session, streamLink: 'https://x.com/i/broadcasts/chat', streamLinkOverride: 'https://x.com/i/broadcasts/host' }] as never)
    expect((await publicLiveView(ON, NOW)).calls[0].streamLink).toBe('https://x.com/i/broadcasts/host')
  })
})

describe('member endpoint payload', () => {
  it('lists people in the channel with minutes and a profile link only for known members', async () => {
    const out = await view()
    const call = out.calls[0]
    expect(call.present.map((p) => p.name)).toEqual(['Ann', 'Bob', 'Speaker 3'])
    expect(call.present[0]).toEqual({ name: 'Ann', memberId: 'm-ann', minutes: 10, pfpUrl: '/pfp/default.png' })
    expect(call.present[1].memberId).toBeNull()
    expect(call.present.some((p) => p.name === 'Cy')).toBe(false) // left the call
    expect(call.presentCount).toBe(3)
  })

  it('returns every live call, each with its own people and items', async () => {
    vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([second, session] as never)
    const out = await view()
    expect(out.calls.map((c) => c.sessionId)).toEqual(['evt-2', 'evt-1'])
    expect(out.calls[0].present.map((p) => p.name)).toEqual(['Dee'])
    expect(vi.mocked(prisma.callLiveItem.findMany).mock.calls.map((c) => (c[0] as { where: { sessionId: string } }).where.sessionId).sort()).toEqual(['evt-1', 'evt-2'])
  })

  it('returns who suggested each item (first speaker), never a generic "Speaker N", with a link when known', async () => {
    vi.mocked(prisma.callLiveItem.findMany).mockResolvedValue([item('a'), item('b', { speakerIds: ['444444444444444'] }), item('c', { speakerIds: [] })] as never)
    const out = await view()
    expect(out.calls[0].items.map((i) => i.suggestedBy)).toEqual([{ name: 'Ann', memberId: 'm-ann' }, null, null])
  })

  it('falls back to the transcript line name when the speaker has no name in the heartbeat', async () => {
    vi.mocked(prisma.callLiveItem.findMany).mockResolvedValue([item('a', { speakerIds: ['666666666666666'] })] as never)
    vi.mocked(prisma.callLiveChunk.findMany).mockResolvedValue([{ segments: [{ discordId: '666666666666666', name: 'Eli', text: 'x' }] }] as never)
    expect((await view()).calls[0].items[0].suggestedBy).toEqual({ name: 'Eli', memberId: null })
  })

  it('uses the member name when the call has no name for the speaker, and credits nobody when several speakers are possible', async () => {
    vi.mocked(prisma.callLiveItem.findMany).mockResolvedValue([item('a', { speakerIds: ['777777777777777'] }), item('b', { speakerIds: ['111111111111111', '222222222222222'] })] as never)
    vi.mocked(prisma.member.findMany).mockResolvedValue([{ id: 'm-zed', discordId: '777777777777777', name: 'Zed' }] as never)
    const out = await view()
    expect(out.calls[0].items.map((i) => i.suggestedBy?.name ?? null)).toEqual(['Zed', null])
  })

  it('leaves excluded accounts (bots) out of the present list and every head count', async () => {
    const withBot = fakeSettings({ 'calls.liveViewEnabled': true, 'calls.attendanceExcludeIds': '444444444444444' })
    const out = await view({ settings: withBot })
    expect(out.calls[0].present.map((p) => p.name)).toEqual(['Ann', 'Bob'])
    expect(out.calls[0].presentCount).toBe(2)
    const pub = await publicLiveView(withBot, NOW)
    expect(pub.calls[0].presentCount).toBe(2)
  })

  it('has no crew context when the post filter cannot be read', async () => {
    const out = await view({ filter: (async () => { throw new Error('x') }) as never })
    expect(out.calls[0].crew).toBeNull()
  })

  it('carries the crew id for the crew page link', async () => {
    expect((await view()).calls[0].crewId).toBe('ops')
  })

  it('cursor is (createdAt, id): only newer items, and same-millisecond rows are not skipped', async () => {
    const t = NOW - 1000
    vi.mocked(prisma.callLiveItem.findMany).mockResolvedValue([item('a', { createdAt: new Date(t - 5000) }), item('b', { createdAt: new Date(t) }), item('c', { createdAt: new Date(t) })] as never)
    const first = await view()
    expect(first.calls[0].items.map((i) => i.id)).toEqual(['a', 'b', 'c'])
    expect(first.calls[0].itemsCursor).toBe(`${t}~c`)
    clearLiveViewCache()
    // a later poll that has seen only "b" at that millisecond still gets "c"
    const next = await view({ cursors: new Map([['evt-1', `${t}~b`]]) })
    expect(next.calls[0].items.map((i) => i.id)).toEqual(['c'])
    clearLiveViewCache()
    const done = await view({ cursors: new Map([['evt-1', first.calls[0].itemsCursor!]]) })
    expect(done.calls[0].items).toEqual([])
    expect(done.calls[0].itemsCursor).toBe(`${t}~c`)
    expect(parseCursor(`${t}~c`)).toEqual({ ms: t, id: 'c' })
    expect(parseCursor('junk')).toBeNull()
  })

  it('locks the action items below calls.actionItemsMinLevel; names are still shown', async () => {
    access.mockResolvedValue({ actionItems: { visible: false, minLevel: 4 }, host: false })
    vi.mocked(prisma.callLiveItem.findMany).mockResolvedValue([item('a')] as never)
    const out = await view()
    expect(out.calls[0].itemsLocked).toBe(4)
    expect(out.calls[0].items).toEqual([])
    expect(out.calls[0].present.length).toBeGreaterThan(0)
  })

  it('drops items with a blocked term, and shows no items, questions or polls when the private filter cannot be read', async () => {
    vi.mocked(prisma.callLiveItem.findMany).mockResolvedValue([item('a', { text: 'plan the secret thing' }), item('b')] as never)
    const filtered = await view({ filter: async () => ({ ...EMPTY_POST_FILTER, blockedTerms: ['secret'] }) })
    expect(filtered.calls[0].items.map((i) => i.id)).toEqual(['b'])
    clearLiveViewCache()
    const failed = await view({ filter: async () => { throw new Error('down') } })
    expect(failed.calls[0].items).toEqual([])
    expect(failed.calls[0].questions).toEqual([])
    expect(failed.calls[0].polls).toEqual([])
  })

  it('says nothing is live when there is no session', async () => {
    vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([] as never)
    const out = await view()
    expect(out.calls).toEqual([])
  })
})

describe('updatesButton', () => {
  const checklistCall = { ...session, crewId: 'community_call' }
  const hostChecklist = 'calls.hostChecklist' as SettingKey
  const withUpdates = (on: boolean) => fakeSettings({ 'calls.liveViewEnabled': true, [hostChecklist]: '0:00 | Welcome', 'calls.updatesEnabled': on })
  const flag = async (settings: Settings) => (await view({ settings })).calls[0].updatesButton
  beforeEach(() => vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([checklistCall] as never))
  it('is true for a host on the checklist call when updates are on', async () => {
    access.mockResolvedValue({ actionItems: { visible: true, minLevel: 4 }, host: true, checklist: true })
    expect(await flag(withUpdates(true))).toBe(true)
  })
  it('is false for a non-host, a checklist-level member, and when updates are off', async () => {
    access.mockResolvedValue({ actionItems: { visible: true, minLevel: 4 }, host: false, checklist: false })
    expect(await flag(withUpdates(true))).toBe(false)
    access.mockResolvedValue({ actionItems: { visible: true, minLevel: 4 }, host: false, checklist: true })
    expect(await flag(withUpdates(true))).toBe(false)
    access.mockResolvedValue({ actionItems: { visible: true, minLevel: 4 }, host: true, checklist: true })
    expect(await flag(withUpdates(false))).toBe(false)
  })
})

describe('scheduleButton', () => {
  const checklistCall = { ...session, crewId: 'community_call' }
  const settingsWith = (updates: boolean, schedule: boolean) =>
    fakeSettings({ 'calls.liveViewEnabled': true, ['calls.hostChecklist' as SettingKey]: '0:00 | Remind everyone about the calendar', 'calls.updatesEnabled': updates, 'calls.updatesScheduleChatEnabled': schedule })
  const flag = async (settings: Settings) => (await view({ settings })).calls[0].scheduleButton
  beforeEach(() => vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([checklistCall] as never))
  it('is true only for a host on the checklist call with updates and the calendar switch both on', async () => {
    access.mockResolvedValue({ actionItems: { visible: true, minLevel: 4 }, host: true, checklist: true })
    expect(await flag(settingsWith(true, true))).toBe(true)
    expect(await flag(settingsWith(true, false))).toBe(false)
    expect(await flag(settingsWith(false, true))).toBe(false)
    access.mockResolvedValue({ actionItems: { visible: true, minLevel: 4 }, host: false, checklist: true })
    expect(await flag(settingsWith(true, true))).toBe(false)
  })
})

describe('xAmplify and kitchenButton', () => {
  const checklistCall = { ...session, crewId: 'community_call', eventId: '77', channelId: 'chan', streamLink: 'https://x.com/pizzadao/status/9' }
  const settingsWith = (over: Record<string, unknown>) =>
    fakeSettings({ 'calls.liveViewEnabled': true, ['calls.hostChecklist' as SettingKey]: '0:00 | Amplify the stream on X', 'calls.liveAnnounceXTemplate': 'Live!', 'calls.kitchenChannelId': '123456789012345678', ...over } as never)
  const call = async (settings: Settings) => (await view({ settings })).calls[0]
  beforeEach(() => vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([checklistCall] as never))
  it('xAmplify is set only for a host, with the switch on and a stream link', async () => {
    access.mockResolvedValue({ actionItems: { visible: true, minLevel: 4 }, host: true, checklist: true })
    const on = (await call(settingsWith({ 'calls.xIntentButtonsEnabled': true }))).xAmplify
    expect(on?.post).toContain('https://x.com/intent/post?')
    expect(on?.repost).toBe('https://x.com/intent/retweet?tweet_id=9')
    expect((await call(settingsWith({ 'calls.xIntentButtonsEnabled': false }))).xAmplify).toBeNull()
    vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([{ ...checklistCall, streamLink: null }] as never)
    expect((await call(settingsWith({ 'calls.xIntentButtonsEnabled': true }))).xAmplify).toBeNull()
    vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([checklistCall] as never)
    access.mockResolvedValue({ actionItems: { visible: true, minLevel: 4 }, host: false, checklist: true })
    expect((await call(settingsWith({ 'calls.xIntentButtonsEnabled': true }))).xAmplify).toBeNull()
  })
  it('kitchenButton needs a host, the switch and a kitchen channel', async () => {
    access.mockResolvedValue({ actionItems: { visible: true, minLevel: 4 }, host: true, checklist: true })
    expect((await call(settingsWith({ 'calls.kitchenButtonEnabled': true }))).kitchenButton).toBe(true)
    expect((await call(settingsWith({ 'calls.kitchenButtonEnabled': false }))).kitchenButton).toBe(false)
    expect((await call(settingsWith({ 'calls.kitchenButtonEnabled': true, 'calls.kitchenChannelId': '' }))).kitchenButton).toBe(false)
    access.mockResolvedValue({ actionItems: { visible: true, minLevel: 4 }, host: false, checklist: true })
    expect((await call(settingsWith({ 'calls.kitchenButtonEnabled': true }))).kitchenButton).toBe(false)
  })
  it('treasuryButton needs a host, the public treasury switch and a wallet', async () => {
    access.mockResolvedValue({ actionItems: { visible: true, minLevel: 4 }, host: true, checklist: true })
    const wallet = 'Main | 0xBA5E28a2D1C8cF67Ac9E0dfc850DC8b7b21A4DE2 | base'
    expect((await call(settingsWith({ 'treasury.publicEnabled': true, 'treasury.wallets': wallet }))).treasuryButton).toBe(true)
    expect((await call(settingsWith({ 'treasury.publicEnabled': false, 'treasury.wallets': wallet }))).treasuryButton).toBe(false)
    expect((await call(settingsWith({ 'treasury.publicEnabled': true, 'treasury.wallets': '' }))).treasuryButton).toBe(false)
    access.mockResolvedValue({ actionItems: { visible: true, minLevel: 4 }, host: false, checklist: true })
    expect((await call(settingsWith({ 'treasury.publicEnabled': true, 'treasury.wallets': wallet }))).treasuryButton).toBe(false)
  })
})

describe('polling cost', () => {
  it('builds the session-wide view once per ~3 s for all viewers; a viewer adds only their own votes', async () => {
    vi.mocked(prisma.callLiveItem.findMany).mockResolvedValue([item('a')] as never)
    await view({ who: 'u1' })
    await view({ who: 'u2', now: NOW + 1000 })
    await view({ who: 'u3', now: NOW + 2000 })
    expect(prisma.callLiveItem.findMany).toHaveBeenCalledTimes(1)
    expect(prisma.callLiveQuestion.findMany).toHaveBeenCalledTimes(1)
    expect(prisma.callLivePoll.findMany).toHaveBeenCalledTimes(2) // host polls + song rounds, once for all viewers
    expect(prisma.attendanceSummary.findMany).toHaveBeenCalledTimes(1) // profile ids once for everyone
    expect(prisma.callLiveQuestionVote.findMany).toHaveBeenCalledTimes(3) // own votes, per viewer
    expect(vi.mocked(prisma.callLiveQuestionVote.findMany).mock.calls[2][0]).toMatchObject({ where: { voterId: 'u3' } })
    await view({ who: 'u4', now: NOW + 3500 })
    expect(prisma.callLiveItem.findMany).toHaveBeenCalledTimes(2)
  })
})

describe('stopped by', () => {
  const P = (discordId: string, presentSec: number, inChannel: boolean, leftAt?: number | null) => ({ discordId, presentSec, inChannel, leftAt })
  it('orders people who left, most recent first, unknown times last, and drops bots and anyone in the call', () => {
    const out = stoppedByOrder([P('1', 60, false, 100), P('2', 900, false, 300), P('3', 600, false), P('4', 60, true), P('5', 60, false, 500), P('6', 120, false)], new Set(['5']))
    expect(out.map((p) => p.discordId)).toEqual(['2', '1', '3', '6'])
  })
  it('lists the gone people in the member payload with minutes and time since leaving; a rejoiner is only in present', async () => {
    const out = await view()
    expect(out.calls[0].stoppedBy.map((p) => p.name)).toEqual(['Cy'])
    expect(out.calls[0].stoppedBy[0]).toMatchObject({ minutes: 1, leftMinutesAgo: null, memberId: null })
    const withTime = { ...session, presence: [...session.presence.slice(0, 2), { ...session.presence[2], leftAt: NOW - 125_000 }] }
    vi.mocked(prisma.callLiveSession.findMany).mockResolvedValue([withTime] as never)
    clearLiveViewCache()
    const out2 = await view()
    expect(out2.calls[0].stoppedBy[0].leftMinutesAgo).toBe(2)
    expect(out2.calls[0].present.some((p) => p.name === 'Cy')).toBe(false)
  })
})
