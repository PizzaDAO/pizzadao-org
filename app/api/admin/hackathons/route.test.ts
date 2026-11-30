// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const m = vi.hoisted(() => ({
  guard: vi.fn(), overview: vi.fn(), add: vi.fn(), edit: vi.fn(), approve: vi.fn(), reject: vi.fn(), merge: vi.fn(),
  post: vi.fn(), refresh: vi.fn(), resolve: vi.fn(), confirm: vi.fn(), run: vi.fn(),
}))
vi.mock('@/app/lib/auth-guards', () => ({ requireSession: vi.fn(), telegramSessionBlocked: vi.fn(), requireAdmin: vi.fn() }))
vi.mock('@/app/lib/mission-review-access', () => ({ isDreadPizzaRoberts: vi.fn() }))
vi.mock('@/app/lib/hackathons/access', () => ({ requireHackathonReviewer: m.guard }))
vi.mock('@/app/lib/hackathons/admin-view', () => ({ getAdminOverview: m.overview }))
vi.mock('@/app/lib/hackathons/service', () => ({ addManual: m.add, editHackathon: m.edit, approveHackathon: m.approve, rejectHackathon: m.reject, mergeHackathon: m.merge }))
vi.mock('@/app/lib/hackathons/discord-post', () => ({ postHackathon: m.post, refreshPostedHackathon: m.refresh, resolveUncertainPost: m.resolve }))
vi.mock('@/app/lib/hackathons/submissions', () => ({ confirmSubmission: m.confirm }))
vi.mock('@/app/lib/hackathons/sources/run', () => ({ runHackathonSources: m.run, SOURCE_NAMES: ['discord', 'calls', 'telegram', 'ethglobal', 'devfolio'] }))
vi.mock('@/app/lib/hackathons/revalidate', () => ({ revalidateHackathons: vi.fn(async () => undefined) }))

import { GET, POST } from './route'

const req = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('http://localhost/api/admin/hackathons', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

beforeEach(() => {
  vi.clearAllMocks()
  m.guard.mockResolvedValue({ ok: true, session: { discordId: 'rev1' } })
  m.refresh.mockResolvedValue({ edited: false })
})

describe('admin hackathons route', () => {
  it('rejects non-reviewers on read and write before doing anything', async () => {
    m.guard.mockResolvedValue({ ok: false, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) })
    expect((await GET()).status).toBe(403)
    expect((await POST(req({ action: 'approve', id: 'h1' }))).status).toBe(403)
    expect(m.approve).not.toHaveBeenCalled()
  })

  it('refuses cross-origin and non-JSON writes', async () => {
    expect((await POST(req({ action: 'reject', id: 'h1' }, { origin: 'https://evil.test', host: 'app.test' }))).status).toBe(403)
    const form = new Request('http://localhost/api/admin/hackathons', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' })
    expect((await POST(form)).status).toBe(415)
    expect(m.reject).not.toHaveBeenCalled()
  })

  it('approve passes the roles and the actor, and posts only when asked', async () => {
    m.approve.mockResolvedValue({ ok: true, slug: 'a-b', droppedRoles: [] })
    m.post.mockResolvedValue({ ok: true, mode: 'dry-run', why: 'posting is switched off', rendered: { content: 'x' }, roles: [], notes: [] })
    let res = await POST(req({ action: 'approve', id: 'h1', pingRoleIds: ['7'], deadlineUnknown: true }))
    expect(m.approve).toHaveBeenCalledWith('h1', { pingRoleIds: ['7'], deadlineUnknown: true }, 'rev1')
    expect(m.post).not.toHaveBeenCalled()
    expect((await res.json()).slug).toBe('a-b')
    res = await POST(req({ action: 'approve', id: 'h1', postNow: true }))
    expect(m.post).toHaveBeenCalledWith('h1', 'rev1')
    expect((await res.json()).post.mode).toBe('dry-run')
  })

  it('a failed decision is reported with its status and nothing is posted', async () => {
    m.approve.mockResolvedValue({ ok: false, status: 400, error: 'Add the event link first' })
    const res = await POST(req({ action: 'approve', id: 'h1', postNow: true }))
    expect(res.status).toBe(400)
    expect(m.post).not.toHaveBeenCalled()
  })

  it('"run now" is always a dry run, even for a reviewer in production', async () => {
    m.run.mockResolvedValue([])
    const res = await POST(req({ action: 'runSources', only: ['devfolio', 'nope'] }))
    expect(m.run).toHaveBeenCalledWith(expect.objectContaining({ only: ['devfolio'], force: true, dryRun: true }))
    expect((await res.json()).dryRun).toBe(true)
  })

  it('edit refreshes a posted message and an unknown action is a 400', async () => {
    m.edit.mockResolvedValue({ ok: true })
    await POST(req({ action: 'edit', id: 'h1', patch: { title: 'x' } }))
    expect(m.refresh).toHaveBeenCalledWith('h1')
    expect((await POST(req({ action: 'drop-table' }))).status).toBe(400)
  })

  it('confirmSubmission is passed through with the actor', async () => {
    m.confirm.mockResolvedValue({ ok: true, teamId: 't1' })
    await POST(req({ action: 'confirmSubmission', hackathonId: 'h1', teamName: 'T', memberDiscordIds: ['111111111111111111'], projectName: 'P', submissionUrl: 'https://x.test/p' }))
    expect(m.confirm.mock.calls[0][1]).toBe('rev1')
    expect(m.confirm.mock.calls[0][0]).toMatchObject({ hackathonId: 'h1', memberDiscordIds: ['111111111111111111'] })
  })
})
