/**
 * The heartbeat hook for the song vote: one tick, and when the track is about to end, one more tick just
 * after the end so the next round opens within seconds. Never throws; at most one waiting re-tick per call.
 */
import { defaultDeps, songVoteTick, type SongVoteDeps } from './song-vote'

const waiting = new Set<string>()

export async function songVoteTickWithRetick(
  sessionId: string,
  deps: SongVoteDeps = defaultDeps(),
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<void> {
  try {
    const first = await songVoteTick(sessionId, deps)
    if (first.reTickInMs === undefined || waiting.has(sessionId)) return
    waiting.add(sessionId)
    try {
      await sleep(first.reTickInMs)
      await songVoteTick(sessionId, deps)
    } finally {
      waiting.delete(sessionId)
    }
  } catch (err) {
    console.warn('[song-vote] heartbeat tick failed:', err instanceof Error ? err.message : err)
  }
}
