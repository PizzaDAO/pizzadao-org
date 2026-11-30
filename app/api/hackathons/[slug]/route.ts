import { NextResponse } from 'next/server'
import { prisma } from '@/app/lib/db'
import { toggleEnabled } from '@/app/lib/settings/toggles'
import { publicHackathonWhere, toPublicHackathon } from '@/app/lib/hackathons/view'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  try {
    const { slug } = await ctx.params
    if (!/^[a-z0-9-]{1,80}$/.test(slug) || !(await toggleEnabled('hackathons.enabled'))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const row = await prisma.hackathon.findFirst({ where: { ...publicHackathonWhere, slug } })
    if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json({ hackathon: toPublicHackathon(row) }, { headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300' } })
  } catch {
    return NextResponse.json({ error: 'Unavailable' }, { status: 503 })
  }
}
