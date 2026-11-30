// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { handleSongVoteButton, isSongVoteInteraction, SONG_VOTE_ID, type SongVoteClick } from '../song-vote'
import type { Interaction } from '../handle'

const click = (custom_id: string) => ({ type: 3, data: { custom_id } }) as unknown as Interaction
const deps = (result: SongVoteClick) => ({ vote: vi.fn(async () => result), afterVote: vi.fn() })
const text = (r: { data?: { content?: string } }) => r.data?.content ?? ''

describe('song vote buttons', () => {
  it('routes only sv: ids', () => {
    expect(isSongVoteInteraction(click('sv:abcdefgh12:0'))).toBe(true)
    expect(isSongVoteInteraction(click('cr:hold:abcdefgh12'))).toBe(false)
    expect(SONG_VOTE_ID.test('sv:abcdefgh12:2')).toBe(false)
  })
  it('counts a vote, answers ephemerally and queues the leader afterwards', async () => {
    const d = deps({ ok: true, label: 'B', title: 'Two' })
    const r = await handleSongVoteButton(click('sv:abcdefgh12:1'), '111', d)
    expect(d.vote).toHaveBeenCalledWith('abcdefgh12', '111', 1)
    expect(d.afterVote).toHaveBeenCalledWith('abcdefgh12')
    expect(text(r as never)).toBe('Voted for **B**. Tap the other button to switch.')
    expect((r as { data: { flags: number; allowed_mentions: unknown } }).data).toMatchObject({ flags: 64, allowed_mentions: { parse: [] } })
  })
  it('switching is the same call (the second tap changes the vote)', async () => {
    const d = deps({ ok: true, label: 'A', title: 'One' })
    await handleSongVoteButton(click('sv:abcdefgh12:1'), '111', d)
    await handleSongVoteButton(click('sv:abcdefgh12:0'), '111', d)
    expect((d.vote.mock.calls as unknown as unknown[][]).map((c) => c[2])).toEqual([1, 0])
  })
  it.each([
    ['closed', 'This vote has closed.'],
    ['not-in-call', "Join the call's voice channel to vote."],
    ['not-found', 'That vote is gone.'],
    ['off', 'Song votes are off right now.'],
  ] as const)('refuses (%s) without queuing anything', async (reason, line) => {
    const d = deps({ ok: false, reason })
    const r = await handleSongVoteButton(click('sv:abcdefgh12:0'), '111', d)
    expect(text(r as never)).toContain(line)
    expect(d.afterVote).not.toHaveBeenCalled()
  })
  it('a malformed id is an unknown vote', async () => {
    const d = deps({ ok: true, label: 'A', title: '' })
    expect(text((await handleSongVoteButton(click('sv:x'), '1', d)) as never)).toBe('That vote is gone.')
    expect(d.vote).not.toHaveBeenCalled()
  })
})
