// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db', () => ({ prisma: {} }))
const authorized = vi.fn()
vi.mock('@/app/lib/cron-auth', () => ({ isCronAuthorized: (...a: unknown[]) => authorized(...a) }))
const agendaEnabled = vi.fn()
const runAgenda = vi.fn()
vi.mock('@/app/lib/call-agenda/run', () => ({ callAgendaEnabled: () => agendaEnabled(), runCallAgenda: () => runAgenda() }))
const nudge = vi.fn()
vi.mock('@/app/lib/call-updates/review-nudge', () => ({ runReviewNudge: () => nudge() }))
const prep = vi.fn()
vi.mock('@/app/lib/call-updates/prepare', () => ({ prepareUpcomingUpdates: () => prep() }))

import { GET } from './route'
import type { NextRequest } from 'next/server'

const req = () => ({ headers: new Headers({ authorization: 'Bearer x' }) }) as unknown as NextRequest

beforeEach(() => {
  vi.clearAllMocks()
  authorized.mockReturnValue(true)
  agendaEnabled.mockResolvedValue(true)
  runAgenda.mockResolvedValue({ status: 'ran', outcomes: [] })
  nudge.mockResolvedValue({ status: 'disabled', outcomes: [] })
  prep.mockResolvedValue({ status: 'disabled', outcomes: [] })
})

describe('GET /api/cron/call-agenda', () => {
  it('rejects unauthorized calls and runs nothing', async () => {
    authorized.mockReturnValue(false)
    expect((await GET(req())).status).toBe(401)
    expect(runAgenda).not.toHaveBeenCalled()
    expect(nudge).not.toHaveBeenCalled()
  })

  it('runs the nudge and the prep even while agendas are switched off', async () => {
    agendaEnabled.mockResolvedValue(false)
    const res = await GET(req())
    expect(res.status).toBe(200)
    expect(runAgenda).not.toHaveBeenCalled()
    expect(nudge).toHaveBeenCalledTimes(1)
    expect(prep).toHaveBeenCalledTimes(1)
    expect(await res.json()).toMatchObject({ agenda: { skipped: 'disabled' } })
  })

  it('one failing step never blocks the others', async () => {
    runAgenda.mockRejectedValue(new Error('agenda down'))
    nudge.mockRejectedValue(new Error('nudge down'))
    const res = await GET(req())
    expect(prep).toHaveBeenCalledTimes(1)
    expect(res.status).toBe(500)
    expect(await res.json()).toMatchObject({ agenda: { error: true }, nudge: { error: true } })
    vi.clearAllMocks()
    runAgenda.mockResolvedValue({ status: 'ran', outcomes: [] })
    agendaEnabled.mockResolvedValue(true)
    nudge.mockRejectedValue(new Error('nudge down'))
    prep.mockRejectedValue(new Error('prep down'))
    const ok = await GET(req())
    expect(ok.status).toBe(500) // any step that threw makes the run a failure
    expect(await ok.json()).toMatchObject({ nudge: { error: true }, prep: { error: true } })
  })
})
