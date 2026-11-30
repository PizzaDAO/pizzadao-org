// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { isListingUrl, needsLinkKey, isNeedsLinkKey, normalizeHackathonUrl } from './url-key'

const key = (u: string) => normalizeHackathonUrl(u)?.key

describe('normalizeHackathonUrl', () => {
  it('rejects http, credentials, odd ports, IPs, localhost and junk', () => {
    for (const bad of ['http://example.com/x', 'https://user:pw@example.com/x', 'https://example.com:8443/x', 'https://127.0.0.1/x', 'https://localhost/x', 'https://[::1]/x', 'ftp://example.com', 'not a url', '', null, undefined]) {
      expect(normalizeHackathonUrl(bad as string)).toBeNull()
    }
  })

  it('lowercases the host, strips www, query, fragment and trailing slash', () => {
    expect(normalizeHackathonUrl('https://WWW.Example.com/Hack/Path/?utm_source=x#top')).toEqual({ url: 'https://example.com/Hack/Path', key: 'example.com/hack/path', host: 'example.com' })
    expect(key('https://example.com/')).toBe('example.com')
  })

  it('reduces devpost and devfolio subdomains to the event', () => {
    expect(key('https://sample-chain-hack.devpost.com/?utm=tg')).toBe('sample-chain-hack.devpost.com')
    expect(key('https://sample-chain-hack.devpost.com/rules')).toBe('sample-chain-hack.devpost.com')
    expect(key('https://example-onchain.devfolio.co/overview')).toBe('example-onchain.devfolio.co')
  })

  it('reduces ethglobal and dorahacks event sub-pages to the event root', () => {
    expect(key('https://ethglobal.com/events/example-global/overview?ref=x')).toBe('ethglobal.com/events/example-global')
    expect(key('https://www.ethglobal.com/events/example-global/prizes')).toBe('ethglobal.com/events/example-global')
    expect(key('https://dorahacks.io/hackathon/example-agent-arena/detail?ref=tg')).toBe('dorahacks.io/hackathon/example-agent-arena')
  })

  it('refuses over-long links', () => {
    expect(normalizeHackathonUrl(`https://example.com/${'a'.repeat(400)}`)).toBeNull()
  })

  it('knows listing pages and needs-link keys', () => {
    expect(isListingUrl(normalizeHackathonUrl('https://ethglobal.com/events')!)).toBe(true)
    expect(isListingUrl(normalizeHackathonUrl('https://devpost.com/')!)).toBe(true)
    expect(isListingUrl(normalizeHackathonUrl('https://ethglobal.com/events/example-global')!)).toBe(false)
    expect(isNeedsLinkKey(needsLinkKey('call:abc:1'))).toBe(true)
    expect(isNeedsLinkKey('example.com/x')).toBe(false)
  })
})
