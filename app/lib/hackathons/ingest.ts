/**
 * Writes what the sources found: one Hackathon per canonical link (a CANDIDATE until a person decides) and
 * one HackathonSighting per place it was seen. Idempotent on (source, sourceRef) and on the link key, and
 * never touches a hackathon that is already decided: a new sighting of an approved or rejected one only
 * attaches as evidence (it is never re-queued and never re-posted).
 */
import { Prisma } from '@prisma/client'
import { prisma } from '@/app/lib/db'
import { MAX_URL_KEY_LENGTH, needsLinkKey, normalizeHackathonUrl } from './url-key'
import type { CandidateFields, IngestOutcome, SightingInput } from './types'

const trim = (s: string | null | undefined, n: number) => (s ? s.slice(0, n) : null)

/** The failure count on a marker that only counts model errors; null for anything else (a real sighting or a "no hackathon" marker). */
export function errorCount(extracted: unknown): number | null {
  const e = extracted as { errors?: unknown; noHackathon?: unknown } | null | undefined
  return e && typeof e.errors === 'number' && !e.noHackathon ? e.errors : null
}

export interface IngestResult {
  outcome: IngestOutcome
  hackathonId?: string
}

function isUnique(e: unknown): boolean {
  return (e as { code?: string } | null)?.code === 'P2002'
}

function sightingBase(s: SightingInput) {
  return {
    source: s.source,
    sourceRef: s.sourceRef.slice(0, 200),
    sourceUrl: trim(s.sourceUrl, 500),
    excerpt: trim(s.excerpt?.replace(/\s+/g, ' ').trim(), 400),
    byDiscordId: s.byDiscordId ?? null,
    ...(s.extracted === undefined ? {} : { extracted: s.extracted as Prisma.InputJsonValue }),
  }
}

const sightingData = (s: SightingInput, hackathonId: string) => ({ hackathonId, ...sightingBase(s) })

/** Follow merge pointers to the surviving row. */
async function survivor(id: string): Promise<string> {
  let cur = id
  for (let i = 0; i < 5; i++) {
    const row = await prisma.hackathon.findUnique({ where: { id: cur }, select: { mergedIntoId: true } })
    if (!row?.mergedIntoId) return cur
    cur = row.mergedIntoId
  }
  return cur
}

/**
 * Record one hackathon sighting. With `dryRun` nothing is written (the outcome says what would happen).
 */
export async function recordCandidate(fields: CandidateFields, sighting: SightingInput, opts: { dryRun?: boolean } = {}): Promise<IngestResult> {
  const existingSighting = await prisma.hackathonSighting.findUnique({
    where: { source_sourceRef: { source: sighting.source, sourceRef: sighting.sourceRef.slice(0, 200) } },
    select: { id: true, extracted: true },
  })
  if (existingSighting && errorCount(existingSighting.extracted) === null) return { outcome: 'duplicate_sighting' }
  // A marker that only counted model failures gives way to the real sighting of this post.
  if (existingSighting && !opts.dryRun) await prisma.hackathonSighting.delete({ where: { id: existingSighting.id } })

  const norm = fields.url ? normalizeHackathonUrl(fields.url) : null
  if (fields.url && !norm) return { outcome: 'skipped' }
  const urlKey = norm?.key ?? needsLinkKey(`${sighting.source}:${sighting.sourceRef}`)

  const found = await prisma.hackathon.findUnique({ where: { urlKey }, select: { id: true, status: true, mergedIntoId: true } })
  if (found) {
    if (opts.dryRun) return { outcome: 'attached', hackathonId: found.id }
    const id = found.mergedIntoId ? await survivor(found.id) : found.id
    try {
      await prisma.hackathonSighting.create({ data: sightingData(sighting, id) })
    } catch (e) {
      if (isUnique(e)) return { outcome: 'duplicate_sighting' }
      throw e
    }
    return { outcome: 'attached', hackathonId: id }
  }
  if (opts.dryRun) return { outcome: 'would_create' }

  try {
    const created = await prisma.hackathon.create({
      data: {
        title: fields.title.slice(0, 160),
        url: norm?.url ?? '',
        urlKey: urlKey.slice(0, MAX_URL_KEY_LENGTH),
        kind: fields.kind,
        organizer: trim(fields.organizer, 120),
        summary: trim(fields.summary, 1000),
        online: fields.online ?? null,
        location: trim(fields.location, 120),
        startsAt: fields.startsAt ?? null,
        endsAt: fields.endsAt ?? null,
        registrationEndsAt: fields.registrationEndsAt ?? null,
        submissionEndsAt: fields.submissionEndsAt ?? null,
        prizeText: trim(fields.prizeText, 200),
        tags: (fields.tags ?? []).slice(0, 6),
        aiConfidence: fields.confidence ?? null,
        sightings: { create: [sightingBase(sighting)] },
      },
      select: { id: true },
    })
    await prisma.hackathonEvent.create({ data: { hackathonId: created.id, actor: `system:${sighting.source.toLowerCase()}`, kind: 'candidate', via: 'cron', data: { title: fields.title.slice(0, 160), source: sighting.source } } })
    return { outcome: 'created', hackathonId: created.id }
  } catch (e) {
    if (isUnique(e)) {
      // Raced with another run: the row (or the sighting) exists now, so this one is just evidence.
      const again = await prisma.hackathon.findUnique({ where: { urlKey }, select: { id: true } })
      if (!again) return { outcome: 'duplicate_sighting' }
      try {
        await prisma.hackathonSighting.create({ data: sightingData(sighting, again.id) })
      } catch (e2) {
        if (!isUnique(e2)) throw e2
        return { outcome: 'duplicate_sighting' }
      }
      return { outcome: 'attached', hackathonId: again.id }
    }
    throw e
  }
}
