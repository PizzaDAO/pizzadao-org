// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

const m = vi.hoisted(() => ({
  session: { current: { discordId: 'u1', authMethod: 'discord' } as { discordId: string; authMethod: string } | null },
  admin: vi.fn(), dpr: vi.fn(), roster: vi.fn(), blocked: vi.fn(),
}))
vi.mock('@/app/lib/auth-guards', () => ({
  isAdminDiscordId: m.admin,
  telegramSessionBlocked: m.blocked,
  requireSession: vi.fn(async () => (m.session.current ? { ok: true, session: m.session.current } : { ok: false, response: NextResponse.json({ error: 'x' }, { status: 401 }) })),
}))
vi.mock('@/app/lib/mission-review-access', () => ({ isDreadPizzaRoberts: m.dpr }))
vi.mock('@/app/lib/crew-leads', () => ({ isOnCrewRoster: m.roster }))
vi.mock('@/app/lib/settings', () => ({ getSetting: vi.fn(async () => 'biz_dev') }))

import { isHackathonReviewer, requireHackathonReviewer } from './access'

beforeEach(() => {
  vi.clearAllMocks()
  m.session.current = { discordId: 'u1', authMethod: 'discord' }
  m.admin.mockResolvedValue(false)
  m.dpr.mockResolvedValue(false)
  m.roster.mockResolvedValue(false)
  m.blocked.mockResolvedValue(false)
})

describe('hackathon reviewers', () => {
  it('admins, Dread Pizza Roberts and members of the approver crew may review; everyone else may not', async () => {
    expect(await isHackathonReviewer('u1')).toBe(false)
    m.admin.mockResolvedValue(true)
    expect(await isHackathonReviewer('u1')).toBe(true)
    m.admin.mockResolvedValue(false)
    m.dpr.mockResolvedValue(true)
    expect(await isHackathonReviewer('u1')).toBe(true)
    m.dpr.mockResolvedValue(false)
    m.roster.mockResolvedValue(true)
    expect(await isHackathonReviewer('u1')).toBe(true)
    expect(m.roster).toHaveBeenCalledWith('u1', 'biz_dev')
  })

  it('fails closed on any lookup error and for an empty id', async () => {
    m.roster.mockRejectedValue(new Error('sheet down'))
    expect(await isHackathonReviewer('u1')).toBe(false)
    expect(await isHackathonReviewer('')).toBe(false)
  })

  it('401 without a session, 403 for a non-reviewer or a Telegram-started session', async () => {
    m.session.current = null
    expect((await requireHackathonReviewer()) as { ok: boolean }).toMatchObject({ ok: false })
    const noSession = (await requireHackathonReviewer()) as { ok: false; response: Response }
    expect(noSession.response.status).toBe(401)
    m.session.current = { discordId: 'u1', authMethod: 'discord' }
    expect(((await requireHackathonReviewer()) as { ok: false; response: Response }).response.status).toBe(403)
    m.roster.mockResolvedValue(true)
    expect((await requireHackathonReviewer()).ok).toBe(true)
    m.blocked.mockResolvedValue(true)
    expect(((await requireHackathonReviewer()) as { ok: false; response: Response }).response.status).toBe(403)
  })
})
