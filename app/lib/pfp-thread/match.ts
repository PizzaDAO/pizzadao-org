// app/lib/pfp-thread/match.ts
// Pure matching of thread entries to members. Priority: linked X account, then a TWITTER social handle, then
// the normalized mafia name, then (suggestions only) fuzzy name overlap. Merged members never match.
import type { ThreadEntry } from './manifest'

export type MatchHow = 'x' | 'social' | 'name' | 'fuzzy'

export interface MemberLite {
  id: string
  name: string
  discordId: string | null
}
export interface MatchData {
  /** Live members only (mergedInto is null). */
  members: ReadonlyArray<MemberLite>
  xAccounts: ReadonlyArray<{ xUsername: string; discordId: string; memberId: string | null }>
  socials: ReadonlyArray<{ memberId: string; handle: string }>
}
export interface Candidate {
  memberId: string
  name: string
  discordId: string | null
  how: MatchHow
}

const NOISE = new Set(['jr', 'aka'])
const STOP = new Set(['don', 'the', 'de', 'di', 'da', 'of', 'and'])

/** Lowercase, accent-free, no emoji or punctuation, no "jr"/"aka", single spaces. */
export function normalizeName(input: string): string {
  return String(input ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/['‘’]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t && !NOISE.has(t))
    .join(' ')
}

export function normalizeHandle(input: string): string {
  return String(input ?? '').trim().replace(/^@/, '').replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, '').split(/[/?#]/)[0].toLowerCase()
}

function tokens(name: string): string[] {
  return normalizeName(name).split(' ').filter((t) => t && !STOP.has(t))
}

function overlap(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0
  const sb = new Set(b)
  const shared = a.filter((t) => sb.has(t)).length
  return shared / new Set([...a, ...b]).size
}

export function matchEntry(entry: Pick<ThreadEntry, 'name' | 'handle'>, data: MatchData): Candidate[] {
  const byId = new Map(data.members.map((m) => [m.id, m]))
  const byDiscord = new Map<string, MemberLite>()
  for (const m of data.members) if (m.discordId && !byDiscord.has(m.discordId)) byDiscord.set(m.discordId, m)
  const handle = normalizeHandle(entry.handle)
  const out: Candidate[] = []
  const seen = new Set<string>()
  const add = (m: MemberLite | undefined, how: MatchHow) => {
    if (!m || seen.has(m.id)) return
    seen.add(m.id)
    out.push({ memberId: m.id, name: m.name, discordId: m.discordId, how })
  }

  for (const x of data.xAccounts) {
    if (normalizeHandle(x.xUsername) !== handle) continue
    add((x.memberId ? byId.get(x.memberId) : undefined) ?? byDiscord.get(x.discordId), 'x')
  }
  for (const s of data.socials) {
    if (normalizeHandle(s.handle) === handle) add(byId.get(s.memberId), 'social')
  }
  const want = normalizeName(entry.name)
  if (want) for (const m of data.members) if (normalizeName(m.name) === want) add(m, 'name')

  if (out.length > 0) return out

  const wantTokens = tokens(entry.name)
  return data.members
    .map((m) => ({ m, score: overlap(wantTokens, tokens(m.name)) }))
    .filter((r) => r.score >= 0.34)
    .sort((a, b) => b.score - a.score || a.m.id.localeCompare(b.m.id, undefined, { numeric: true }))
    .slice(0, 3)
    .map((r) => ({ memberId: r.m.id, name: r.m.name, discordId: r.m.discordId, how: 'fuzzy' as const }))
}

export function matchThreadEntries<T extends Pick<ThreadEntry, 'name' | 'handle'>>(
  entries: ReadonlyArray<T>,
  data: MatchData,
): Array<{ entry: T; candidates: Candidate[] }> {
  return entries.map((entry) => ({ entry, candidates: matchEntry(entry, data) }))
}
