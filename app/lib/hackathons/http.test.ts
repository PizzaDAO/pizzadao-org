// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { HACKATHON_USER_AGENT, clearRobotsCache, looksLikeBotCheck, parseRobots, politeFetch, robotsAllows, robotsAllowsPath } from './http'

const res = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers })

beforeEach(() => clearRobotsCache())

describe('robots.txt', () => {
  it('parses groups and applies the longest matching rule', () => {
    const g = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/open\n\nUser-agent: badbot\nDisallow: /')
    expect(robotsAllowsPath(g, '/events')).toBe(true)
    expect(robotsAllowsPath(g, '/private/x')).toBe(false)
    expect(robotsAllowsPath(g, '/private/open/x')).toBe(true)
  })

  it('an empty Disallow allows everything and our own group beats *', () => {
    expect(robotsAllowsPath(parseRobots('User-agent: *\nDisallow:'), '/anything')).toBe(true)
    const g = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: PizzaDAOHackathonBot\nAllow: /events')
    expect(robotsAllowsPath(g, '/events')).toBe(true)
  })

  it('a missing robots.txt allows; a disallow, a bot check and an unreachable file do not', async () => {
    expect((await robotsAllows(vi.fn(async () => res('nope', 404)) as unknown as typeof fetch, 'https://a.test/x')).ok).toBe(true)
    clearRobotsCache()
    expect(await robotsAllows(vi.fn(async () => res('User-agent: *\nDisallow: /x')) as unknown as typeof fetch, 'https://b.test/x')).toEqual({ ok: false, reason: 'disallowed_by_robots' })
    clearRobotsCache()
    expect((await robotsAllows(vi.fn(async () => res('<title>Just a moment...</title>', 403)) as unknown as typeof fetch, 'https://c.test/x')).ok).toBe(false)
    clearRobotsCache()
    expect((await robotsAllows(vi.fn(async () => { throw new Error('down') }) as unknown as typeof fetch, 'https://d.test/x')).ok).toBe(false)
  })

  it('caches robots.txt per origin', async () => {
    const f = vi.fn(async (u: string) => res(u.endsWith('robots.txt') ? 'User-agent: *\nDisallow:' : 'ok'))
    await robotsAllows(f as unknown as typeof fetch, 'https://e.test/a')
    await robotsAllows(f as unknown as typeof fetch, 'https://e.test/b')
    expect(f).toHaveBeenCalledTimes(1)
  })
})

describe('politeFetch', () => {
  it('sends the clear user agent, no cookies, and stops at a bot check without retrying', async () => {
    const seen: RequestInit[] = []
    const f = vi.fn(async (u: string, init?: RequestInit) => {
      if (u.endsWith('robots.txt')) return res('', 404)
      seen.push(init ?? {})
      return res('<title>Just a moment...</title>', 403)
    })
    const r = await politeFetch(f as unknown as typeof fetch, 'https://f.test/events')
    expect(r).toMatchObject({ ok: false, error: 'bot_check' })
    expect((seen[0].headers as Record<string, string>)['User-Agent']).toBe(HACKATHON_USER_AGENT)
    expect(seen[0].credentials).toBe('omit')
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('does not fetch a path robots.txt disallows, and never throws on a network error', async () => {
    const blocked = vi.fn(async (u: string) => res(u.endsWith('robots.txt') ? 'User-agent: *\nDisallow: /events' : 'secret'))
    expect(await politeFetch(blocked as unknown as typeof fetch, 'https://g.test/events')).toMatchObject({ ok: false, error: 'robots' })
    expect(blocked).toHaveBeenCalledTimes(1)
    const down = vi.fn(async () => { throw new Error('boom') })
    expect(await politeFetch(down as unknown as typeof fetch, 'https://h.test/x', { skipRobots: true })).toMatchObject({ ok: false, error: 'network' })
  })

  it('recognises bot checks', () => {
    expect(looksLikeBotCheck(403, 'anything')).toBe(true)
    expect(looksLikeBotCheck(200, '<title>Just a moment...</title>')).toBe(true)
    expect(looksLikeBotCheck(200, '<html>fine</html>')).toBe(false)
  })
})
