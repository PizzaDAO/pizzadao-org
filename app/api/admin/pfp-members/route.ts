// GET /api/admin/pfp-members?callId=&days=&q=: members without a PFP of their own (or a name search), plus the
// recent calls for the filter. Dread Pizza Roberts only.
import { pfpAdminRoute } from '@/app/lib/pfp-assets/admin-route'
import { listPfpMembers, listRecentCalls } from '@/app/lib/mafia-portrait/admin-list'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = pfpAdminRoute(async (req) => {
  const u = new URL(req.url)
  const days = Math.min(365, Math.max(0, Number.parseInt(u.searchParams.get('days') ?? '', 10) || 0))
  const callId = (u.searchParams.get('callId') ?? '').trim().slice(0, 40)
  const q = (u.searchParams.get('q') ?? '').trim().slice(0, 60)
  const [calls, members] = await Promise.all([listRecentCalls(), listPfpMembers({ callId: callId || undefined, days: days || undefined, q: q || undefined })])
  return { calls, members }
})
