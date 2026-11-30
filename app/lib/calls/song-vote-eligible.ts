import type { Settings } from '@/app/lib/settings'

/** Kept apart from song-vote.ts so live-qa.ts can use it without an import cycle. */
export const SONG_PRESENCE_MIN_SEC = 60

export interface PresenceEntry {
  discordId: string
  inChannel: boolean
  presentSec: number
}

/** In the call now, or there for a minute or more (they may have just stepped out). */
export function songVoteEligible(presence: unknown, discordId: string, settings: Pick<Settings, 'get' | 'readFailed'>): boolean {
  // Unreadable settings never open the vote to everyone.
  if (!settings.readFailed && !settings.get('calls.songVoteParticipantsOnly')) return true
  const list = Array.isArray(presence) ? (presence as Array<Partial<PresenceEntry>>) : []
  const me = list.find((p) => p.discordId === discordId)
  return !!me && (me.inChannel === true || (typeof me.presentSec === 'number' && me.presentSec >= SONG_PRESENCE_MIN_SEC))
}
