// app/lib/mafia-portrait/admin.ts
// Admin helpers for /admin/pfp-members: draw a portrait for a member and set a drawn portrait as their PFP.
// Callers (the route wrappers) have already checked Dread Pizza Roberts, CSRF and the production-only guard.
import { put } from '@vercel/blob'
import { Prisma } from '@prisma/client'
import { prisma } from '@/app/lib/db'
import { toggleEnabled } from '@/app/lib/settings/toggles'
import { loadSettings } from '@/app/lib/settings'
import { effectiveInt } from '@/app/lib/settings/numbers'
import { RATE_LIMITS, checkKeyedRateLimit, isUpstashConfigured } from '@/app/lib/rate-limit'
import { fetchMemberById } from '@/app/lib/sheets/member-repository'
import { composeMemberPfp, fetchImageBytes } from '@/app/lib/pfp-assets/compose'
import type { UnlockContext } from '@/app/lib/pfp-assets/unlocks'
import { isOwnBlobUrl } from '@/app/lib/blob-url'
import { ConflictError, NotFoundError, ValidationError, ExternalServiceError } from '@/app/lib/errors/api-errors'
import { PortraitUnavailable, generatePortrait } from './generate'
import { canonicalCrews, canonicalTurtles, portraitCacheKey, sanitizeCharacterName } from './prompt'

export const MAX_ADMIN_VARIANTS = 5
const NO_UNLOCKS: UnlockContext = { level: 0, roleIds: [], approvedMissionIds: [], itemIds: [], grantIds: [] }
const list = (v: unknown) => String(v ?? '').split(/[,;\n]/).map((x) => x.trim()).filter(Boolean)

/** Admin draws get their own cache key per member, so they never collide with (or reuse) the public name cache. */
export const adminCacheKey = (base: string, memberId: string) => `${base}:m${memberId}`

async function loadMember(memberId: string) {
  const row = await prisma.member.findUnique({ where: { id: memberId }, select: { id: true, name: true, discordId: true, mergedInto: true } })
  if (!row || row.mergedInto) throw new NotFoundError('Member not found')
  return row
}

export interface DrawnPortrait {
  portraitId: string
  url: string
  variant: number
  remainingVariants: number
}

export async function drawPortraitForMember(memberId: string): Promise<DrawnPortrait> {
  if (!(await toggleEnabled('portrait.enabled')) || !process.env.OPENAI_API_KEY) {
    throw new ConflictError('Portrait generation is off (settings: Mafia portraits) or has no OpenAI key')
  }
  const member = await loadMember(memberId)
  const name = sanitizeCharacterName(member.name.replace(/[\p{Extended_Pictographic}‍️]+/gu, ' '))
  if (!name) throw new ValidationError('This member has no name to draw', 'memberId')

  const sheet = await fetchMemberById(memberId).catch(() => null)
  const turtles = canonicalTurtles(list(sheet?.['Turtles'] ?? sheet?.['Turtle']))
  const crews = canonicalCrews(list(sheet?.['Crews'] ?? sheet?.['Crew']))

  // Next free variant 0..4 for this member (their own admin draws only).
  const keys = Array.from({ length: MAX_ADMIN_VARIANTS }, (_, v) => adminCacheKey(portraitCacheKey({ name, turtles, crews, variant: v }), memberId))
  const used = new Set((await prisma.mafiaPortrait.findMany({ where: { cacheKey: { in: keys } }, select: { cacheKey: true } })).map((r) => r.cacheKey))
  const variant = keys.findIndex((k) => !used.has(k))
  if (variant === -1) throw new ConflictError(`Already drew ${MAX_ADMIN_VARIANTS} portraits for this member`)

  if (process.env.VERCEL && !isUpstashConfigured()) throw new ConflictError('Rate limits are not configured, refusing to spend')
  const settings = await loadSettings()
  // Global cap first: a refusal there must not burn the admin sub-cap.
  const global = await checkKeyedRateLimit(
    'mafia-portrait-global',
    'all',
    { ...RATE_LIMITS['mafia-portrait-global'], limit: effectiveInt('portrait.dailyCap', settings, RATE_LIMITS['mafia-portrait-global'].limit) },
    { failClosed: true },
  )
  if (!global.success) throw new ConflictError('The daily portrait limit is used up')
  const adminCap = await checkKeyedRateLimit('mafia-portrait-admin', 'all', { ...RATE_LIMITS['mafia-portrait-admin'] }, { failClosed: true })
  if (!adminCap.success) throw new ConflictError('The daily admin draw limit is used up')

  let drawn: { url: string; model: string }
  try {
    drawn = await generatePortrait({ name, turtles, crews })
  } catch (e) {
    if (e instanceof PortraitUnavailable && e.message === 'weapon') throw new ExternalServiceError('The drawing showed a weapon twice. Try again.')
    throw new ExternalServiceError('The portrait could not be drawn. Try again.')
  }
  let row: { id: string; url: string }
  try {
    row = await prisma.mafiaPortrait.create({
      data: { cacheKey: keys[variant], name: name.slice(0, 80), topping: '', filmKey: '', variant, animal: '', model: drawn.model, url: drawn.url, discordId: member.discordId ?? null },
    })
  } catch (e) {
    // Two concurrent draws picked the same variant: the other one won the unique key.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictError('Another draw for this member just finished. Reload and try again.')
    throw e
  }
  return { portraitId: row.id, url: row.url, variant, remainingVariants: MAX_ADMIN_VARIANTS - used.size - 1 }
}

/**
 * Make one drawn portrait the member's PFP. The portrait is copied to pfp-base/<memberId>/portrait-<id>.webp
 * and composed as an "upload" base with no layers (works with or without a Discord id).
 */
export async function setPortraitAsPfp(memberId: string, portraitId: string, replace = false): Promise<{ composedUrl: string }> {
  const member = await loadMember(memberId)
  const portrait = await prisma.mafiaPortrait.findUnique({ where: { id: portraitId } })
  if (!portrait) throw new NotFoundError('Portrait not found')
  const ownedByMember = portrait.cacheKey.endsWith(`:m${memberId}`) || (!!member.discordId && portrait.discordId === member.discordId)
  if (!ownedByMember) throw new ValidationError('That portrait belongs to someone else', 'portraitId')
  if (!isOwnBlobUrl(portrait.url)) throw new ValidationError('Portrait image is not in our storage', 'portraitId')

  // Same guard as the thread import: a member's own saved PFP is only overwritten on purpose.
  const existing = await prisma.memberPfp.findUnique({ where: { memberId }, select: { composedUrl: true } })
  if (existing?.composedUrl && !replace) throw new ConflictError('This member already has their own PFP. Tick Replace to overwrite it.')

  const bytes = await fetchImageBytes(portrait.url)
  const blob = await put(`pfp-base/${memberId}/portrait-${portrait.id}.webp`, bytes, {
    access: 'public',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'image/webp',
  })
  const { composedUrl } = await composeMemberPfp({
    memberId,
    discordId: member.discordId ?? '',
    base: { kind: 'upload', url: blob.url },
    layers: [],
    ctx: NO_UNLOCKS,
  })
  return { composedUrl }
}
