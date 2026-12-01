import { loadTreasuryConfig, getTreasurySnapshot } from '@/app/lib/treasury/snapshot'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/public/treasury
 * The same snapshot the /treasury page shows (wallets, holdings, totals, asOf, price source, stale flags).
 * 404 while treasury.publicEnabled is off or no wallets are listed. Never carries keys, RPC URLs or Safe owners.
 */
export async function GET() {
  try {
    const cfg = await loadTreasuryConfig()
    if (!cfg.publicEnabled || cfg.config.wallets.length === 0) return new Response('Not found', { status: 404 })
    const snapshot = await getTreasurySnapshot({ config: cfg.config })
    if (!snapshot) return Response.json({ error: 'Balances unavailable right now' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    return Response.json(snapshot, { headers: { 'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=600' } })
  } catch (e) {
    console.error('[treasury] json failed', e instanceof Error ? e.message : e)
    return new Response('Unavailable', { status: 503 })
  }
}
