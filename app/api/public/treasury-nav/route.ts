import { NextResponse } from 'next/server'
import { loadTreasuryConfig } from '@/app/lib/treasury/snapshot'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/public/treasury-nav
 * Whether the website header should show the treasury link: only when the page, the link switch and a wallet list are on.
 * Public, carries one boolean, fails closed.
 */
export async function GET() {
  let enabled = false
  try {
    const s = await loadTreasuryConfig()
    enabled = s.publicEnabled && s.navLinkEnabled && s.config.wallets.length > 0
  } catch {
    enabled = false
  }
  return NextResponse.json({ enabled }, { headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120' } })
}
