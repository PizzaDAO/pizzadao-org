// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { HACKATHON_USER_AGENT, clearRobotsCache, netDeps, looksLikeBotCheck, parseRobots, politeFetch, robotsAllows, robotsAllowsPath } from './http'

const res = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers })

netDeps.lookup = async () => ['93.184.216.34']
beforeEach(() => {
  clearRobotsCache()
  netDeps.lookup = async () => ['93.184.216.34']
})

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

describe('SSRF guards', () => {
  const internal = async () => ['10.0.0.5']

  it('never fetches (not even robots.txt) a host that resolves to a private address', async () => {
    netDeps.lookup = internal
    const f = vi.fn(async () => res('x'))
    expect(await politeFetch(f as unknown as typeof fetch, 'https://sneaky.test/feed')).toMatchObject({ ok: false, error: 'unsafe' })
    expect(await robotsAllows(f as unknown as typeof fetch, 'https://sneaky.test/feed')).toEqual({ ok: false, reason: 'unsafe_address' })
    expect(f).not.toHaveBeenCalled()
  })

  it('reads robots.txt without following redirects, and treats a redirected robots.txt as unreadable', async () => {
    const seen: RequestInit[] = []
    const f = vi.fn(async (_u: string, init?: RequestInit) => {
      seen.push(init ?? {})
      return res('', 302, { location: 'https://169.254.169.254/robots.txt' })
    })
    expect((await robotsAllows(f as unknown as typeof fetch, 'https://r.test/x')).ok).toBe(false)
    expect(seen[0].redirect).toBe('manual')
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('follows a redirect by hand and checks the new host first (a redirect into the internal network is refused)', async () => {
    netDeps.lookup = async (host) => (host === 'evil-internal.test' ? ['192.168.0.1'] : ['93.184.216.34'])
    const f = vi.fn(async (u: string) => (u.endsWith('robots.txt') ? res('', 404) : res('', 302, { location: 'https://evil-internal.test/secret' })))
    const r = await politeFetch(f as unknown as typeof fetch, 'https://ok.test/feed')
    expect(r).toMatchObject({ ok: false, error: 'unsafe' })
    expect(f.mock.calls.map((c) => c[0])).toEqual(['https://ok.test/robots.txt', 'https://ok.test/feed'])
  })

  it('follows a safe redirect, at most three hops, and never redirects a POST', async () => {
    let hops = 0
    const f = vi.fn(async (u: string) => {
      if (u.endsWith('robots.txt')) return res('', 404)
      hops++
      return hops < 3 ? res('', 301, { location: `https://ok${hops}.test/x` }) : res('final')
    })
    const r = await politeFetch(f as unknown as typeof fetch, 'https://ok.test/x')
    expect(r.ok && r.res.text).toBe('final')
    const loop = vi.fn(async (u: string) => (u.endsWith('robots.txt') ? res('', 404) : res('', 301, { location: 'https://ok.test/again' })))
    expect(await politeFetch(loop as unknown as typeof fetch, 'https://ok.test/x')).toMatchObject({ ok: false, error: 'http' })
    const post = vi.fn(async (u: string) => (u.endsWith('robots.txt') ? res('', 404) : res('', 307, { location: 'https://ok.test/y' })))
    expect(await politeFetch(post as unknown as typeof fetch, 'https://ok.test/x', { method: 'POST', body: {} })).toMatchObject({ ok: false })
  })

  it('applies to the configured RSS feeds too', async () => {
    const { fetchRssItems } = await import('./sources/rss')
    netDeps.lookup = internal
    const f = vi.fn()
    expect((await fetchRssItems(f as unknown as typeof fetch, 'https://feeds.example/feed')).ok).toBe(false)
    expect(f).not.toHaveBeenCalled()
  })
})
