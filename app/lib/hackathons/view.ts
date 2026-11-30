/**
 * What the public sees of a hackathon. Candidates, rejected rows, sightings (message excerpts, who spotted
 * it), decisions and Discord ids never leave through here: only approved hackathons, only these fields.
 */
import type { Hackathon, Prisma } from '@prisma/client'

/** The one filter every public read uses. */
export const publicHackathonWhere: Prisma.HackathonWhereInput = { status: 'APPROVED', kind: 'HACKATHON', slug: { not: null } }

export interface PublicHackathon {
  slug: string
  title: string
  organizer: string | null
  url: string
  summary: string | null
  online: boolean | null
  location: string | null
  startsAt: string | null
  endsAt: string | null
  registrationEndsAt: string | null
  submissionEndsAt: string | null
  prizeText: string | null
  tags: string[]
}

const iso = (d: Date | null) => (d ? d.toISOString() : null)

export function toPublicHackathon(h: Pick<Hackathon, 'slug' | 'title' | 'organizer' | 'url' | 'summary' | 'online' | 'location' | 'startsAt' | 'endsAt' | 'registrationEndsAt' | 'submissionEndsAt' | 'prizeText' | 'tags'>): PublicHackathon {
  return {
    slug: h.slug as string,
    title: h.title,
    organizer: h.organizer,
    url: h.url,
    summary: h.summary,
    online: h.online,
    location: h.location,
    startsAt: iso(h.startsAt),
    endsAt: iso(h.endsAt),
    registrationEndsAt: iso(h.registrationEndsAt),
    submissionEndsAt: iso(h.submissionEndsAt),
    prizeText: h.prizeText,
    tags: h.tags,
  }
}

/** The moment a hackathon stops being "upcoming": its submission deadline, else its end, else its start. */
export function effectiveEnd(h: Pick<PublicHackathon, 'submissionEndsAt' | 'endsAt' | 'startsAt'>): Date | null {
  const raw = h.submissionEndsAt ?? h.endsAt ?? h.startsAt
  return raw ? new Date(raw) : null
}

export function isUpcoming(h: Pick<PublicHackathon, 'submissionEndsAt' | 'endsAt' | 'startsAt'>, now: Date): boolean {
  const end = effectiveEnd(h)
  return !end || end.getTime() >= now.getTime()
}

export function sortUpcoming<T extends Pick<PublicHackathon, 'submissionEndsAt' | 'endsAt' | 'startsAt'>>(list: T[]): T[] {
  const key = (h: T) => effectiveEnd(h)?.getTime() ?? Number.MAX_SAFE_INTEGER
  return [...list].sort((a, b) => key(a) - key(b))
}
