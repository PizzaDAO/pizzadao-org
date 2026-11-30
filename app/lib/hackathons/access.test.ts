// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

const m = vi.hoisted(() => ({
  session: { current: { discordId: 'u1', authMethod: 'discord' } as { discordId: string; authMethod: string } | null },
  admin: vi.fn(), dpr: vi.fn(), roster: vi.fn(), blocked: vi.fn(), memberId: vi.fn(),
}))
vi.mock('@/app/lib/auth-guards', () => ({
  isAdminDiscordId: m.admin,
  telegramSessionBlocked: m.blocked,
  requireSession: vi.fn(async () => (m.session.current ? { ok: true, session: m.session.current } : { ok: false, response: NextResponse.json({ error: 'x' }, { status: 401 }) })),
}))
vi.mock('@/app/lib/mission-review-access', () => ({ isDreadPizzaRoberts: m.dpr }))
vi.mock('@/app/lib/crew-leads', () => ({ getCrewRoster: m.roster }))
vi.mock('@/app/lib/member-utils', () => ({ findMemberIdByDiscordId: m.memberId }))
vi.mock('@/app/lib/settings', () => ({ getSetting: vi.fn(async () => 'biz_dev') }))

import { isActiveRosterStatus, isHackathonReviewer, requireHackathonReviewer } from './access'

const onRoster = (status: string) => m.roster.mockResolvedValue([{ id: 'm1', status }, { id: 'm2', status: '0. Lead' }])

beforeEach(() => {
  vi.clearAllMocks()
  m.session.current = { discordId: 'u1', authMethod: 'discord' }
  m.admin.mockResolvedValue(false)
  m.dpr.mockResolvedValue(false)
  m.roster.mockResolvedValue([])
  m.memberId.mockResolvedValue('m1')
  m.blocked.mockResolvedValue(false)
})

describe('active roster statuses', () => {
  it('leads, capos and Hot, Warm or Active count; Cold, bench, former and unknown do not', () => {
    for (const ok of ['0. Lead', '1. Capo', 'Crew Lead', '2. Hot', '3. Warm', 'Warm', 'Active', 'hot']) expect(isActiveRosterStatus(ok), ok).toBe(true)
    for (const no of ['5. Cold', 'Cold', 'Bench', '4. Inactive', 'Former lead', 'Ex-lead', '', null, undefined, 'Hot-ish']) expect(isActiveRosterStatus(no as string), String(no)).toBe(false)
  })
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
    onRoster('2. Hot')
    expect(await isHackathonReviewer('u1')).toBe(true)
    expect(m.roster).toHaveBeenCalledWith('biz_dev')
  })

  it('a Warm member of the crew may review', async () => {
    onRoster('3. Warm')
    expect(await isHackathonReviewer('u1')).toBe(true)
  })

  it('a Cold or bench member of the crew is not a reviewer, nor is someone not on the roster', async () => {
    onRoster('5. Cold')
    expect(await isHackathonReviewer('u1')).toBe(false)
    onRoster('Bench')
    expect(await isHackathonReviewer('u1')).toBe(false)
    m.memberId.mockResolvedValue(null)
    onRoster('0. Lead')
    expect(await isHackathonReviewer('u1')).toBe(false)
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
    onRoster('1. Capo')
    expect((await requireHackathonReviewer()).ok).toBe(true)
    m.blocked.mockResolvedValue(true)
    expect(((await requireHackathonReviewer()) as { ok: false; response: Response }).response.status).toBe(403)
  })
})
