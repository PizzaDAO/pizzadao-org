// POST /api/admin/pfp-members/portrait { memberId }: draw a portrait for a member (spends OpenAI credit; counted
// against the admin sub-cap and the global cap, never the member's own 5 a day). Production only, because
// previews share the production database. Dread Pizza Roberts only.
import { pfpAdminRoute, jsonBody } from '@/app/lib/pfp-assets/admin-route'
import { isNonProductionDeploy } from '@/app/lib/admin-guard'
import { ForbiddenError, ValidationError } from '@/app/lib/errors/api-errors'
import { drawPortraitForMember } from '@/app/lib/mafia-portrait/admin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 150

export const POST = pfpAdminRoute(async (req, session) => {
  const b = await jsonBody(req)
  const memberId = typeof b.memberId === 'string' ? b.memberId.trim() : ''
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(memberId)) throw new ValidationError('memberId is required', 'memberId')
  if (isNonProductionDeploy()) throw new ForbiddenError('Drawing portraits is only allowed on production (previews share its database)')
  const drawn = await drawPortraitForMember(memberId)
  console.info('[pfp-members] drew portrait', { memberId, portraitId: drawn.portraitId, admin: session.discordId })
  return drawn
})
