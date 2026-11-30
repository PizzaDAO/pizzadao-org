// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db')

import { prisma } from '@/app/lib/db'
import type { Settings } from '@/app/lib/settings'
import { SETTINGS, type SettingKey } from '@/app/lib/settings/registry'
import type { BandRadio, BandSnapshot, BandSong, RadioStatus } from './pizza-radio-band'
import { afterSongVote, closedMessage, decideOutcome, leaderOf, openMessage, pickCandidates, pushLeader, songVoteEligible, songVoteTick, type SongVoteDeps } from './song-vote'
import { songVoteTickWithRetick } from './song-vote-tick'

// ---- an in-memory stand-in for the two tables the vote touches --------------------------------
type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let polls: Row[]
let votes: Array<{ pollId: string; voterId: string; optionIndex: number }>
let session: Row | null
let otherSession: Row | null
let seq = 0

const matches = (row: Row, where: Row) =>
  Object.entries(where).every(([k, v]) => (v && typeof v === 'object' && 'gte' in v ? row[k] !== null && row[k] >= v.gte : row[k] === v))

function wireDb() {
  const p = vi.mocked(prisma.callLivePoll)
  p.findMany.mockImplementation((async (a: Row) => polls.filter((r) => matches(r, a.where))) as never)
  p.findFirst.mockImplementation((async (a: Row) => polls.find((r) => matches(r, a.where)) ?? null) as never)
  p.create.mockImplementation((async (a: Row) => {
    const row = { id: `poll-${++seq}0000000`, status: 'draft', pushedIndex: null, discordChannelId: null, discordMessageId: null, winnerIndex: null, outcome: null, ...a.data }
    polls.push(row)
    return { id: row.id }
  }) as never)
  p.update.mockImplementation((async (a: Row) => Object.assign(polls.find((r) => r.id === a.where.id)!, a.data)) as never)
  p.updateMany.mockImplementation((async (a: Row) => {
    const hit = polls.filter((r) => matches(r, a.where))
    hit.forEach((r) => Object.assign(r, a.data))
    return { count: hit.length }
  }) as never)
  vi.mocked(prisma.callLivePollVote.findMany).mockImplementation((async (a: Row) => votes.filter((v) => v.pollId === a.where.pollId)) as never)
  vi.mocked(prisma.callLiveSession.findUnique).mockImplementation((async () => session) as never)
  vi.mocked(prisma.callLiveSession.findFirst).mockImplementation((async () => otherSession) as never)
  vi.mocked(prisma.$transaction).mockImplementation((async (cb: (tx: unknown) => unknown) => cb(prisma)) as never)
  vi.mocked(prisma.$executeRaw).mockResolvedValue(0 as never)
}

const SONGS: BandSong[] = ['one', 'two', 'three', 'four', 'five'].map((n) => ({ id: `${n}.mp3`, title: n.toUpperCase(), durationMs: 180_000 }))

function settingsWith(over: Partial<Record<SettingKey, unknown>> = {}): Settings {
  return { readFailed: false, invalidKeys: [], isSet: (k) => k in over, get: ((k: SettingKey) => (k in over ? over[k] : SETTINGS[k].default)) as Settings['get'] }
}

const band = (o: Partial<BandSnapshot> = {}): BandSnapshot => ({ trackSeq: 1, trackId: 'one.mp3', title: 'ONE', elapsedMs: 10_000, durationMs: 180_000, endsInMs: 170_000, played: 1, maxSongs: null, playedIds: ['one.mp3'], queuedNext: null, ...o })

interface Fake {
  deps: SongVoteDeps
  status: RadioStatus | null
  queue: ReturnType<typeof vi.fn>
  post: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
  edit: ReturnType<typeof vi.fn>
  clock: { t: number }
  setBand: (b: BandSnapshot | null, over?: Partial<RadioStatus>) => void
}

function fake(over: Partial<Record<SettingKey, unknown>> = { 'calls.songVoteEnabled': true }, env: Record<string, string | undefined> = { VERCEL_ENV: 'production' }): Fake {
  const f = { status: { channelId: 'chan1', kind: 'band', band: band() } as RadioStatus | null, clock: { t: 1_000_000 } } as Fake
  f.queue = vi.fn(async () => 'ok' as const)
  f.post = vi.fn(async () => '555555555555555555')
  f.stop = vi.fn(async () => true)
  f.edit = vi.fn(async () => undefined)
  const radio: BandRadio = { live: true, status: async () => f.status, songs: async () => SONGS, queueNext: f.queue as never, stop: f.stop as never }
  let n = 0
  f.deps = { radio, now: () => f.clock.t, rng: () => [0.0, 0.0, 0.0][n++ % 3] + 0.01 * (n % 2), env, settings: settingsWith(over), post: f.post as never, edit: f.edit as never }
  f.setBand = (b, o = {}) => {
    f.status = { channelId: 'chan1', kind: 'band', band: b, ...o }
  }
  return f
}

const vote = (pollId: string, voterId: string, optionIndex: number) => {
  votes = votes.filter((v) => !(v.pollId === pollId && v.voterId === voterId))
  votes.push({ pollId, voterId, optionIndex })
}

beforeEach(() => {
  vi.clearAllMocks()
  polls = []
  votes = []
  seq = 0
  session = { channelId: 'chan1', endedAt: null, presence: [] }
  otherSession = null
  wireDb()
})

describe('pickCandidates / leaderOf / decideOutcome', () => {
  it('picks two distinct songs, never the current or an already played one', () => {
    for (let i = 0; i < 20; i++) {
      const pair = pickCandidates(SONGS, { currentId: 'one.mp3', playedIds: ['one.mp3', 'two.mp3'] }, Math.random)!
      expect(new Set(pair.map((s) => s.id)).size).toBe(2)
      expect(pair.map((s) => s.id)).not.toContain('one.mp3')
      expect(pair.map((s) => s.id)).not.toContain('two.mp3')
    }
  })
  it('falls back to the whole folder minus the current song, and gives up below two', () => {
    const pair = pickCandidates(SONGS, { currentId: 'one.mp3', playedIds: SONGS.map((s) => s.id) }, Math.random)!
    expect(pair.map((s) => s.id)).not.toContain('one.mp3')
    expect(pickCandidates(SONGS.slice(0, 2), { currentId: 'one.mp3', playedIds: [] }, Math.random)).toBeNull()
    expect(pickCandidates([], { currentId: null, playedIds: [] }, Math.random)).toBeNull()
  })
  it('the leader is the one with more votes, and a tie goes to the drawn option', () => {
    expect(leaderOf([2, 1], 1)).toBe(0)
    expect(leaderOf([0, 3], 0)).toBe(1)
    expect(leaderOf([2, 2], 1)).toBe(1)
    expect(leaderOf([0, 0], 0)).toBe(0)
  })
  it('the outcome follows what actually played', () => {
    const ids = ['a.mp3', 'b.mp3']
    expect(decideOutcome([2, 1], ids, 'a.mp3')).toEqual({ winnerIndex: 0, outcome: 'won' })
    expect(decideOutcome([0, 0], ids, 'b.mp3')).toEqual({ winnerIndex: 1, outcome: 'no-votes' })
    expect(decideOutcome([1, 1], ids, 'b.mp3')).toEqual({ winnerIndex: 1, outcome: 'tie' })
    expect(decideOutcome([3, 0], ids, 'zzz.mp3')).toEqual({ winnerIndex: null, outcome: 'not-played' })
    expect(decideOutcome([3, 0], ids, null)).toEqual({ winnerIndex: null, outcome: 'cancelled' })
  })
})

describe('eligibility', () => {
  const on = settingsWith()
  const presence = [
    { discordId: '1', inChannel: true, presentSec: 5 },
    { discordId: '2', inChannel: false, presentSec: 90 },
    { discordId: '3', inChannel: false, presentSec: 20 },
  ]
  it('in the channel, or there for a minute or more', () => {
    expect(songVoteEligible(presence, '1', on)).toBe(true)
    expect(songVoteEligible(presence, '2', on)).toBe(true)
  })
  it('left early, never seen, or no presence', () => {
    expect(songVoteEligible(presence, '3', on)).toBe(false)
    expect(songVoteEligible(presence, '9', on)).toBe(false)
    expect(songVoteEligible([], '1', on)).toBe(false)
    expect(songVoteEligible(null, '1', on)).toBe(false)
  })
  it('anyone when the setting is off', () => {
    expect(songVoteEligible([], '9', settingsWith({ 'calls.songVoteParticipantsOnly': false }))).toBe(true)
  })
})

describe('songVoteTick: off and harmless', () => {
  it('does nothing without a band section (older pizza-radio) or on the wrong channel or kind', async () => {
    for (const mk of [(f: Fake) => f.setBand(null), (f: Fake) => f.setBand(band(), { channelId: 'other' }), (f: Fake) => f.setBand(band(), { kind: 'other' })]) {
      const f = fake()
      mk(f)
      await songVoteTick('s1', f.deps)
      expect(polls).toHaveLength(0)
      expect(f.queue).not.toHaveBeenCalled()
      expect(f.post).not.toHaveBeenCalled()
    }
  })
  it('toggle off: no radio or Discord calls, and an open round is cancelled', async () => {
    const f = fake({})
    polls.push({ id: 'poll-open0001', sessionId: 's1', kind: 'song', status: 'open', options: ['A', 'B'], songIds: ['a', 'b'], trackSeq: 1, openedAt: new Date(1_000_000), discordChannelId: 'chan1', discordMessageId: '123456', question: 'Next song?' })
    const radioStatus = vi.spyOn(f.deps.radio, 'status')
    expect((await songVoteTick('s1', f.deps)).status).toBe('off')
    expect(radioStatus).not.toHaveBeenCalled()
    expect(f.queue).not.toHaveBeenCalled()
    expect(polls[0]).toMatchObject({ status: 'closed', outcome: 'cancelled' })
    expect(f.post).not.toHaveBeenCalled()
  })
  it('a preview with the env var on does not use the radio (no-op radio)', async () => {
    const f = fake({}, { VERCEL_ENV: 'preview', CALL_SONG_VOTE_ENABLED: '1' })
    f.deps.radio = { live: false, status: async () => null, songs: async () => [], queueNext: async () => 'failed', stop: async () => false }
    expect((await songVoteTick('s1', f.deps)).status).toBe('off')
    expect(f.post).not.toHaveBeenCalled()
  })
  it('the env kill switch wins over a saved ON', async () => {
    const f = fake({ 'calls.songVoteEnabled': true }, { VERCEL_ENV: 'production', CALL_SONG_VOTE_ENABLED: 'off' })
    expect((await songVoteTick('s1', f.deps)).status).toBe('off')
    expect(polls).toHaveLength(0)
  })
  it('never throws when the database or the radio fails', async () => {
    const f = fake()
    vi.mocked(prisma.callLivePoll.findMany).mockRejectedValue(new Error('db down'))
    await expect(songVoteTick('s1', f.deps)).resolves.toEqual({ status: 'error' })
    await expect(songVoteTickWithRetick('s1', f.deps, async () => undefined)).resolves.toBeUndefined()
  })
  it('an unreachable radio leaves an open round alone', async () => {
    const f = fake()
    polls.push({ id: 'poll-open0001', sessionId: 's1', kind: 'song', status: 'open', options: ['A', 'B'], songIds: ['a', 'b'], trackSeq: 1, openedAt: new Date(1_000_000) })
    f.status = null
    expect((await songVoteTick('s1', f.deps)).status).toBe('radio-unreachable')
    expect(polls[0].status).toBe('open')
  })
})

describe('songVoteTick: a round', () => {
  it('opens one round: queues the tie-break song first, then posts one message with two buttons', async () => {
    const f = fake()
    expect((await songVoteTick('s1', f.deps)).status).toBe('opened')
    expect(polls).toHaveLength(1)
    const r = polls[0]
    expect(r).toMatchObject({ kind: 'song', status: 'open', trackSeq: 1, createdBy: 'metalhead' })
    expect(r.songIds).toHaveLength(2)
    expect(r.songIds).not.toContain('one.mp3')
    expect(f.queue).toHaveBeenCalledTimes(1)
    expect(f.queue).toHaveBeenCalledWith({ channelId: 'chan1', id: r.songIds[r.tieBreakIndex], trackSeq: 1 })
    expect(r.pushedIndex).toBe(r.tieBreakIndex)
    expect(f.post).toHaveBeenCalledTimes(1)
    const [channel, body] = f.post.mock.calls[0]
    expect(channel).toBe('chan1')
    expect(body.allowed_mentions).toEqual({ parse: [] })
    expect(body.components[0].components.map((c: Row) => c.custom_id)).toEqual([`sv:${r.id}:0`, `sv:${r.id}:1`])
    expect(r.discordMessageId).toBe('555555555555555555')
    // The round closes at most 90 s after it opens, and before the song ends.
    expect(r.closesAt.getTime()).toBe(1_000_000 + 90_000)
  })
  it('closes before the song ends: closesAt = track end minus the lead', async () => {
    const f = fake()
    f.setBand(band({ endsInMs: 60_000 }))
    await songVoteTick('s1', f.deps)
    expect(polls[0].closesAt.getTime()).toBe(1_000_000 + 60_000 - 8_000)
  })
  it('a second tick on the same track opens nothing more', async () => {
    const f = fake()
    await songVoteTick('s1', f.deps)
    await songVoteTick('s1', f.deps)
    expect(polls).toHaveLength(1)
    expect(f.post).toHaveBeenCalledTimes(1)
  })
  it('overlapping ticks open only one round', async () => {
    const f = fake()
    const [a, b] = await Promise.all([songVoteTick('s1', f.deps), songVoteTick('s1', f.deps)])
    expect([a.status, b.status].sort()).toEqual(['busy', 'opened'])
    expect(polls).toHaveLength(1)
  })
  it('the transaction guard stops a second instance from opening the same round', async () => {
    const f = fake()
    await songVoteTick('s1', f.deps)
    // Another instance saw no round before the lock: the check under the lock finds it.
    vi.mocked(prisma.callLivePoll.findFirst).mockResolvedValueOnce(null as never).mockImplementationOnce((async () => polls[0]) as never)
    polls[0].status = 'closed'
    await songVoteTick('s1', f.deps)
    expect(polls).toHaveLength(1)
  })
  it('no round on the last song of a limited set, and none when there is too little time', async () => {
    const f = fake()
    f.setBand(band({ played: 3, maxSongs: 3 }))
    expect((await songVoteTick('s1', f.deps)).status).toBe('last-song')
    f.setBand(band({ endsInMs: 9_000 }))
    expect((await songVoteTick('s1', f.deps)).status).toBe('too-late')
    expect(polls).toHaveLength(0)
  })
  it('endless mode (no maxSongs) opens a round on every new track', async () => {
    const f = fake()
    await songVoteTick('s1', f.deps)
    polls[0].status = 'open'
    f.setBand(band({ trackSeq: 2, trackId: polls[0].songIds[0], played: 2, playedIds: ['one.mp3', polls[0].songIds[0]] }))
    await songVoteTick('s1', f.deps)
    expect(polls).toHaveLength(2)
    expect(polls[0].status).toBe('closed')
    expect(polls[1]).toMatchObject({ status: 'open', trackSeq: 2 })
  })
  it('no candidates: nothing opens when the folder has fewer than two other songs', async () => {
    const f = fake()
    f.deps.radio = { ...f.deps.radio, songs: async () => SONGS.slice(0, 2) }
    expect((await songVoteTick('s1', f.deps)).status).toBe('no-candidates')
  })
  it('a Discord failure still leaves a working round; a stale queue answer is tolerated', async () => {
    const f = fake()
    f.post.mockResolvedValue(null)
    f.queue.mockResolvedValue('stale')
    expect((await songVoteTick('s1', f.deps)).status).toBe('opened')
    expect(polls[0]).toMatchObject({ status: 'open', discordMessageId: null, pushedIndex: null })
  })
  it('asks for a re-tick just after the end when the song is about to finish', async () => {
    const f = fake()
    f.setBand(band({ endsInMs: 20_000 }))
    expect(await songVoteTick('s1', f.deps)).toMatchObject({ reTickInMs: 22_000 })
    const sleeps: number[] = []
    f.setBand(band({ endsInMs: 12_000, trackSeq: 7 }))
    await songVoteTickWithRetick('s1', f.deps, async (ms) => void sleeps.push(ms))
    expect(sleeps).toEqual([14_000])
  })
})

describe('closing and votes', () => {
  async function opened() {
    const f = fake()
    await songVoteTick('s1', f.deps)
    f.post.mockClear()
    f.queue.mockClear()
    return { f, r: polls[0] }
  }

  it('votes change the leader, and the new leader is queued once per change', async () => {
    const { f, r } = await opened()
    const other = r.tieBreakIndex === 0 ? 1 : 0
    vote(r.id, 'u1', other)
    expect(await pushLeader(r.id, f.deps)).toBe('ok')
    expect(f.queue).toHaveBeenLastCalledWith({ channelId: 'chan1', id: r.songIds[other], trackSeq: 1 })
    expect(await pushLeader(r.id, f.deps)).toBe('same')
    vote(r.id, 'u2', r.tieBreakIndex)
    // 1-1: the tie-break song leads again.
    expect(await pushLeader(r.id, f.deps)).toBe('ok')
    expect(f.queue).toHaveBeenLastCalledWith({ channelId: 'chan1', id: r.songIds[r.tieBreakIndex], trackSeq: 1 })
    expect(f.queue).toHaveBeenCalledTimes(2)
  })
  it('afterSongVote refreshes the buttons with counts (at most every 3 s)', async () => {
    const { f, r } = await opened()
    vote(r.id, 'u1', 0)
    await afterSongVote(r.id, f.deps)
    expect(f.edit).toHaveBeenCalledTimes(1)
    const body = f.edit.mock.calls[0][2]
    expect(body.components[0].components[0].label).toContain('(1)')
    await afterSongVote(r.id, f.deps)
    expect(f.edit).toHaveBeenCalledTimes(1)
    f.clock.t += 4_000
    await afterSongVote(r.id, f.deps)
    expect(f.edit).toHaveBeenCalledTimes(2)
  })
  it('the track change closes the round with the song that actually played, and edits the message', async () => {
    const { f, r } = await opened()
    vote(r.id, 'u1', 1)
    vote(r.id, 'u2', 1)
    vote(r.id, 'u3', 0)
    f.setBand(band({ trackSeq: 2, trackId: r.songIds[1], played: 2, playedIds: ['one.mp3', r.songIds[1]] }))
    await songVoteTick('s1', f.deps)
    expect(polls[0]).toMatchObject({ status: 'closed', winnerIndex: 1, outcome: 'won' })
    expect(f.edit).toHaveBeenCalledTimes(1)
    const [channel, message, body] = f.edit.mock.calls[0]
    expect([channel, message]).toEqual(['chan1', '555555555555555555'])
    expect(body.content).toContain('Now playing: **B**')
    expect(body.content).toContain('(1–2)')
    expect(body.components).toEqual([])
    expect(body.allowed_mentions).toEqual({ parse: [] })
  })
  it('nobody voted: the random pick played and is reported as such', async () => {
    const { f, r } = await opened()
    f.setBand(band({ trackSeq: 2, trackId: r.songIds[r.tieBreakIndex], played: 2, playedIds: ['one.mp3'] }))
    await songVoteTick('s1', f.deps)
    expect(polls[0]).toMatchObject({ outcome: 'no-votes', winnerIndex: r.tieBreakIndex })
    expect(f.edit.mock.calls[0][2].content).toContain('No votes, picked at random')
  })
  it('skipped tracks (a missed tick) record unknown instead of guessing from the wrong track', async () => {
    const { f, r } = await opened()
    f.setBand(band({ trackSeq: 3, trackId: r.songIds[0], played: 3 }))
    await songVoteTick('s1', f.deps)
    expect(polls[0]).toMatchObject({ status: 'closed', outcome: 'unknown', winnerIndex: null })
    expect(decideOutcome([1, 0], r.songIds, r.songIds[0], true).outcome).toBe('unknown')
  })
  it('a restart whose counter already passed the old round cancels it instead of recording unknown', async () => {
    const { f, r } = await opened()
    f.clock.t += 600_000
    f.setBand(band({ trackSeq: 5, trackId: 'five.mp3', elapsedMs: 5_000, played: 5, playedIds: ['two.mp3', 'three.mp3', 'four.mp3', 'five.mp3'] }))
    await songVoteTick('s1', f.deps)
    expect(polls[0]).toMatchObject({ status: 'closed', outcome: 'cancelled', winnerIndex: null })
    expect(r.id).toBe(polls[0].id)
  })
  it('a restarted band (track counter back at 1) cancels the old round and opens a fresh one', async () => {
    const f = fake()
    f.setBand(band({ trackSeq: 4, trackId: 'one.mp3', playedIds: ['one.mp3'] }))
    await songVoteTick('s1', f.deps)
    expect(polls[0].trackSeq).toBe(4)
    f.clock.t += 120_000
    f.setBand(band({ trackSeq: 1, elapsedMs: 3_000 }))
    await songVoteTick('s1', f.deps)
    expect(polls[0]).toMatchObject({ status: 'closed', outcome: 'cancelled' })
    expect(polls).toHaveLength(2)
    expect(polls[1]).toMatchObject({ status: 'open', trackSeq: 1 })
  })
  it('re-posts the Discord message for an open round that has none', async () => {
    const f = fake()
    f.post.mockResolvedValueOnce(null)
    await songVoteTick('s1', f.deps)
    expect(polls[0].discordMessageId).toBeNull()
    f.post.mockResolvedValue('777777777777777777')
    await songVoteTick('s1', f.deps)
    expect(polls[0].discordMessageId).toBe('777777777777777777')
    expect(f.post).toHaveBeenCalledTimes(2)
    await songVoteTick('s1', f.deps)
    expect(f.post).toHaveBeenCalledTimes(2)
  })
  it('a tie is recorded as a tie', async () => {
    const { f, r } = await opened()
    vote(r.id, 'u1', 0)
    vote(r.id, 'u2', 1)
    f.setBand(band({ trackSeq: 2, trackId: r.songIds[r.tieBreakIndex], played: 2 }))
    await songVoteTick('s1', f.deps)
    expect(polls[0].outcome).toBe('tie')
  })
  it('a played song that was neither option is not-played', async () => {
    const { f } = await opened()
    f.setBand(band({ trackSeq: 2, trackId: 'zzz.mp3', played: 2 }))
    await songVoteTick('s1', f.deps)
    expect(polls[0]).toMatchObject({ outcome: 'not-played', winnerIndex: null })
  })
  it('a band stopped mid-round is cancelled with an edit', async () => {
    const { f } = await opened()
    f.setBand(null)
    await songVoteTick('s1', f.deps)
    expect(polls[0]).toMatchObject({ status: 'closed', outcome: 'cancelled' })
    expect(f.edit.mock.calls[0][2].content).toContain('Vote ended')
  })
  it('self-heals a lost push: the leader is queued again when pizza-radio reports something else', async () => {
    const { f, r } = await opened()
    f.setBand(band({ queuedNext: null }))
    await songVoteTick('s1', f.deps)
    expect(f.queue).toHaveBeenCalledWith({ channelId: 'chan1', id: r.songIds[r.tieBreakIndex], trackSeq: 1 })
    f.queue.mockClear()
    f.setBand(band({ queuedNext: r.songIds[r.tieBreakIndex] }))
    await songVoteTick('s1', f.deps)
    expect(f.queue).not.toHaveBeenCalled()
  })
  it('pushLeader does nothing for a closed round', async () => {
    const { f, r } = await opened()
    r.status = 'closed'
    expect(await pushLeader(r.id, f.deps)).toBe('closed')
    expect(f.queue).not.toHaveBeenCalled()
  })
})

describe('messages', () => {
  const view = { id: 'poll12345678', question: 'Next song?', titles: ['Alpha *x*', 'Beta @everyone'] as [string, string], counts: [2, 1] as [number, number] }
  it('escapes markdown and mentions in song titles', () => {
    const m = openMessage(view, new Date(1_700_000_000_000))
    expect(m.content).toContain('Alpha \\*x\\*')
    expect(m.content).not.toContain('@everyone')
    expect(m.content).toContain('<t:1700000000:R>')
    expect(m.allowed_mentions).toEqual({ parse: [] })
  })
  it('the closed edit drops the buttons', () => {
    expect(closedMessage(view, { winnerIndex: 0, outcome: 'won' }).components).toEqual([])
  })
})

describe('the end of the call stops the music', () => {
  it('stops the band, and closes an open round, when the session ended (vote on)', async () => {
    const f = fake()
    await songVoteTick('s1', f.deps)
    session = { channelId: 'chan1', endedAt: new Date(f.clock.t - 1_000), presence: [] }
    expect((await songVoteTick('s1', f.deps, { stopOnEnd: true })).status).toBe('stopped')
    expect(f.stop).toHaveBeenCalledWith({ channelId: 'chan1' })
    expect(polls[0]).toMatchObject({ status: 'closed', outcome: 'cancelled' })
  })
  it('does nothing to the radio when the vote is off, nothing plays, or it plays elsewhere', async () => {
    session = { channelId: 'chan1', endedAt: new Date(999_000), presence: [] }
    const off = fake({})
    await songVoteTick('s1', off.deps, { stopOnEnd: true })
    expect(off.stop).not.toHaveBeenCalled()
    const none = fake()
    none.setBand(null)
    await songVoteTick('s1', none.deps, { stopOnEnd: true })
    const other = fake()
    other.setBand(band(), { channelId: 'other' })
    await songVoteTick('s1', other.deps, { stopOnEnd: true })
    expect(none.stop).not.toHaveBeenCalled()
    expect(other.stop).not.toHaveBeenCalled()
  })
  it('a long-ended session (a late heartbeat) never stops a later band; a failed stop is reported, not thrown', async () => {
    const f = fake()
    session = { channelId: 'chan1', endedAt: new Date(f.clock.t - 11 * 60_000), presence: [] }
    await songVoteTick('s1', f.deps, { stopOnEnd: true })
    expect(f.stop).not.toHaveBeenCalled()
    session = { channelId: 'chan1', endedAt: new Date(f.clock.t - 1_000), presence: [] }
    f.stop.mockResolvedValue(false)
    expect((await songVoteTick('s1', f.deps, { stopOnEnd: true })).status).toBe('stop-failed')
  })
  it('a re-tick (no stopOnEnd) never stops the band, even for an ended session', async () => {
    const f = fake()
    session = { channelId: 'chan1', endedAt: new Date(f.clock.t - 1_000), presence: [] }
    await songVoteTick('s1', f.deps)
    expect(f.stop).not.toHaveBeenCalled()
  })
  it('back-to-back calls in one channel: another open call, or one that started after this ended, keeps the band', async () => {
    const f = fake()
    session = { channelId: 'chan1', endedAt: new Date(f.clock.t - 1_000), presence: [] }
    otherSession = { sessionId: 's2' }
    expect((await songVoteTick('s1', f.deps, { stopOnEnd: true })).status).toBe('channel-in-use')
    expect(f.stop).not.toHaveBeenCalled()
    const q = vi.mocked(prisma.callLiveSession.findFirst).mock.calls[0][0] as Row
    expect(q.where).toMatchObject({ channelId: 'chan1', NOT: { sessionId: 's1' } })
    expect(q.where.OR).toEqual([{ endedAt: null }, { startedAt: { gt: session.endedAt } }])
    otherSession = null
    expect((await songVoteTick('s1', f.deps, { stopOnEnd: true })).status).toBe('stopped')
  })
})

describe('re-tick budget', () => {
  it('caps the wait to the route duration and skips the re-tick when no time is left', async () => {
    const f = fake()
    f.setBand(band({ endsInMs: 20_000 }))
    const sleeps: number[] = []
    let t = 0
    await songVoteTickWithRetick('s1', f.deps, async (ms) => void sleeps.push(ms), () => (t += 0))
    expect(sleeps).toEqual([22_000])
    sleeps.length = 0
    f.setBand(band({ endsInMs: 20_000, trackSeq: 9 }))
    let calls = 0
    // The first tick "took" 50 s: 60 - 50 - 12 < 0, so no second tick.
    await songVoteTickWithRetick('s1', f.deps, async (ms) => void sleeps.push(ms), () => (calls++ === 0 ? 0 : 50_000))
    expect(sleeps).toEqual([])
    sleeps.length = 0
    calls = 0
    // 40 s used: the wait is cut to 60 - 40 - 12 = 8 s.
    await songVoteTickWithRetick('s1', f.deps, async (ms) => void sleeps.push(ms), () => (calls++ === 0 ? 0 : 40_000))
    expect(sleeps).toEqual([8_000])
  })
})

describe('pushLeader locking', () => {
  it('reads, queues and writes under a per-round advisory lock', async () => {
    const f = fake()
    await songVoteTick('s1', f.deps)
    const r = polls[0]
    vote(r.id, 'u1', r.tieBreakIndex === 0 ? 1 : 0)
    vi.mocked(prisma.$executeRaw).mockClear()
    vi.mocked(prisma.$transaction).mockClear()
    await pushLeader(r.id, f.deps)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1)
    expect(vi.mocked(prisma.$executeRaw).mock.invocationCallOrder[0]).toBeLessThan(f.queue.mock.invocationCallOrder[f.queue.mock.invocationCallOrder.length - 1])
  })
  it('the network call happens outside the transaction, and the save is a compare-and-set', async () => {
    const f = fake()
    await songVoteTick('s1', f.deps)
    const r = polls[0]
    vote(r.id, 'u1', r.tieBreakIndex === 0 ? 1 : 0)
    let inTx = false
    let queuedInTx = false
    vi.mocked(prisma.$transaction).mockImplementation((async (cb: (tx: unknown) => unknown) => {
      inTx = true
      try {
        return await cb(prisma)
      } finally {
        inTx = false
      }
    }) as never)
    f.queue.mockImplementation(async () => {
      queuedInTx = inTx
      return 'ok'
    })
    await pushLeader(r.id, f.deps)
    expect(queuedInTx).toBe(false)
    expect(prisma.callLivePoll.updateMany).toHaveBeenLastCalledWith({ where: { id: r.id, status: 'open', pushedIndex: r.tieBreakIndex }, data: { pushedIndex: r.tieBreakIndex === 0 ? 1 : 0 } })
  })
})
