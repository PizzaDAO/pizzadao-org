/**
 * Canonical form of a hackathon link, and the dedupe key built from it (Hackathon.urlKey).
 * Only https links are accepted. The key is host + path with the query, fragment, "www." and trailing
 * slash removed, and known organizer sites reduced to the event root, so the same event posted with
 * different tracking parameters or sub-pages is one row.
 */

export const MAX_URL_LENGTH = 500
export const MAX_URL_KEY_LENGTH = 300

export interface NormalizedUrl {
  /** The link to store and show (https, no query or fragment, no trailing slash except the bare host). */
  url: string
  /** host + path, lowercase: the unique dedupe key. */
  key: string
  host: string
}

/** Subdomain-per-event sites: the event is the subdomain, whatever the path. */
const SUBDOMAIN_EVENT_SITES = ['devpost.com', 'devfolio.co', 'taikai.network']

function isIpOrLocal(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':') || host === 'localhost' || !host.includes('.')
}

export function normalizeHackathonUrl(raw: string | null | undefined): NormalizedUrl | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2000) return null
  let u: URL
  try {
    u = new URL(trimmed)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null
  const host = u.hostname.toLowerCase().replace(/^www\./, '')
  if (!host || isIpOrLocal(host)) return null
  let path = decodeSafe(u.pathname).replace(/\/{2,}/g, '/')
  const segs = path.split('/').filter(Boolean)

  for (const site of SUBDOMAIN_EVENT_SITES) {
    // Subdomains name the event (acme.devpost.com); the bare site is not an event.
    if (host.endsWith(`.${site}`) && !['www', 'api', 'info'].includes(host.slice(0, -site.length - 1))) {
      path = site === 'taikai.network' ? path : ''
      break
    }
  }
  if (host === 'ethglobal.com' && segs[0] === 'events' && segs[1]) path = `/events/${segs[1]}`
  else if (host === 'dorahacks.io' && segs[0] === 'hackathon' && segs[1]) path = `/hackathon/${segs[1]}`
  path = path.replace(/\/+$/, '')

  const key = `${host}${path}`.toLowerCase()
  const url = `https://${host}${path}`
  if (key.length > MAX_URL_KEY_LENGTH || url.length > MAX_URL_LENGTH) return null
  return { url, key, host }
}

function decodeSafe(s: string): string {
  try {
    return decodeURI(s)
  } catch {
    return s
  }
}

/** The hosts that are listing pages, not one event (a link to them is not a hackathon). */
export function isListingUrl(n: NormalizedUrl): boolean {
  return ['ethglobal.com/events', 'devfolio.co/hackathons', 'devpost.com/hackathons', 'dorahacks.io/hackathon', 'devpost.com', 'ethglobal.com', 'devfolio.co', 'dorahacks.io'].includes(n.key)
}

/** A key for a candidate that has no link yet (a spoken mention): unique per sighting, never a real address. */
export function needsLinkKey(sourceRef: string): string {
  return `needs-link:${sourceRef}`.slice(0, MAX_URL_KEY_LENGTH)
}

export function isNeedsLinkKey(key: string): boolean {
  return key.startsWith('needs-link:')
}
