/**
 * Review-queue actions: edit, approve, reject, merge, add by hand. Every action is one audited step
 * (HackathonEvent) and the decision rules live here, not in the routes or the page.
 */
import { Prisma } from '@prisma/client'
import type { Hackathon, HackathonKind } from '@prisma/client'
import { prisma } from '@/app/lib/db'
import { getSetting } from '@/app/lib/settings'
import { parseHttpsUrl } from '@/app/lib/mission-verify/proof-links'
import { unfurlProof } from '@/app/lib/mission-verify/unfurl'
import { robotsAllows } from './http'
import { slugify } from './dedupe'
import { MAX_URL_KEY_LENGTH, isListingUrl, isNeedsLinkKey, normalizeHackathonUrl } from './url-key'

export type ServiceResult<T = Record<string, unknown>> = ({ ok: true } & T) | { ok: false; status: number; error: string; existingId?: string }

const fail = (status: number, error: string, extra: { existingId?: string } = {}) => ({ ok: false as const, status, error, ...extra })

const KINDS: readonly HackathonKind[] = ['HACKATHON', 'GRANT', 'BOUNTY', 'OTHER']

export interface EditPatch {
  title?: string
  url?: string
  kind?: string
  organizer?: string | null
  summary?: string | null
  online?: boolean | null
  location?: string | null
  startsAt?: string | null
  endsAt?: string | null
  registrationEndsAt?: string | null
  submissionEndsAt?: string | null
  prizeText?: string | null
  tags?: string[]
  /** Team size cap for this event (null: the hackathons.maxTeamSize setting). */
  teamMax?: number | null
}

function parseDate(v: unknown): Date | null | undefined {
  if (v === undefined) return undefined
  if (v === null || v === '') return null
  if (typeof v !== 'string') return undefined
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? undefined : d
}

const text = (v: unknown, max: number): string | null | undefined => {
  if (v === undefined) return undefined
  if (v === null) return null
  if (typeof v !== 'string') return undefined
  const t = v.replace(/\s+/g, ' ').trim()
  return t ? t.slice(0, max) : null
}

/** Validate an edit into Prisma data. Returns an error message for a bad field. */
export function buildEditData(patch: EditPatch): { data: Prisma.HackathonUpdateInput; error?: string } {
  const data: Prisma.HackathonUpdateInput = {}
  if (patch.title !== undefined) {
    const t = text(patch.title, 160)
    if (!t) return { data, error: 'The title cannot be empty' }
    data.title = t
  }
  if (patch.kind !== undefined) {
    if (!KINDS.includes(patch.kind as HackathonKind)) return { data, error: 'Unknown kind' }
    data.kind = patch.kind as HackathonKind
  }
  for (const f of ['organizer', 'location', 'prizeText'] as const) {
    if (patch[f] !== undefined) {
      const t = text(patch[f], f === 'prizeText' ? 200 : 120)
      if (t === undefined) return { data, error: `Bad ${f}` }
      data[f] = t
    }
  }
  if (patch.summary !== undefined) {
    const t = text(patch.summary, 1000)
    if (t === undefined) return { data, error: 'Bad summary' }
    data.summary = t
  }
  if (patch.online !== undefined) {
    if (patch.online !== null && typeof patch.online !== 'boolean') return { data, error: 'Bad online flag' }
    data.online = patch.online
  }
  for (const f of ['startsAt', 'endsAt', 'registrationEndsAt', 'submissionEndsAt'] as const) {
    if (patch[f] !== undefined) {
      const d = parseDate(patch[f])
      if (d === undefined) return { data, error: `Bad date in ${f}` }
      data[f] = d
    }
  }
  if (patch.teamMax !== undefined) {
    if (patch.teamMax !== null && (typeof patch.teamMax !== 'number' || !Number.isInteger(patch.teamMax) || patch.teamMax < 1 || patch.teamMax > 20)) return { data, error: 'The team size must be 1 to 20 (or empty)' }
    data.teamMax = patch.teamMax
  }
  if (patch.tags !== undefined) {
    if (!Array.isArray(patch.tags)) return { data, error: 'Bad tags' }
    data.tags = [...new Set(patch.tags.filter((t): t is string => typeof t === 'string').map((t) => t.toLowerCase().replace(/[^a-z0-9 +-]/g, '').trim()).filter(Boolean))].slice(0, 6)
  }
  return { data }
}

async function audit(hackathonId: string, actor: string, kind: string, data?: Prisma.InputJsonValue, via = 'admin') {
  await prisma.hackathonEvent.create({ data: { hackathonId, actor, kind, via, ...(data === undefined ? {} : { data }) } })
}

export async function editHackathon(id: string, patch: EditPatch, actor: string): Promise<ServiceResult> {
  const row = await prisma.hackathon.findUnique({ where: { id }, select: { id: true, status: true, urlKey: true } })
  if (!row) return fail(404, 'Not found')
  const { data, error } = buildEditData(patch)
  if (error) return fail(400, error)
  if (patch.url !== undefined) {
    const n = normalizeHackathonUrl(patch.url)
    if (!n) return fail(400, 'The link must be an https address')
    if (isListingUrl(n)) return fail(400, 'That is a listing page, not one event')
    if (n.key !== row.urlKey) {
      const taken = await prisma.hackathon.findUnique({ where: { urlKey: n.key }, select: { id: true } })
      if (taken) return fail(409, 'Another hackathon already uses that link: merge them instead', { existingId: taken.id })
    }
    data.url = n.url
    data.urlKey = n.key
  }
  if (Object.keys(data).length === 0) return fail(400, 'Nothing to change')
  try {
    await prisma.hackathon.update({ where: { id }, data })
  } catch (e) {
    if ((e as { code?: string })?.code === 'P2002') return fail(409, 'Another hackathon already uses that link')
    throw e
  }
  await audit(id, actor, 'edited', { fields: Object.keys(patch) })
  return { ok: true }
}

async function uniqueSlug(title: string): Promise<string> {
  const base = slugify(title)
  for (let n = 1; n < 50; n++) {
    const slug = n === 1 ? base : `${base.slice(0, 55)}-${n}`
    const taken = await prisma.hackathon.findUnique({ where: { slug }, select: { id: true } })
    if (!taken) return slug
  }
  return `${base.slice(0, 50)}-${Date.now().toString(36)}`
}

export interface ApproveInput {
  /** Roles to tag on the post; only roles in the allowlist setting are kept. */
  pingRoleIds?: string[]
  /** The approver confirms there is no known submission deadline. */
  deadlineUnknown?: boolean
}

export async function approveHackathon(id: string, input: ApproveInput, actor: string): Promise<ServiceResult<{ slug: string; droppedRoles: string[] }>> {
  const row = await prisma.hackathon.findUnique({ where: { id } })
  if (!row) return fail(404, 'Not found')
  if (row.status === 'APPROVED') return fail(409, 'Already approved')
  if (row.mergedIntoId) return fail(409, 'This one was merged into another hackathon')
  if (row.kind !== 'HACKATHON') return fail(400, 'Only hackathons can be approved: change the kind, or reject it')
  if (isNeedsLinkKey(row.urlKey) || !row.url) return fail(400, 'Add the event link first (this one only has a spoken mention)')
  const n = normalizeHackathonUrl(row.url)
  if (!n || isListingUrl(n)) return fail(400, 'The link is not a valid event page')
  if (!row.submissionEndsAt && !row.endsAt && !input.deadlineUnknown) return fail(400, 'Add a submission deadline (or the end date), or confirm the deadline is unknown')
  const allow = new Set(await getSetting('hackathons.pingRoleAllowlist'))
  const wanted = [...new Set(input.pingRoleIds ?? [])]
  const pingRoleIds = wanted.filter((r) => allow.has(r))
  const droppedRoles = wanted.filter((r) => !allow.has(r))
  const slug = row.slug ?? (await uniqueSlug(row.title))
  const claimed = await prisma.hackathon.updateMany({
    where: { id, status: { in: ['CANDIDATE', 'REJECTED'] } },
    data: { status: 'APPROVED', slug, pingRoleIds, decidedBy: actor, decidedAt: new Date(), rejectReason: null },
  })
  if (claimed.count === 0) return fail(409, 'Someone else just decided this one')
  await audit(id, actor, 'approved', { slug, pingRoleIds, droppedRoles })
  return { ok: true, slug, droppedRoles }
}

export async function rejectHackathon(id: string, reason: string, actor: string): Promise<ServiceResult> {
  const why = (reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  const claimed = await prisma.hackathon.updateMany({
    where: { id, status: { in: ['CANDIDATE', 'APPROVED'] } },
    data: { status: 'REJECTED', rejectReason: why || null, decidedBy: actor, decidedAt: new Date() },
  })
  if (claimed.count === 0) return fail(409, 'Not found or already rejected')
  await audit(id, actor, 'rejected', { reason: why })
  return { ok: true }
}

/** Fold a duplicate candidate into the survivor: its sightings move over, empty fields are filled, and it is closed. */
export async function mergeHackathon(id: string, intoId: string, actor: string): Promise<ServiceResult> {
  if (id === intoId) return fail(400, 'Pick a different hackathon to merge into')
  const [dupe, into] = await Promise.all([prisma.hackathon.findUnique({ where: { id } }), prisma.hackathon.findUnique({ where: { id: intoId } })])
  if (!dupe || !into) return fail(404, 'Not found')
  if (dupe.status !== 'CANDIDATE') return fail(409, 'Only a candidate can be merged into another hackathon')
  if (into.mergedIntoId) return fail(409, 'That hackathon was itself merged: pick the one it was merged into')
  const fill: Prisma.HackathonUpdateInput = {}
  if (!into.organizer && dupe.organizer) fill.organizer = dupe.organizer
  if (!into.summary && dupe.summary) fill.summary = dupe.summary
  if (!into.location && dupe.location) fill.location = dupe.location
  if (!into.prizeText && dupe.prizeText) fill.prizeText = dupe.prizeText
  if (into.online === null && dupe.online !== null) fill.online = dupe.online
  for (const f of ['startsAt', 'endsAt', 'registrationEndsAt', 'submissionEndsAt'] as const) if (!into[f] && dupe[f]) fill[f] = dupe[f]
  // A candidate that only had a spoken mention can take the real link.
  if (isNeedsLinkKey(into.urlKey) && !isNeedsLinkKey(dupe.urlKey)) return fail(409, 'Merge the other way: the link belongs to the survivor')
  const closed = await prisma.hackathon.updateMany({ where: { id, status: 'CANDIDATE' }, data: { status: 'REJECTED', mergedIntoId: intoId, rejectReason: 'merged', decidedBy: actor, decidedAt: new Date() } })
  if (closed.count === 0) return fail(409, 'Someone else just decided this one')
  await prisma.hackathonSighting.updateMany({ where: { hackathonId: id }, data: { hackathonId: intoId } })
  if (Object.keys(fill).length) await prisma.hackathon.update({ where: { id: intoId }, data: fill })
  await audit(intoId, actor, 'merged', { from: id })
  await audit(id, actor, 'merged', { into: intoId })
  return { ok: true }
}

export interface ManualInput {
  url: string
  title?: string
  kind?: string
}

/** Add a hackathon by pasting its link. The page title is read (politely) to pre-fill the form. */
export async function addManual(input: ManualInput, actor: string, deps: { fetchImpl?: typeof fetch } = {}): Promise<ServiceResult<{ id: string }>> {
  const n = normalizeHackathonUrl(input.url)
  if (!n) return fail(400, 'Paste an https link to the event page')
  if (isListingUrl(n)) return fail(400, 'That is a listing page, not one event')
  const taken = await prisma.hackathon.findUnique({ where: { urlKey: n.key }, select: { id: true } })
  if (taken) return fail(409, 'That link is already in the list', { existingId: taken.id })
  let title = text(input.title, 160) ?? null
  let summary: string | null = null
  if (!title) {
    // Pre-fill from the page's own title and description, if its robots.txt allows a visit.
    const fetchImpl = deps.fetchImpl ?? fetch
    const allowed = await robotsAllows(fetchImpl, n.url).catch(() => ({ ok: false as const, reason: 'error' }))
    if (allowed.ok && parseHttpsUrl(n.url)) {
      const preview = await unfurlProof(n.url, { fetchImpl }).catch(() => null)
      title = preview?.title ? text(preview.title, 160) ?? null : null
      summary = preview?.description ? text(preview.description, 1000) ?? null : null
    }
  }
  const kind = KINDS.includes(input.kind as HackathonKind) ? (input.kind as HackathonKind) : 'HACKATHON'
  try {
    const created = await prisma.hackathon.create({
      data: {
        title: title ?? n.host,
        url: n.url,
        urlKey: n.key.slice(0, MAX_URL_KEY_LENGTH),
        kind,
        summary,
        sightings: { create: [{ source: 'MANUAL', sourceRef: `manual:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, byDiscordId: actor, excerpt: 'Added by hand' }] },
      },
      select: { id: true },
    })
    await audit(created.id, actor, 'candidate', { source: 'MANUAL' })
    return { ok: true, id: created.id }
  } catch (e) {
    if ((e as { code?: string })?.code === 'P2002') return fail(409, 'That link is already in the list')
    throw e
  }
}

export type HackathonRow = Hackathon
