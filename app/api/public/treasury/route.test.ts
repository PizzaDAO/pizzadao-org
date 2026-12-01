// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  cfg: { publicEnabled: false, navLinkEnabled: false, introText: '', config: { wallets: [{ label: 'A' }] as unknown[], extraTokens: [], minUsd: 1, cacheMinutes: 30 } },
  loadTreasuryConfig: vi.fn(),
  getTreasurySnapshot: vi.fn(),
}))
vi.mock('@/app/lib/treasury/snapshot', () => ({ loadTreasuryConfig: mocks.loadTreasuryConfig, getTreasurySnapshot: mocks.getTreasurySnapshot }))

import { GET } from './route'
import { GET as navGET } from '../treasury-nav/route'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.cfg.publicEnabled = false
  mocks.cfg.navLinkEnabled = false
  mocks.cfg.config.wallets = [{ label: 'A' }]
  mocks.loadTreasuryConfig.mockImplementation(async () => mocks.cfg)
})

describe('GET /api/public/treasury', () => {
  it('is a 404 while the switch is off, and reads no balances', async () => {
    const res = await GET()
    expect(res.status).toBe(404)
    expect(mocks.getTreasurySnapshot).not.toHaveBeenCalled()
  })

  it('is a 404 with no wallets, and a 503 when settings cannot be read', async () => {
    mocks.cfg.publicEnabled = true
    mocks.cfg.config.wallets = []
    expect((await GET()).status).toBe(404)
    mocks.loadTreasuryConfig.mockRejectedValue(new Error('db'))
    expect((await GET()).status).toBe(503)
  })

  it('serves the snapshot with cache headers when on', async () => {
    mocks.cfg.publicEnabled = true
    mocks.getTreasurySnapshot.mockResolvedValue({ totalUsd: 5, wallets: [], assets: [] })
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('s-maxage=600')
    expect(await res.json()).toEqual({ totalUsd: 5, wallets: [], assets: [] })
  })

  it('answers 503 (not zero) when no balance could be read', async () => {
    mocks.cfg.publicEnabled = true
    mocks.getTreasurySnapshot.mockResolvedValue(null)
    const res = await GET()
    expect(res.status).toBe(503)
  })
})

describe('GET /api/public/treasury-nav', () => {
  it('is on only when the page and the link switch are both on, and fails closed', async () => {
    expect(await (await navGET()).json()).toEqual({ enabled: false })
    mocks.cfg.navLinkEnabled = true
    expect(await (await navGET()).json()).toEqual({ enabled: false })
    mocks.cfg.publicEnabled = true
    expect(await (await navGET()).json()).toEqual({ enabled: true })
    mocks.loadTreasuryConfig.mockRejectedValue(new Error('db'))
    expect(await (await navGET()).json()).toEqual({ enabled: false })
  })
})
