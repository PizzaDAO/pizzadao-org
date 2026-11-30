// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { extractLinks, passesPrefilter } from './prefilter'

describe('passesPrefilter', () => {
  it('passes a link to a hackathon site', () => {
    const r = passesPrefilter('Register on https://dorahacks.io/hackathon/example-agent-arena/detail?ref=tg, closes soon.')
    expect(r).toMatchObject({ pass: true, domainHit: true })
    expect(r.links[0]).toBe('https://dorahacks.io/hackathon/example-agent-arena')
  })

  it('passes hackathon words without a link, but keeps no links', () => {
    expect(passesPrefilter('We should enter the next hackathon as a team')).toMatchObject({ pass: true, wordHit: true, links: [] })
    for (const w of ['buildathon', 'a game jam', 'hack week', 'hacker house', 'builder sprint']) expect(passesPrefilter(`any ${w} soon?`).pass).toBe(true)
  })

  it('ignores grants, proposals and chatter', () => {
    expect(passesPrefilter('Proposal: Example DAO EDP-7 funds a builders program. https://forum.example-dao.test/t/edp-7/12').pass).toBe(false)
    expect(passesPrefilter('gm everyone, pizza tonight?').pass).toBe(false)
    expect(passesPrefilter('We are hacking away at the oven').pass).toBe(false)
  })

  it('takes lu.ma only with hack in the text, and extra words only when given', () => {
    expect(passesPrefilter('Join https://lu.ma/abc123 tonight').pass).toBe(false)
    expect(passesPrefilter('Hack night https://lu.ma/abc123').pass).toBe(true)
    expect(passesPrefilter('Hackathon kickoff https://lu.ma/abc123').pass).toBe(true)
    expect(passesPrefilter('Agent Arena Competition is open').pass).toBe(false)
    expect(passesPrefilter('Agent Arena Competition is open', { extraWords: /\bcompetitions?\b/i }).pass).toBe(true)
  })

  it('never returns http links', () => {
    expect(passesPrefilter('hackathon at http://example.com/x and https://example.com/y').links).toEqual(['https://example.com/y'])
  })

  it('extracts links without trailing punctuation', () => {
    expect(extractLinks('see (https://a.test/x), then https://b.test/y.')).toEqual(['https://a.test/x', 'https://b.test/y'])
  })
})
