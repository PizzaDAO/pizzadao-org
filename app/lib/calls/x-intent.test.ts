// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db', () => ({ prisma: {} }))

import { xAmplifyFor, xIntentLinks } from './x-intent'
import type { Settings } from '@/app/lib/settings'

describe('xIntentLinks', () => {
  it('gives a prefilled post, plus a repost for a stream tweet', () => {
    const l = xIntentLinks('https://x.com/pizzadao/status/123', "We're live & hungry")!
    const u = new URL(l.post)
    expect(u.origin + u.pathname).toBe('https://x.com/intent/post')
    expect(u.searchParams.get('text')).toBe("We're live & hungry")
    expect(u.searchParams.get('url')).toBe('https://x.com/pizzadao/status/123')
    expect(l.repost).toBe('https://x.com/intent/retweet?tweet_id=123')
  })
  it('a broadcast link gets a post but no repost', () => {
    const l = xIntentLinks('https://twitter.com/i/broadcasts/1abc', 'hi')!
    expect(l.post).toContain('url=https%3A%2F%2Ftwitter.com%2Fi%2Fbroadcasts%2F1abc')
    expect(l.repost).toBeUndefined()
  })
  it('rejects links that are not X stream links', () => {
    expect(xIntentLinks('https://evil.com/a/status/1', 'hi')).toBeNull()
    expect(xIntentLinks('http://x.com/a/status/1', 'hi')).toBeNull()
    expect(xIntentLinks('javascript:alert(1)', 'hi')).toBeNull()
    expect(xIntentLinks(null, 'hi')).toBeNull()
  })
  it('keeps the text within the post limit and collapses whitespace', () => {
    const u = new URL(xIntentLinks('https://x.com/a/status/1', `a  \t b ${'x'.repeat(400)}`)!.post)
    expect(u.searchParams.get('text')!.length).toBeLessThanOrEqual(260)
    expect(u.searchParams.get('text')!.startsWith('a b ')).toBe(true)
  })
  it('keeps line breaks, at most one blank line', () => {
    const u = new URL(xIntentLinks('https://x.com/a/status/1', '🍕🤙  \n  We are live\n\n\n\nJoin')!.post)
    expect(u.searchParams.get('text')).toBe('🍕🤙\nWe are live\n\nJoin')
  })
})

describe('xAmplifyFor', () => {
  const settings = (stream: Record<string, string> = {}) =>
    ({ get: (k: string) => ({ 'calls.liveAnnounceXTemplate': 'Live {eventLink}[[ also {streamLink}]]', 'calls.liveStreamLinks': Object.entries(stream).map(([c, l]) => `${c} = ${l}`).join('\n') })[k], isSet: () => true, readFailed: false, invalidKeys: [] }) as unknown as Settings
  const s = { eventId: '77', channelId: '88', startedAt: new Date('2026-11-15T20:00:00Z'), streamLink: null as string | null, crewId: 'community_call' }
  const env = { DISCORD_GUILD_ID: '555' }
  it('is null without a stream link', () => {
    expect(xAmplifyFor(s, settings(), env)).toBeNull()
  })
  it('renders the X template without its own stream link (the link goes in the url)', () => {
    const r = xAmplifyFor({ ...s, streamLink: 'https://x.com/pizzadao/status/9' }, settings(), env)!
    expect(r.text).toBe('Live https://discord.com/events/555/77')
    expect(r.repost).toBe('https://x.com/intent/retweet?tweet_id=9')
    expect(new URL(r.post).searchParams.get('url')).toBe('https://x.com/pizzadao/status/9')
  })
})
