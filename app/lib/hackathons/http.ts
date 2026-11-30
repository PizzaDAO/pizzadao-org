/**
 * Polite HTTP for the hackathon sources: a clear user agent, a timeout and a size cap on every request,
 * robots.txt honoured for every site that is not an API we were given a key for, and never a throw.
 * Nothing here logs in, solves a bot check or sends cookies: a site that shows a challenge is skipped.
 */
import { fetchCapped, type CappedResponse } from '@/app/lib/mission-verify/net'

export const HACKATHON_USER_AGENT = 'PizzaDAOHackathonBot/1.0 (+https://pizzadao.org/hackathons)'
export const SOURCE_TIMEOUT_MS = 8000
export const SOURCE_MAX_BYTES = 1024 * 1024

export type Fetch = typeof fetch

export interface RobotsGroup {
  agents: string[]
  rules: Array<{ allow: boolean; path: string }>
}

/** Parse robots.txt into groups. Tolerant: unknown lines are ignored. */
export function parseRobots(text: string): RobotsGroup[] {
  const groups: RobotsGroup[] = []
  let cur: RobotsGroup | null = null
  let lastWasAgent = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line)
    if (!m) continue
    const field = m[1].toLowerCase()
    const value = m[2].trim()
    if (field === 'user-agent') {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], rules: [] }
        groups.push(cur)
      }
      cur.agents.push(value.toLowerCase())
      lastWasAgent = true
    } else if ((field === 'allow' || field === 'disallow') && cur) {
      lastWasAgent = false
      // An empty Disallow allows everything.
      if (value) cur.rules.push({ allow: field === 'allow', path: value })
    } else {
      lastWasAgent = false
    }
  }
  return groups
}

function ruleMatches(rulePath: string, path: string): boolean {
  // Support * and a trailing $ as robots.txt does.
  const esc = rulePath.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  const re = new RegExp(`^${esc.endsWith('$') ? `${esc.slice(0, -1)}$` : esc}`)
  return re.test(path)
}

/** Whether our agent may fetch `path` under these groups (the most specific group wins; the longest rule wins; ties allow). */
export function robotsAllowsPath(groups: RobotsGroup[], path: string, agentToken = 'pizzadaohackathonbot'): boolean {
  const specific = groups.filter((g) => g.agents.some((a) => a !== '*' && agentToken.includes(a)))
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes('*'))
  let best: { allow: boolean; len: number } | null = null
  for (const g of chosen) {
    for (const r of g.rules) {
      if (!ruleMatches(r.path, path)) continue
      const len = r.path.length
      if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len }
    }
  }
  return best ? best.allow : true
}

const robotsCache = new Map<string, { at: number; groups: RobotsGroup[] | 'blocked' }>()
const ROBOTS_TTL_MS = 6 * 60 * 60 * 1000

/** Test hook. */
export function clearRobotsCache(): void {
  robotsCache.clear()
}

/** A Cloudflare-style bot check or access wall (we skip those sites, we never get past them). */
export function looksLikeBotCheck(status: number, body: string): boolean {
  if (status === 403 || status === 429 || status === 503) return /just a moment|cf-chl|challenge-platform|captcha|enable javascript/i.test(body) || status === 403
  return /<title>\s*just a moment/i.test(body)
}

/**
 * Whether robots.txt lets us fetch this URL. A missing robots.txt (404/410) allows everything; an
 * unreachable one, a bot check or an error means we do NOT fetch (we cannot tell what the site wants).
 */
export async function robotsAllows(fetchImpl: Fetch, rawUrl: string, now: number = Date.now()): Promise<{ ok: true } | { ok: false; reason: string }> {
  let u: URL
  try {
    u = new URL(rawUrl)
  } catch {
    return { ok: false, reason: 'bad_url' }
  }
  const origin = u.origin
  let entry = robotsCache.get(origin)
  if (!entry || now - entry.at > ROBOTS_TTL_MS) {
    const res = await fetchCapped(fetchImpl, `${origin}/robots.txt`, { headers: { 'User-Agent': HACKATHON_USER_AGENT, Accept: 'text/plain' } }, { timeoutMs: SOURCE_TIMEOUT_MS, maxBytes: 200 * 1024 })
    let groups: RobotsGroup[] | 'blocked'
    if (!res) groups = 'blocked'
    else if (res.status === 404 || res.status === 410) groups = []
    else if (!res.ok || looksLikeBotCheck(res.status, res.text) || /<html/i.test(res.text.slice(0, 500))) groups = 'blocked'
    else groups = parseRobots(res.text)
    entry = { at: now, groups }
    robotsCache.set(origin, entry)
  }
  if (entry.groups === 'blocked') return { ok: false, reason: 'robots_unreachable_or_blocked' }
  return robotsAllowsPath(entry.groups, u.pathname + u.search) ? { ok: true } : { ok: false, reason: 'disallowed_by_robots' }
}

export interface PoliteResult {
  res: CappedResponse
}

export type PoliteError = 'robots' | 'network' | 'bot_check' | 'http'

/** GET (or a JSON POST) a public page: robots first, then a capped request. Returns the response or why not. */
export async function politeFetch(
  fetchImpl: Fetch,
  url: string,
  opts: { method?: 'GET' | 'POST'; body?: unknown; accept?: string; skipRobots?: boolean; maxBytes?: number; timeoutMs?: number } = {},
): Promise<{ ok: true; res: CappedResponse } | { ok: false; error: PoliteError; detail?: string }> {
  if (!opts.skipRobots) {
    const allowed = await robotsAllows(fetchImpl, url)
    if (!allowed.ok) return { ok: false, error: allowed.reason === 'disallowed_by_robots' ? 'robots' : 'bot_check', detail: allowed.reason }
  }
  const headers: Record<string, string> = { 'User-Agent': HACKATHON_USER_AGENT, Accept: opts.accept ?? 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5' }
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetchCapped(
    fetchImpl,
    url,
    { method: opts.method ?? 'GET', headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}), redirect: 'follow', credentials: 'omit' },
    { timeoutMs: opts.timeoutMs ?? SOURCE_TIMEOUT_MS, maxBytes: opts.maxBytes ?? SOURCE_MAX_BYTES },
  )
  if (!res) return { ok: false, error: 'network' }
  if (looksLikeBotCheck(res.status, res.text)) return { ok: false, error: 'bot_check', detail: `http ${res.status}` }
  if (!res.ok) return { ok: false, error: 'http', detail: `http ${res.status}` }
  return { ok: true, res }
}
