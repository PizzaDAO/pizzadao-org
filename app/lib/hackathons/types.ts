import type { HackathonKind, HackathonSource } from '@prisma/client'

/** What every source hands to the ingest step: a hackathon as far as the source could tell. */
export interface CandidateFields {
  title: string
  /** https link of the event page; '' when only spoken about (the candidate then "needs a link"). */
  url: string
  kind: HackathonKind
  organizer?: string | null
  summary?: string | null
  online?: boolean | null
  location?: string | null
  startsAt?: Date | null
  endsAt?: Date | null
  registrationEndsAt?: Date | null
  submissionEndsAt?: Date | null
  prizeText?: string | null
  tags?: string[]
  confidence?: 'high' | 'medium' | 'low' | null
}

export interface SightingInput {
  source: HackathonSource
  /** Unique per source: the idempotency key. */
  sourceRef: string
  sourceUrl?: string | null
  /** A short excerpt, never a whole message. */
  excerpt?: string | null
  byDiscordId?: string | null
  extracted?: unknown
}

export type IngestOutcome = 'created' | 'attached' | 'duplicate_sighting' | 'would_create' | 'skipped'

export interface SourceResult {
  key: string
  ok: boolean
  /** Items looked at (messages, posts, listings). */
  seen: number
  /** Passed the prefilter / were usable. */
  matched: number
  queued: number
  attached: number
  skipped: number
  error?: string
  /** Dry run only: what would have been queued. */
  wouldQueue?: Array<{ title: string; url: string; kind: string }>
  notes?: string[]
}

export const emptyResult = (key: string): SourceResult => ({ key, ok: true, seen: 0, matched: 0, queued: 0, attached: 0, skipped: 0 })

export const KIND_LABEL: Record<HackathonKind, string> = { HACKATHON: 'Hackathon', GRANT: 'Grant', BOUNTY: 'Bounty', OTHER: 'Other' }
