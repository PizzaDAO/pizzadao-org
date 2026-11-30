// app/lib/mafia-portrait/admin-list.ts
// Rows for /admin/pfp-members: members who have no PFP of their own (no saved composed PFP, no static file),
// optionally limited to one call's attendees or to people on a call in the last N days; or a name search,
// which also finds members who do have a PFP (to redraw one, e.g. an old 3D portrait).
import { prisma } from '@/app/lib/db'
import { hasStaticPfp, resolvePfpUrlsAsync } from '@/app/lib/pfp'
import { DEFAULT_PFP_URL } from '@/app/lib/pfp-default'
import { loadCallAttendees } from '@/app/lib/calls/attendees'

export interface PfpMemberRow {
  memberId: string
  name: string
  discordId: string | null
  hasOwnPfp: boolean
  currentUrl: string
  portraits: Array<{ id: string; url: string; variant: number; createdAt: string }>
}

const MAX_ROWS = 60

export async function listRecentCalls() {
  const rows = await prisma.callRecording.findMany({ orderBy: { startedAt: 'desc' }, take: 25, select: { id: true, title: true, eventName: true, crewLabel: true, startedAt: true } })
  return rows.map((r) => ({ id: r.id, label: `${r.startedAt.toISOString().slice(0, 10)} · ${r.title || r.eventName || r.crewLabel || 'Call'}` }))
}

async function memberIdsFor(f: { callId?: string; days?: number }): Promise<string[] | null> {
  if (f.callId) {
    const rec = await prisma.callRecording.findUnique({ where: { id: f.callId }, select: { id: true, crewId: true, startedAt: true, source: true } })
    if (!rec) return []
    const attendees = await loadCallAttendees({ ...rec, speakers: [] }, { speakerN: (n) => `Speaker ${n}`, fallback: 'a member' })
    return attendees.map((a) => a.memberId).filter((x): x is string => !!x)
  }
  if (f.days) {
    const since = new Date(Date.now() - f.days * 86_400_000)
    const presence = await prisma.callPresence.findMany({ where: { recording: { startedAt: { gte: since } } }, select: { discordId: true }, distinct: ['discordId'] })
    const members = await prisma.member.findMany({ where: { mergedInto: null, discordId: { in: presence.map((p) => p.discordId) } }, select: { id: true } })
    return members.map((m) => m.id)
  }
  return null
}

export async function listPfpMembers(f: { callId?: string; days?: number; q?: string }): Promise<PfpMemberRow[]> {
  const q = f.q?.trim()
  let members: Array<{ id: string; name: string; discordId: string | null }>
  if (q) {
    members = await prisma.member.findMany({
      where: { mergedInto: null, OR: [{ name: { contains: q, mode: 'insensitive' } }, { id: q }] },
      select: { id: true, name: true, discordId: true },
      take: 30,
    })
  } else {
    const ids = await memberIdsFor(f)
    if (ids === null) return []
    members = await prisma.member.findMany({ where: { mergedInto: null, id: { in: ids } }, select: { id: true, name: true, discordId: true }, take: 500 })
  }
  const ids = members.map((m) => m.id)
  const [pfps, urls] = await Promise.all([
    prisma.memberPfp.findMany({ where: { memberId: { in: ids } }, select: { memberId: true, composedUrl: true } }),
    resolvePfpUrlsAsync(ids),
  ])
  const composed = new Set(pfps.filter((p) => p.composedUrl).map((p) => p.memberId))
  let rows = members.map((m) => ({ ...m, hasOwnPfp: composed.has(m.id) || hasStaticPfp(m.id) }))
  if (!q) rows = rows.filter((r) => !r.hasOwnPfp)
  rows = rows.slice(0, MAX_ROWS)

  const discordIds = rows.map((r) => r.discordId).filter((x): x is string => !!x)
  const drawn = await prisma.mafiaPortrait.findMany({
    where: { OR: [{ discordId: { in: discordIds } }, ...rows.map((r) => ({ cacheKey: { endsWith: `:m${r.id}` } }))] },
    orderBy: { createdAt: 'desc' },
    select: { id: true, url: true, variant: true, createdAt: true, discordId: true, cacheKey: true },
    take: 400,
  })
  return rows.map((r) => ({
    memberId: r.id,
    name: r.name,
    discordId: r.discordId,
    hasOwnPfp: r.hasOwnPfp,
    currentUrl: urls[r.id] ?? DEFAULT_PFP_URL,
    portraits: drawn
      .filter((d) => d.cacheKey.endsWith(`:m${r.id}`) || (!!r.discordId && d.discordId === r.discordId))
      .slice(0, 6)
      .map((d) => ({ id: d.id, url: d.url, variant: d.variant, createdAt: d.createdAt.toISOString() })),
  }))
}
