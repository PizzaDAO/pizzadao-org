/**
 * Fuzzy duplicate suggestions for the review queue. Only ever a SUGGESTION: a person decides to merge.
 */

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'for', 'in', 'on', 'to', 'at', 'by', 'with', 'hackathon', 'hack', 'global', 'online', 'virtual'])

export function titleTokens(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t))
}

export function titleSimilarity(a: string, b: string): number {
  const x = new Set(titleTokens(a))
  const y = new Set(titleTokens(b))
  if (x.size === 0 || y.size === 0) return 0
  let both = 0
  for (const t of x) if (y.has(t)) both++
  return both / (x.size + y.size - both)
}

interface Comparable {
  id: string
  title: string
  startsAt?: Date | string | null
}

const MONTH_MS = 31 * 24 * 3600 * 1000

function sameMonthish(a?: Date | string | null, b?: Date | string | null): boolean {
  // Unknown dates do not rule a match out.
  if (!a || !b) return true
  return Math.abs(new Date(a).getTime() - new Date(b).getTime()) <= MONTH_MS
}

/** Others that look like the same event: similar title (>= 0.6) and a start within a month of each other. */
export function similarTo<T extends Comparable>(target: Comparable, others: readonly T[], threshold = 0.6): T[] {
  return others
    .filter((o) => o.id !== target.id && titleSimilarity(target.title, o.title) >= threshold && sameMonthish(target.startsAt, o.startsAt))
    .sort((p, q) => titleSimilarity(target.title, q.title) - titleSimilarity(target.title, p.title))
    .slice(0, 3)
}

/** A URL-safe slug from a title, at most 60 chars. */
export function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/g, '') || 'hackathon'
  )
}
