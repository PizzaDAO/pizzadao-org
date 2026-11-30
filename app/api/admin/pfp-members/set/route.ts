// POST /api/admin/pfp-members/set { memberId, portraitId }: make a drawn portrait the member's PFP.
// Dread Pizza Roberts only; production only (previews share the production database).
import { pfpAdminRoute, jsonBody } from '@/app/lib/pfp-assets/admin-route'
import { isNonProductionDeploy } from '@/app/lib/admin-guard'
import { ForbiddenError, ValidationError } from '@/app/lib/errors/api-errors'
import { setPortraitAsPfp } from '@/app/lib/mafia-portrait/admin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export const POST = pfpAdminRoute(async (req, session) => {
  const b = await jsonBody(req)
  const memberId = typeof b.memberId === 'string' ? b.memberId.trim() : ''
  const portraitId = typeof b.portraitId === 'string' ? b.portraitId.trim() : ''
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(memberId)) throw new ValidationError('memberId is required', 'memberId')
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(portraitId)) throw new ValidationError('portraitId is required', 'portraitId')
  if (isNonProductionDeploy()) throw new ForbiddenError('Setting PFPs is only allowed on production (previews share its database)')
  const r = await setPortraitAsPfp(memberId, portraitId, b.replace === true)
  console.info('[pfp-members] set portrait as pfp', { memberId, portraitId, admin: session.discordId })
  return { ok: true, ...r }
})
