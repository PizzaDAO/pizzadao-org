// GET  /api/admin/pfp-thread: the thread manifest with match candidates and each candidate's current PFP.
// POST /api/admin/pfp-thread { tweetId, memberId, crop?, replace? }: set that member's PFP to the thread image.
//
// Dread Pizza Roberts only, CSRF-checked (pfpAdminRoute). The client never sends a URL: the image comes from
// the committed manifest row for tweetId, fetched from pbs.twimg.com only. One admin click per member, never
// a bulk apply. Previews share the production database, so writes are refused off production.
// No migration: "already set" is read from MemberPfp.baseUrl containing xthread-<tweetId>.
import { put } from '@vercel/blob'
import { prisma } from '@/app/lib/db'
import { pfpAdminRoute, jsonBody } from '@/app/lib/pfp-assets/admin-route'
import { isNonProductionDeploy } from '@/app/lib/admin-guard'
import { composeMemberPfp } from '@/app/lib/pfp-assets/compose'
import type { UnlockContext } from '@/app/lib/pfp-assets/unlocks'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/app/lib/errors/api-errors'
import { THREAD_CROPS, findThreadEntry, threadImageUrl, type ThreadCrop } from '@/app/lib/pfp-thread/manifest'
import { cropThreadImage, fetchThreadImage } from '@/app/lib/pfp-thread/image'
import { loadThreadRows } from '@/app/lib/pfp-thread/load'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** No layers are applied, so nothing needs unlocking (and no Discord call is made). */
const NO_UNLOCKS: UnlockContext = { level: 0, roleIds: [], approvedMissionIds: [], itemIds: [], grantIds: [] }

export const GET = pfpAdminRoute(async () => ({ rows: await loadThreadRows() }))

export const POST = pfpAdminRoute(async (req, session) => {
  const b = await jsonBody(req)
  const entry = findThreadEntry(b.tweetId)
  if (!entry) throw new ValidationError('Unknown thread post', 'tweetId')
  if (entry.redraw) throw new ValidationError('This image shows a weapon and is never imported. Draw a gun-free portrait in /admin/pfp-members.', 'tweetId')
  const memberId = typeof b.memberId === 'string' ? b.memberId.trim() : ''
  if (!memberId || memberId.length > 40 || !/^[A-Za-z0-9_-]+$/.test(memberId)) throw new ValidationError('memberId is required', 'memberId')
  if (b.crop !== undefined && !(THREAD_CROPS as readonly unknown[]).includes(b.crop)) throw new ValidationError('Unknown crop', 'crop')
  const crop = (b.crop ?? entry.crop) as ThreadCrop
  const replace = b.replace === true

  if (isNonProductionDeploy()) throw new ForbiddenError('Setting PFPs is only allowed on production (previews share its database)')

  const member = await prisma.member.findUnique({ where: { id: memberId }, select: { id: true, discordId: true, mergedInto: true } })
  if (!member || member.mergedInto) throw new NotFoundError('Member not found')

  const existing = await prisma.memberPfp.findUnique({ where: { memberId }, select: { composedUrl: true, baseUrl: true, layers: true } })
  // Re-running the same image is idempotent only while nothing was added on top (a layered PFP needs Replace).
  const hasLayers = Array.isArray(existing?.layers) && existing.layers.length > 0
  const sameImage = !!existing?.baseUrl?.includes(`xthread-${entry.tweetId}`) && !hasLayers
  if (existing?.composedUrl && !sameImage && !replace) {
    throw new ConflictError('This member already has their own PFP. Tick Replace to overwrite it.')
  }

  const png = await cropThreadImage(await fetchThreadImage(threadImageUrl(entry)), crop)
  const blob = await put(`pfp-base/${memberId}/xthread-${entry.tweetId}.png`, png, {
    access: 'public',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'image/png',
  })
  const { composedUrl } = await composeMemberPfp({
    memberId,
    discordId: member.discordId ?? '',
    base: { kind: 'upload', url: blob.url },
    layers: [],
    ctx: NO_UNLOCKS,
  })
  console.info('[pfp-thread] set', { tweetId: entry.tweetId, memberId, crop, replaced: !!existing?.composedUrl && !sameImage, admin: session.discordId })
  return { ok: true, composedUrl }
})
