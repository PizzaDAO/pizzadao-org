import { NextResponse } from 'next/server'
import { prisma } from '@/app/lib/db'
import { toggleEnabled } from '@/app/lib/settings/toggles'
import { isUpcoming, publicHackathonWhere, sortUpcoming, toPublicHackathon } from '@/app/lib/hackathons/view'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Public: approved hackathons only. Answers 404 while hackathons.enabled is off. */
export async function GET() {
  try {
    if (!(await toggleEnabled('hackathons.enabled'))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const rows = await prisma.hackathon.findMany({ where: publicHackathonWhere, orderBy: { createdAt: 'desc' }, take: 200 })
    const now = new Date()
    const all = rows.map(toPublicHackathon)
    return NextResponse.json({ upcoming: sortUpcoming(all.filter((h) => isUpcoming(h, now))), past: all.filter((h) => !isUpcoming(h, now)).slice(0, 30) }, { headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300' } })
  } catch {
    return NextResponse.json({ error: 'Unavailable' }, { status: 503 })
  }
}
