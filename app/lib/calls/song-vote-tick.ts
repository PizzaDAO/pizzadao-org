/**
 * The heartbeat hook for the song vote: one tick, and when the track is about to end, one more tick just
 * after the end so the next round opens within seconds. Never throws; at most one waiting re-tick per call.
 */
import { defaultDeps, songVoteEndTick, songVoteTick, type SongVoteDeps } from './song-vote'

const waiting = new Set<string>()

/** The heartbeat route's maxDuration (seconds) and the time kept back for the second tick. */
export const ROUTE_MAX_SECONDS = 60
const SECOND_TICK_RESERVE_MS = 12_000

export async function songVoteTickWithRetick(
  sessionId: string,
  deps: SongVoteDeps = defaultDeps(),
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => number = Date.now,
): Promise<void> {
  try {
    const startedAt = now()
    const first = await songVoteTick(sessionId, deps)
    if (first.reTickInMs === undefined || waiting.has(sessionId)) return
    // Stay inside the route's duration: the wait plus the second tick must fit.
    const wait = Math.min(first.reTickInMs, ROUTE_MAX_SECONDS * 1000 - (now() - startedAt) - SECOND_TICK_RESERVE_MS)
    if (wait < 0) return
    waiting.add(sessionId)
    try {
      await sleep(wait)
      await songVoteTick(sessionId, deps)
    } finally {
      waiting.delete(sessionId)
    }
  } catch (err) {
    console.warn('[song-vote] heartbeat tick failed:', err instanceof Error ? err.message : err)
  }
}

/** The end-of-call heartbeat: one tick that may stop the music, no re-tick. Never throws. */
export async function songVoteEndTickSafe(sessionId: string, deps: SongVoteDeps = defaultDeps()): Promise<void> {
  try {
    await songVoteEndTick(sessionId, deps)
  } catch (err) {
    console.warn('[song-vote] end tick failed:', err instanceof Error ? err.message : err)
  }
}
