/**
 * Song vote buttons (plans/ricotta-93158.md). Custom id `sv:<pollId>:<0|1>`. The click is a vote in the
 * round (one vote each, tap the other button to switch, only people in the call); the answer is ephemeral.
 * Queuing the leader on pizza-radio and refreshing the buttons run after the response (`after`).
 */
import { EPHEMERAL, ResponseType } from './commands'
import type { Interaction, InteractionResponse } from './handle'

export const SONG_VOTE_ID = /^sv:([A-Za-z0-9_-]{8,40}):([01])$/

export const isSongVoteInteraction = (i: Interaction): boolean => (i.data?.custom_id ?? '').startsWith('sv:')

export type SongVoteClick = { ok: true; label: 'A' | 'B'; title: string } | { ok: false; reason: 'off' | 'not-found' | 'closed' | 'not-in-call' | 'too-fast' | 'error' }

export interface SongVoteDeps {
  vote: (pollId: string, userId: string, option: number) => Promise<SongVoteClick>
  /** Queue the leader and refresh the buttons after a counted vote. Must not block (route: after()). */
  afterVote: (pollId: string) => void
}

const say = (content: string): InteractionResponse => ({
  type: ResponseType.CHANNEL_MESSAGE,
  data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } },
})

const REFUSALS: Record<string, string> = {
  off: 'Song votes are off right now.',
  'not-found': 'That vote is gone.',
  closed: 'This vote has closed.',
  'not-in-call': "Join the call's voice channel to vote. If you just joined, try again in a few seconds.",
  'too-fast': 'Slow down a little and try again.',
  error: 'Something went wrong. Try again.',
}

export async function handleSongVoteButton(i: Interaction, userId: string, deps: SongVoteDeps): Promise<InteractionResponse> {
  const m = SONG_VOTE_ID.exec(i.data?.custom_id ?? '')
  if (!m) return say('That vote is gone.')
  const r = await deps.vote(m[1], userId, Number(m[2]))
  if (!r.ok) return say(REFUSALS[r.reason] ?? REFUSALS.error)
  deps.afterVote(m[1])
  return say(`Voted for **${r.label}**. Tap the other button to switch.`)
}
