// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db', () => ({ prisma: {} }))
vi.mock('@/app/lib/calls/review-cards', () => ({ defaultCallCardDeps: { channelIsPrivate: vi.fn() } }))

import { runReviewNudge, nudgeMessage, type NudgeDeps } from './review-nudge'
import { DiscordPostError } from '@/app/lib/discord-rest'
import type { Settings } from '@/app/lib/settings'

const NOW = new Date('2026-11-28T20:00:00Z')
const H = 3_600_000
const ev = (id: string, ms: number) => ({ id, name: id, channelId: 'c', status: 1, startsAt: new Date(NOW.getTime() + ms) })

const settings = (v: Record<string, unknown> = { 'calls.updatesReviewNudgeEnabled': true }): Settings =>
  ({ get: (k: string) => (k in v ? v[k] : k === 'calls.updatesReviewNudgeLeadHours' ? 24 : k === 'calls.updatesCrewCallsOn' ? 'community_call' : ''), isSet: (k: string) => k in v, readFailed: false, invalidKeys: [] }) as unknown as Settings

function deps(over: Partial<NudgeDeps> = {}): NudgeDeps {
  const claimed = new Set<string>()
  return {
    settings: async () => settings(),
    env: { VERCEL_ENV: 'production' },
    now: () => NOW,
    events: vi.fn(async () => [ev('e1', 24 * H - 10 * 60_000)]),
    crewFor: async () => ({ id: 'ops', label: 'Ops Crew' }),
    newestCall: vi.fn(async () => ({ id: 'rec1', startedAt: new Date('2026-11-22T20:00:00Z'), unpublished: true })),
    loadFilter: async () => ({ excludedCrewIds: [], excludedCrewLabelTerms: [], blockedTerms: [] }),
    reviewing: vi.fn(async () => []),
    channelId: async () => 'review-chan',
    channelIsPrivate: vi.fn(async () => true),
    claim: vi.fn(async (r) => {
      const k = `${r.eventId}|${r.startsAt.toISOString()}`
      if (claimed.has(k)) return false
      claimed.add(k)
      return true
    }),
    release: vi.fn(async () => undefined),
    store: vi.fn(async () => undefined),
    post: vi.fn(async () => ({ id: 'm1' })),
    appUrl: 'https://www.pizzadao.org',
    ...over,
  }
}

describe('runReviewNudge', () => {
  it('posts one reminder with labels, dates and the review link only', async () => {
    const d = deps()
    const r = await runReviewNudge(d)
    expect(r.outcomes).toEqual([{ eventId: 'e1', crewId: 'ops', status: 'posted' }])
    const [channel, content] = vi.mocked(d.post).mock.calls[0]
    expect(channel).toBe('review-chan')
    expect(content).toContain('Ops Crew')
    expect(content).toContain('https://www.pizzadao.org/admin/calls/rec1')
    expect(content).toContain("Publish it so Metalhead's updates include it")
  })

  it('is idempotent per event occurrence', async () => {
    const d = deps()
    await runReviewNudge(d)
    const again = await runReviewNudge(d)
    expect(again.outcomes[0].status).toBe('already-posted')
    expect(d.post).toHaveBeenCalledTimes(1)
  })

  it('posts nothing when the newest call is published, or there is none', async () => {
    for (const newest of [{ id: 'r', startedAt: NOW, unpublished: false }, null]) {
      const d = deps({ newestCall: vi.fn(async () => newest) })
      expect((await runReviewNudge(d)).outcomes[0].status).toBe('not-needed')
      expect(d.post).not.toHaveBeenCalled()
    }
  })

  it('posts nothing when the review channel is missing or not verified private', async () => {
    const none = deps({ channelId: async () => null })
    expect((await runReviewNudge(none)).outcomes[0].status).toBe('no-channel')
    const open = deps({ channelIsPrivate: vi.fn(async () => false) })
    expect((await runReviewNudge(open)).outcomes[0].status).toBe('channel-not-private')
    const broken = deps({ channelIsPrivate: vi.fn(async () => { throw new Error('discord down') }) })
    expect((await runReviewNudge(broken)).outcomes[0].status).toBe('channel-not-private')
    for (const d of [none, open, broken]) expect(d.post).not.toHaveBeenCalled()
  })

  it('does nothing while the switch is off or on a preview deploy', async () => {
    const off = deps({ settings: async () => settings({}) })
    expect((await runReviewNudge(off)).status).toBe('disabled')
    const preview = deps({ env: { VERCEL_ENV: 'preview' } })
    expect((await runReviewNudge(preview)).status).toBe('disabled')
    expect(off.events).not.toHaveBeenCalled()
    expect(preview.post).not.toHaveBeenCalled()
  })

  it('only looks at calls starting about one lead time away', async () => {
    const d = deps({ events: vi.fn(async () => [ev('soon', 3 * H), ev('on-time', 23.5 * H), ev('too-far-for-window', 24 * H - 61 * 60_000)]) })
    const r = await runReviewNudge(d)
    expect(r.outcomes.map((o) => o.eventId)).toEqual(['on-time'])
  })

  it('the Community Call post also lists the other crews with calls in review, by label', async () => {
    const d = deps({
      crewFor: async () => ({ id: 'community_call', label: 'Community Call' }),
      reviewing: vi.fn(async () => [
        { id: 'rec1', crewId: 'community_call', crewLabel: 'Community Call', startedAt: NOW },
        { id: 'rec2', crewId: 'art', crewLabel: 'Art Crew', startedAt: NOW },
        { id: 'rec3', crewId: 'dev', crewLabel: 'Dev *Crew* <@123>', startedAt: NOW },
      ]),
    })
    await runReviewNudge(d)
    const content = vi.mocked(d.post).mock.calls[0][1]
    expect(content).toContain('Also not published yet this week: Art Crew, Dev Crew.')
    expect(content).not.toContain('<@')
    // other crews never get the list
    const other = deps({ reviewing: vi.fn(async () => [{ id: 'x', crewId: 'art', crewLabel: 'Art Crew', startedAt: NOW }]) })
    await runReviewNudge(other)
    expect(vi.mocked(other.post).mock.calls[0][1]).not.toContain('Also not published yet')
  })

  it('the also list normalizes crew ids and leaves out excluded crews and blocked terms; no filter means no list', async () => {
    const rows = [
      { id: 'own', crewId: 'Community Call', crewLabel: 'Community Call', startedAt: NOW },
      { id: 'x', crewId: 'hidden', crewLabel: 'Hidden Crew', startedAt: NOW },
      { id: 'y', crewId: 'art', crewLabel: 'Secret Art', startedAt: NOW },
      { id: 'z', crewId: 'dev', crewLabel: 'Dev Crew', startedAt: NOW },
    ]
    const base = { crewFor: async () => ({ id: 'community_call', label: 'Community Call' }), reviewing: vi.fn(async () => rows) }
    const d = deps({ ...base, loadFilter: async () => ({ excludedCrewIds: ['hidden'], excludedCrewLabelTerms: [], blockedTerms: ['secret'] }) })
    await runReviewNudge(d)
    expect(vi.mocked(d.post).mock.calls[0][1]).toContain('Also not published yet this week: Dev Crew.')
    const closed = deps({ ...base, loadFilter: async () => { throw new Error('unreadable') } })
    await runReviewNudge(closed)
    expect(vi.mocked(closed.post).mock.calls[0][1]).not.toContain('Also')
    expect(vi.mocked(closed.post)).toHaveBeenCalledTimes(1)
  })

  it('the message holds no call content', () => {
    const text = nudgeMessage({ crewLabel: 'Ops', startsAt: NOW, callId: 'a b', callStartedAt: NOW, alsoReviewing: [], appUrl: 'https://x.test' })
    expect(text).toContain('/admin/calls/a%20b')
    expect(text.split('\n')).toHaveLength(1)
  })

  it('releases the claim on a definite failure and keeps it when delivery is uncertain', async () => {
    const refused = deps({ post: vi.fn(async () => { throw new DiscordPostError('no', 403) }) })
    expect((await runReviewNudge(refused)).outcomes[0].status).toBe('failed')
    expect(refused.release).toHaveBeenCalled()
    const flaky = deps({ post: vi.fn(async () => { throw new DiscordPostError('boom', 502) }) })
    expect((await runReviewNudge(flaky)).outcomes[0].status).toBe('post-uncertain')
    expect(flaky.release).not.toHaveBeenCalled()
  })
})
