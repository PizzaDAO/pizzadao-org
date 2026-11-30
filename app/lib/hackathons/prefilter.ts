/**
 * The cheap first pass every source text goes through, before any model call: only text that links to a
 * known hackathon site, or says hackathon-ish words, goes on. Everything else is ignored and never stored.
 */
import { normalizeHackathonUrl } from './url-key'

/** Sites where hackathons live. A link to one of them is enough to look closer. */
export const HACKATHON_DOMAINS = [
  'devpost.com',
  'ethglobal.com',
  'dorahacks.io',
  'devfolio.co',
  'taikai.network',
  'akindo.io',
  'hackquest.io',
  'buidlbox.io',
  'encode.club',
  'lablab.ai',
  'gitcoin.co',
  'questbook.xyz',
] as const

export const HACKATHON_WORDS = /\b(hackathons?|buildathons?|hack ?week|hacker houses?|game jams?|build(er)? (sprint|competition)s?)\b/i

const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi

/** Every http(s) link in a text, trailing punctuation trimmed, deduplicated. */
export function extractLinks(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(URL_RE)) {
    const link = m[0].replace(/[.,;:!?]+$/, '')
    if (!out.includes(link)) out.push(link)
  }
  return out
}

export function isHackathonDomain(host: string): boolean {
  const h = host.toLowerCase().replace(/^www\./, '')
  return HACKATHON_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`))
}

export interface PrefilterResult {
  pass: boolean
  /** https links worth reading, hackathon sites first. */
  links: string[]
  domainHit: boolean
  wordHit: boolean
}

export function passesPrefilter(text: string, opts: { extraWords?: RegExp } = {}): PrefilterResult {
  const all = extractLinks(text)
  const https: Array<{ url: string; host: string }> = []
  for (const l of all) {
    const n = normalizeHackathonUrl(l)
    if (n) https.push({ url: n.url, host: n.host })
  }
  const domainLinks = https.filter((l) => isHackathonDomain(l.host) || (l.host === 'lu.ma' && /hack/i.test(text)) || (l.host === 'superteam.fun' && /\/earn/.test(l.url)))
  const wordHit = HACKATHON_WORDS.test(text) || (opts.extraWords?.test(text) ?? false)
  const domainHit = domainLinks.length > 0
  const links = [...domainLinks, ...https.filter((l) => !domainLinks.includes(l))].map((l) => l.url)
  return { pass: domainHit || wordHit, links: [...new Set(links)], domainHit, wordHit }
}
