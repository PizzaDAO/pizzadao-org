/**
 * The live song vote (plans/ricotta-93158.md). While the house band plays at the start of a call, every
 * song gets a round: two random band songs, voted on in the call chat (Discord buttons) and on /calls/live.
 *
 * The core idea: the vote leader is always queued on pizza-radio. A round opens with the pre-drawn tie-break
 * song already queued, and every vote that changes the leader queues the new leader. When the track ends
 * pizza-radio plays whatever is queued, so the track change itself is the real close and nothing needs an
 * exact timer. A late heartbeat only delays when the next round OPENS, never which song plays.
 *
 * The tick (songVoteTick) rides on the recorder heartbeat: it closes the finished round (the winner is what
 * pizza-radio reports it actually played), then opens the next. Off unless calls.songVoteEnabled (production
 * only); previews never talk to pizza-radio or Discord. It never throws.
 */
import { prisma } from '@/app/lib/db'
import { loadSettings, type Settings } from '@/app/lib/settings'
import { resolveToggle } from '@/app/lib/settings/toggles'
import { editDiscordMessage, postDiscordMessage } from '@/app/lib/discord-rest'
import { bandRadio, type BandRadio, type BandSnapshot, type BandSong } from './pizza-radio-band'
import { LiveQaError, cleanLine, votePoll } from './live-qa'
export { songVoteEligible, SONG_PRESENCE_MIN_SEC, type PresenceEntry } from './song-vote-eligible'

type Env = Record<string, string | undefined>

/** A round needs at least this long to be worth opening. */
const MIN_ROUND_MS = 5_000
/** When the track ends within this window, the heartbeat waits for the end and ticks once more. */
export const RETICK_WINDOW_MS = 25_000
export const RETICK_AFTER_END_MS = 2_000
const DISCORD_TIMEOUT_MS = 8_000
const SONG_CREATED_BY = 'metalhead'
const LABELS = ['A', 'B'] as const

// ---- pure helpers ----------------------------------------------------------------------------

/** Two distinct songs: not the current one and not already heard in this pass; falls back to the whole folder minus the current. */
export function pickCandidates(songs: readonly BandSong[], exclude: { currentId: string | null; playedIds: readonly string[] }, rng: () => number): [BandSong, BandSong] | null {
  const notCurrent = songs.filter((s) => s.id !== exclude.currentId)
  const played = new Set(exclude.playedIds)
  const fresh = notCurrent.filter((s) => !played.has(s.id))
  const pool = fresh.length >= 2 ? fresh : notCurrent
  if (pool.length < 2) return null
  const a = Math.min(pool.length - 1, Math.floor(rng() * pool.length))
  const rest = pool.filter((_, i) => i !== a)
  const b = Math.min(rest.length - 1, Math.floor(rng() * rest.length))
  return [pool[a], rest[b]]
}

/** Most votes wins; a tie goes to the option drawn at open (so the leader never flip-flops). */
export function leaderOf(counts: readonly [number, number], tieBreakIndex: number): 0 | 1 {
  if (counts[0] > counts[1]) return 0
  if (counts[1] > counts[0]) return 1
  return tieBreakIndex === 1 ? 1 : 0
}

export type SongOutcome = 'won' | 'tie' | 'no-votes' | 'not-played' | 'cancelled' | 'unknown'

/** What happened, from the counts and the track pizza-radio actually played (null: the round was cancelled). */
export function decideOutcome(counts: readonly [number, number], songIds: readonly string[], playedId: string | null, skippedTracks = false): { winnerIndex: number | null; outcome: SongOutcome } {
  if (playedId === null) return { winnerIndex: null, outcome: 'cancelled' }
  // More than one track went by (a missed tick, a manual skip): the current track says nothing about this round.
  if (skippedTracks) return { winnerIndex: null, outcome: 'unknown' }
  const winnerIndex = songIds.indexOf(playedId)
  if (winnerIndex < 0) return { winnerIndex: null, outcome: 'not-played' }
  if (counts[0] + counts[1] === 0) return { winnerIndex, outcome: 'no-votes' }
  return { winnerIndex, outcome: counts[0] === counts[1] ? 'tie' : 'won' }
}

const md = (s: string) => s.replace(/([\\*_`~|>])/g, '\\$1').replace(/@/g, '@\u200b')
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export interface RoundView {
  id: string
  question: string
  titles: [string, string]
  counts: [number, number] | null
}

export function openMessage(r: RoundView, closesAt: Date | null) {
  const lines = [`🎵 **${md(r.question)}**`, `**A** · ${md(r.titles[0])}`, `**B** · ${md(r.titles[1])}`]
  if (closesAt) lines.push(`-# Voting closes <t:${Math.floor(closesAt.getTime() / 1000)}:R>. Only people in the call can vote.`)
  return { content: lines.join('\n'), components: [voteRow(r)], allowed_mentions: { parse: [] as never[] } }
}

export function voteRow(r: RoundView) {
  return {
    type: 1,
    components: LABELS.map((l, i) => ({
      type: 2,
      style: 1,
      label: clip(`${l} · ${r.titles[i]}${r.counts ? ` (${r.counts[i]})` : ''}`, 80),
      custom_id: `sv:${r.id}:${i}`,
    })),
  }
}

export function closedMessage(r: RoundView, o: { winnerIndex: number | null; outcome: SongOutcome }) {
  const tally = r.counts ? ` (${r.counts[0]}–${r.counts[1]})` : ''
  let line: string
  if (o.outcome === 'cancelled') line = '-# Vote ended.'
  else if (o.winnerIndex === null) line = '-# The music moved on before this vote was counted.'
  else {
    const w = `**${LABELS[o.winnerIndex]}** · ${md(r.titles[o.winnerIndex])}`
    line = o.outcome === 'no-votes' ? `Now playing: ${w}\n-# No votes, picked at random.` : `Now playing: ${w}${tally}${o.outcome === 'tie' ? '\n-# A tie, the random pick won.' : ''}`
  }
  return { content: `🎵 ~~${md(r.question)}~~ ${md(r.titles[0])} or ${md(r.titles[1])}\n${line}`, components: [] as unknown[], allowed_mentions: { parse: [] as never[] } }
}

// ---- dependencies ----------------------------------------------------------------------------

export interface SongVoteDeps {
  radio: BandRadio
  now: () => number
  rng: () => number
  env: Env
  settings?: Settings
  /** Post in the call channel; the new message id, or null. Best effort: never throws. */
  post: (channelId: string, body: ReturnType<typeof openMessage>) => Promise<string | null>
  /** Edit a posted message. Best effort: never throws. */
  edit: (channelId: string, messageId: string, body: Record<string, unknown>) => Promise<void>
}

const timedFetch: typeof fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS) })
const botToken = (env: Env) => (env.VERCEL_ENV === 'production' ? env.DISCORD_BOT_TOKEN?.trim() || null : null)

export function defaultDeps(env: Env = process.env): SongVoteDeps {
  return {
    radio: bandRadio(env),
    now: Date.now,
    rng: Math.random,
    env,
    post: async (channelId, body) => {
      const token = botToken(env)
      if (!token) return null
      try {
        return (await postDiscordMessage({ kind: 'bot', channelId, botToken: token }, body, { maxAttempts: 2, maxWaitMs: 3_000, fetchImpl: timedFetch })).id
      } catch (err) {
        console.warn('[song-vote] post failed:', err instanceof Error ? err.message : err)
        return null
      }
    },
    edit: async (channelId, messageId, body) => {
      const token = botToken(env)
      if (!token) return
      try {
        await editDiscordMessage({ channelId, messageId, botToken: token }, body, { maxAttempts: 2, maxWaitMs: 3_000, fetchImpl: timedFetch })
      } catch (err) {
        console.warn('[song-vote] edit failed:', err instanceof Error ? err.message : err)
      }
    },
  }
}

// ---- round state -----------------------------------------------------------------------------

interface RoundRow {
  id: string
  question: string
  options: unknown
  songIds: unknown
  trackSeq: number | null
  tieBreakIndex: number | null
  pushedIndex: number | null
  showResults: boolean
  discordChannelId: string | null
  discordMessageId: string | null
  openedAt: Date | null
  closesAt: Date | null
}

const asStrings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

async function countsOf(pollId: string): Promise<[number, number]> {
  const votes = await prisma.callLivePollVote.findMany({ where: { pollId }, select: { optionIndex: true } })
  return [votes.filter((v) => v.optionIndex === 0).length, votes.filter((v) => v.optionIndex === 1).length]
}

const titlesOf = (r: RoundRow): [string, string] => {
  const o = asStrings(r.options)
  return [o[0] ?? 'A', o[1] ?? 'B']
}

/** Queue the current leader on pizza-radio (skipped when it is already the one queued). Never throws. */
export async function pushLeader(pollId: string, deps: SongVoteDeps = defaultDeps()): Promise<'ok' | 'same' | 'stale' | 'not-playing' | 'failed' | 'closed'> {
  try {
    // A short lock around the read only: the network call must never hold the lock or a transaction.
    const plan = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`song-push:${pollId}`}))`
        const r = await tx.callLivePoll.findFirst({
          where: { id: pollId, kind: 'song' },
          select: { id: true, status: true, songIds: true, trackSeq: true, tieBreakIndex: true, pushedIndex: true, sessionId: true },
        })
        if (!r || r.status !== 'open' || r.trackSeq === null) return 'closed' as const
        const ids = asStrings(r.songIds)
        const leader = leaderOf(await countsOf(pollId), r.tieBreakIndex ?? 0)
        if (r.pushedIndex === leader) return 'same' as const
        const session = await tx.callLiveSession.findUnique({ where: { sessionId: r.sessionId }, select: { channelId: true } })
        if (!session?.channelId || !ids[leader]) return 'failed' as const
        return { leader, id: ids[leader], channelId: session.channelId, trackSeq: r.trackSeq, was: r.pushedIndex }
      },
      { timeout: 10_000 },
    )
    if (typeof plan === 'string') return plan
    const res = await deps.radio.queueNext({ channelId: plan.channelId, id: plan.id, trackSeq: plan.trackSeq })
    // Compare-and-set: only if nobody saved a different push meanwhile. A crossed pair is repaired by the tick (queuedNext).
    if (res === 'ok') await prisma.callLivePoll.updateMany({ where: { id: pollId, status: 'open', pushedIndex: plan.was }, data: { pushedIndex: plan.leader } })
    return res
  } catch (err) {
    console.warn('[song-vote] push failed:', err instanceof Error ? err.message : err)
    return 'failed'
  }
}

const lastRefresh = new Map<string, number>()

/** Show the counts on the Discord buttons (at most once per 3 s per round). Best effort. */
export async function refreshVoteMessage(pollId: string, deps: SongVoteDeps = defaultDeps()): Promise<void> {
  try {
    const t = deps.now()
    if (t - (lastRefresh.get(pollId) ?? 0) < 3_000) return
    lastRefresh.set(pollId, t)
    if (lastRefresh.size > 100) lastRefresh.clear()
    const r = await prisma.callLivePoll.findFirst({
      where: { id: pollId, kind: 'song', status: 'open' },
      select: { id: true, question: true, options: true, songIds: true, trackSeq: true, tieBreakIndex: true, pushedIndex: true, showResults: true, discordChannelId: true, discordMessageId: true, openedAt: true, closesAt: true },
    })
    if (!r?.showResults || !r.discordChannelId || !r.discordMessageId) return
    const view: RoundView = { id: r.id, question: r.question, titles: titlesOf(r), counts: await countsOf(pollId) }
    await deps.edit(r.discordChannelId, r.discordMessageId, { components: [voteRow(view)], allowed_mentions: { parse: [] } })
  } catch (err) {
    console.warn('[song-vote] refresh failed:', err instanceof Error ? err.message : err)
  }
}

/** After a vote: queue the new leader and refresh the buttons. Never throws. */
export async function afterSongVote(pollId: string, deps: SongVoteDeps = defaultDeps()): Promise<void> {
  await pushLeader(pollId, deps)
  await refreshVoteMessage(pollId, deps)
}

// ---- the tick --------------------------------------------------------------------------------

export interface TickResult {
  status: string
  /** The track ends soon: tick again this many ms from now. */
  reTickInMs?: number
}

const ticking = new Set<string>()
const openSelect = { id: true, question: true, options: true, songIds: true, trackSeq: true, tieBreakIndex: true, pushedIndex: true, showResults: true, discordChannelId: true, discordMessageId: true, openedAt: true, closesAt: true } as const

async function closeRound(r: RoundRow, played: string | null, deps: SongVoteDeps, skippedTracks = false): Promise<void> {
  const counts = await countsOf(r.id)
  const o = decideOutcome(counts, asStrings(r.songIds), played, skippedTracks)
  const closed = await prisma.callLivePoll.updateMany({
    where: { id: r.id, status: 'open' },
    data: { status: 'closed', closedAt: new Date(deps.now()), winnerIndex: o.winnerIndex, outcome: o.outcome, showResults: true },
  })
  if (closed.count === 0) return
  if (r.discordChannelId && r.discordMessageId) {
    await deps.edit(r.discordChannelId, r.discordMessageId, closedMessage({ id: r.id, question: r.question, titles: titlesOf(r), counts }, o))
  }
}

/** Runs one pass for a live call. Never throws; does nothing at all when the vote is off. */
export async function songVoteTick(sessionId: string, deps: SongVoteDeps = defaultDeps(), opts: { stopOnEnd?: boolean } = {}): Promise<TickResult> {
  if (ticking.has(sessionId)) return { status: 'busy' }
  ticking.add(sessionId)
  try {
    return await tick(sessionId, deps, opts.stopOnEnd === true)
  } catch (err) {
    console.warn('[song-vote] tick failed:', err instanceof Error ? err.message : err)
    return { status: 'error' }
  } finally {
    ticking.delete(sessionId)
  }
}

/** A session that ended longer ago than this no longer stops the music (a late heartbeat must not stop a later call's band). */
const END_STOP_WINDOW_MS = 10 * 60_000

async function tick(sessionId: string, deps: SongVoteDeps, stopOnEnd: boolean): Promise<TickResult> {
  const settings = deps.settings ?? (await loadSettings())
  const on = resolveToggle('calls.songVoteEnabled', settings, deps.env) && deps.radio.live
  const session = on
    ? await prisma.callLiveSession.findUnique({ where: { sessionId }, select: { channelId: true, endedAt: true } })
    : null
  const open = (await prisma.callLivePoll.findMany({ where: { sessionId, kind: 'song', status: 'open' }, select: openSelect, take: 5 })) as RoundRow[]

  // Off, or the call is gone: close whatever is open.
  if (!on || !session || session.endedAt || !session.channelId) {
    for (const r of open) await closeRound(r, null, deps)
    // The recording ended: the opening music must not play to an empty channel. Only with the vote on.
    // Only the heartbeat that reports the end (stopOnEnd), never a re-tick, and never while another call is using the channel.
    if (stopOnEnd && on && session?.endedAt && session.channelId && deps.now() - session.endedAt.getTime() <= END_STOP_WINDOW_MS) {
      const other = await prisma.callLiveSession.findFirst({
        where: { channelId: session.channelId, NOT: { sessionId }, OR: [{ endedAt: null }, { startedAt: { gt: session.endedAt } }] },
        select: { sessionId: true },
      })
      if (other) return { status: 'channel-in-use' }
      const status = await deps.radio.status()
      if (status && status.channelId === session.channelId && status.kind === 'band' && status.band) {
        const stopped = await deps.radio.stop({ channelId: session.channelId })
        return { status: stopped ? 'stopped' : 'stop-failed' }
      }
    }
    return { status: on ? 'no-session' : 'off' }
  }

  const status = await deps.radio.status()
  if (!status) return { status: 'radio-unreachable' } // transient: leave open rounds alone
  const band = status.channelId === session.channelId && status.kind === 'band' ? status.band : null

  if (!band) {
    for (const r of open) await closeRound(r, null, deps)
    return { status: 'no-band' }
  }

  const now = deps.now()
  const trackStartedAt = now - band.elapsedMs - 5_000
  let current: RoundRow | null = null
  for (const r of open) {
    if (r.trackSeq === null || band.trackSeq < r.trackSeq || (band.trackSeq === r.trackSeq && r.openedAt && r.openedAt.getTime() < trackStartedAt)) {
      // The band restarted (its track counter went back): this round belongs to the old run.
      await closeRound(r, null, deps)
    } else if (band.trackSeq > r.trackSeq) {
      const gap = band.trackSeq > r.trackSeq + 1
      // A gap can be skipped tracks or a restarted band that counted past this round. The run's start (from the
      // lengths of the songs it played) tells them apart: a round opened before that belongs to an older run.
      if (gap && (await predatesRun(r, band, now, deps))) await closeRound(r, null, deps)
      else await closeRound(r, band.trackId, deps, gap)
    } else current = current ?? r
  }

  if (current) {
    // Self-heal: pizza-radio should have the leader queued; a lost push is repeated here.
    const ids = asStrings(current.songIds)
    const leader = leaderOf(await countsOf(current.id), current.tieBreakIndex ?? 0)
    if (ids[leader] && band.queuedNext !== ids[leader] && current.trackSeq !== null) {
      const res = await deps.radio.queueNext({ channelId: session.channelId, id: ids[leader], trackSeq: current.trackSeq })
      if (res === 'ok') await prisma.callLivePoll.update({ where: { id: current.id }, data: { pushedIndex: leader } })
    }
    // The Discord post failed when the round opened: try again.
    if (!current.discordMessageId) {
      const view: RoundView = { id: current.id, question: current.question, titles: titlesOf(current), counts: current.showResults ? await countsOf(current.id) : null }
      const messageId = await deps.post(session.channelId, openMessage(view, current.closesAt))
      if (messageId) await prisma.callLivePoll.update({ where: { id: current.id }, data: { discordChannelId: session.channelId, discordMessageId: messageId } })
    }
    return { status: 'open', ...reTick(band) }
  }

  const opened = await maybeOpen(sessionId, session.channelId, band, settings, deps)
  return { status: opened, ...reTick(band) }
}

async function predatesRun(r: RoundRow, band: BandSnapshot, now: number, deps: SongVoteDeps): Promise<boolean> {
  if (!r.openedAt) return false
  const songs = await deps.radio.songs()
  const lengths = band.playedIds.filter((id) => id !== band.trackId).map((id) => songs.find((x) => x.id === id)?.durationMs)
  if (lengths.some((d) => d == null)) return false
  const runStart = now - band.elapsedMs - (lengths as number[]).reduce((a, b) => a + b, 0)
  return r.openedAt.getTime() < runStart - 10_000
}

function reTick(band: BandSnapshot): { reTickInMs?: number } {
  return band.endsInMs !== null && band.endsInMs <= RETICK_WINDOW_MS ? { reTickInMs: band.endsInMs + RETICK_AFTER_END_MS } : {}
}

async function maybeOpen(sessionId: string, channelId: string, band: BandSnapshot, settings: Settings, deps: SongVoteDeps): Promise<string> {
  if (!band.trackId) return 'no-track'
  // A set with a song limit has no vote on its last song (nothing plays after it).
  if (band.maxSongs !== null && band.played >= band.maxSongs) return 'last-song'
  const leadMs = settings.get('calls.songVoteCloseLeadSeconds') * 1000
  if (band.endsInMs !== null && band.endsInMs < leadMs + MIN_ROUND_MS) return 'too-late'
  // One round per track of the CURRENT band run (a restarted band counts tracks from 1 again).
  const since = new Date(deps.now() - band.elapsedMs - 5_000)
  const last = await prisma.callLivePoll.findFirst({ where: { sessionId, kind: 'song', trackSeq: band.trackSeq, openedAt: { gte: since } }, select: { id: true } })
  if (last) return 'already'

  const songs = await deps.radio.songs()
  const pair = pickCandidates(songs, { currentId: band.trackId, playedIds: band.playedIds }, deps.rng)
  if (!pair) return 'no-candidates'
  const tieBreakIndex = deps.rng() < 0.5 ? 0 : 1
  const now = deps.now()
  const maxMs = settings.get('calls.songVoteMaxSeconds') * 1000
  const closesAt = new Date(now + Math.max(MIN_ROUND_MS, band.endsInMs !== null ? Math.min(maxMs, band.endsInMs - leadMs) : maxMs))
  const question = cleanLine(settings.get('calls.songVoteQuestion'), 100) || 'Next song?'
  const titles: [string, string] = [cleanLine(pair[0].title, 80) || pair[0].id, cleanLine(pair[1].title, 80) || pair[1].id]
  const showResults = settings.get('calls.songVoteShowResults')

  // One round per track, even with overlapping ticks on different instances.
  const created = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`song-vote-open:${sessionId}`}))`
    if (await tx.callLivePoll.findFirst({ where: { sessionId, kind: 'song', trackSeq: band.trackSeq, openedAt: { gte: since } }, select: { id: true } })) return null
    return tx.callLivePoll.create({
      data: {
        sessionId,
        kind: 'song',
        question,
        options: titles,
        songIds: [pair[0].id, pair[1].id],
        status: 'open',
        openedAt: new Date(now),
        closesAt,
        trackSeq: band.trackSeq,
        tieBreakIndex,
        showResults,
        createdBy: SONG_CREATED_BY,
        createdByName: 'Metalhead',
      },
      select: { id: true },
    })
  })
  if (!created) return 'already'

  // Queue the tie-break song first, so a round nobody votes in still plays one of the two.
  const res = await deps.radio.queueNext({ channelId, id: pair[tieBreakIndex].id, trackSeq: band.trackSeq })
  if (res === 'ok') await prisma.callLivePoll.update({ where: { id: created.id }, data: { pushedIndex: tieBreakIndex } })

  const view: RoundView = { id: created.id, question, titles, counts: showResults ? [0, 0] : null }
  const messageId = await deps.post(channelId, openMessage(view, closesAt))
  if (messageId) await prisma.callLivePoll.update({ where: { id: created.id }, data: { discordChannelId: channelId, discordMessageId: messageId } })
  return 'opened'
}

// ---- Discord button vote ---------------------------------------------------------------------

export type DiscordVoteResult = { ok: true; label: 'A' | 'B'; title: string } | { ok: false; reason: 'off' | 'not-found' | 'closed' | 'not-in-call' | 'too-fast' | 'error' }

/** A click on a vote button: same rules as the live page (one vote each, switchable while open, only people in the call). */
export async function discordSongVote(pollId: string, discordId: string, option: number, deps: { env?: Env; now?: () => number } = {}): Promise<DiscordVoteResult> {
  try {
    const settings = await loadSettings()
    if (!resolveToggle('calls.songVoteEnabled', settings, deps.env ?? process.env)) return { ok: false, reason: 'off' }
    const poll = await prisma.callLivePoll.findFirst({ where: { id: pollId, kind: 'song' }, select: { sessionId: true, options: true } })
    if (!poll) return { ok: false, reason: 'not-found' }
    await votePoll({ sessionId: poll.sessionId, actor: { discordId, name: null, host: false }, settings, now: deps.now?.() }, pollId, option)
    return { ok: true, label: LABELS[option] ?? 'A', title: asStrings(poll.options)[option] ?? '' }
  } catch (err) {
    if (err instanceof LiveQaError) {
      if (err.code === 'closed') return { ok: false, reason: 'closed' }
      if (err.code === 'not-in-call') return { ok: false, reason: 'not-in-call' }
      if (err.code === 'too-fast') return { ok: false, reason: 'too-fast' }
      if (err.code === 'not-found' || err.code === 'bad-option') return { ok: false, reason: 'not-found' }
    }
    console.warn('[song-vote] discord vote failed:', err instanceof Error ? err.message : err)
    return { ok: false, reason: 'error' }
  }
}

/** The heartbeat that reports the end of the call: close the rounds and stop the opening music. No re-tick. */
export async function songVoteEndTick(sessionId: string, deps: SongVoteDeps = defaultDeps()): Promise<TickResult> {
  return songVoteTick(sessionId, deps, { stopOnEnd: true })
}
