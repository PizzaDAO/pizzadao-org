// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/app/lib/db')
vi.mock('@/app/lib/settings', () => ({ getSetting: vi.fn(async () => ['777777777777777777']) }))
const unfurl = vi.hoisted(() => vi.fn(async () => ({ title: 'Page Title', description: 'Page description' })))
vi.mock('@/app/lib/mission-verify/unfurl', () => ({ unfurlProof: unfurl, isSafePublicUrl: async () => true }))

import { prisma } from '@/app/lib/db'
import { clearRobotsCache, netDeps } from './http'
import { addManual, approveHackathon, buildEditData, editHackathon, mergeHackathon, rejectHackathon } from './service'

const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>
const row = (over: Record<string, unknown> = {}) => ({
  id: 'h1', status: 'CANDIDATE', kind: 'HACKATHON', title: 'Example Agent Arena', url: 'https://dorahacks.io/hackathon/example-agent-arena', urlKey: 'dorahacks.io/hackathon/example-agent-arena',
  slug: null, mergedIntoId: null, submissionEndsAt: new Date('2027-02-07'), endsAt: null, organizer: null, summary: null, location: null, prizeText: null, online: null,
  startsAt: null, registrationEndsAt: null, ...over,
})

netDeps.lookup = async () => ['93.184.216.34']
beforeEach(() => {
  vi.clearAllMocks()
  clearRobotsCache()
  p.hackathon.findUnique.mockResolvedValue(row())
  p.hackathon.updateMany.mockResolvedValue({ count: 1 })
  p.hackathon.update.mockResolvedValue({})
  p.hackathon.create.mockResolvedValue({ id: 'new1' })
  p.hackathonEvent.create.mockResolvedValue({})
})

describe('buildEditData', () => {
  it('validates and trims fields', () => {
    expect(buildEditData({ title: '  Hello   world ', tags: ['AI!', 'ai'], startsAt: '2027-01-02' }).data).toMatchObject({ title: 'Hello world', tags: ['ai'] })
    expect(buildEditData({ title: ' ' }).error).toBeTruthy()
    expect(buildEditData({ kind: 'PARTY' }).error).toBeTruthy()
    expect(buildEditData({ startsAt: 'someday' }).error).toBeTruthy()
    expect(buildEditData({ startsAt: null }).data.startsAt).toBeNull()
  })
})

describe('editHackathon', () => {
  it('rewrites the link key and refuses a link another hackathon already has', async () => {
    p.hackathon.findUnique.mockResolvedValueOnce(row()).mockResolvedValueOnce(null)
    expect((await editHackathon('h1', { url: 'https://ethglobal.com/events/example-global/overview' }, 'u1')).ok).toBe(true)
    expect(p.hackathon.update.mock.calls[0][0].data).toMatchObject({ url: 'https://ethglobal.com/events/example-global', urlKey: 'ethglobal.com/events/example-global' })
    p.hackathon.findUnique.mockResolvedValueOnce(row()).mockResolvedValueOnce({ id: 'other' })
    expect(await editHackathon('h1', { url: 'https://example.com/other' }, 'u1')).toMatchObject({ ok: false, status: 409, existingId: 'other' })
    expect(await editHackathon('h1', { url: 'http://example.com/x' }, 'u1')).toMatchObject({ ok: false, status: 400 })
  })
})

describe('approveHackathon', () => {
  it('approves, sets a unique slug, keeps only allowlisted roles and audits it', async () => {
    p.hackathon.findUnique.mockResolvedValueOnce(row()).mockResolvedValueOnce({ id: 'taken' }).mockResolvedValueOnce(null)
    const r = await approveHackathon('h1', { pingRoleIds: ['777777777777777777', '123456789012345678'] }, 'u1')
    expect(r).toEqual({ ok: true, slug: 'example-agent-arena-2', droppedRoles: ['123456789012345678'] })
    expect(p.hackathon.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 'h1', status: { in: ['CANDIDATE', 'REJECTED'] } }, data: { status: 'APPROVED', slug: 'example-agent-arena-2', pingRoleIds: ['777777777777777777'], decidedBy: 'u1' } })
    expect(p.hackathonEvent.create.mock.calls[0][0].data).toMatchObject({ kind: 'approved', actor: 'u1' })
  })

  it('refuses a candidate that only has a spoken mention (no link)', async () => {
    p.hackathon.findUnique.mockResolvedValue(row({ url: '', urlKey: 'needs-link:CALL:call:r1:0' }))
    expect(await approveHackathon('h1', {}, 'u1')).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/Add the event link/) })
    expect(p.hackathon.updateMany).not.toHaveBeenCalled()
  })

  it('needs a deadline or an explicit "unknown"', async () => {
    p.hackathon.findUnique.mockResolvedValue(row({ submissionEndsAt: null }))
    expect(await approveHackathon('h1', {}, 'u1')).toMatchObject({ ok: false, status: 400 })
    p.hackathon.findUnique.mockResolvedValueOnce(row({ submissionEndsAt: null })).mockResolvedValueOnce(null)
    expect((await approveHackathon('h1', { deadlineUnknown: true }, 'u1')).ok).toBe(true)
  })

  it('only hackathons can be approved (grants and bounties are kept for the queue only)', async () => {
    p.hackathon.findUnique.mockResolvedValue(row({ kind: 'GRANT' }))
    expect(await approveHackathon('h1', {}, 'u1')).toMatchObject({ ok: false, status: 400 })
  })

  it('refuses an approved or merged row and loses a race cleanly', async () => {
    p.hackathon.findUnique.mockResolvedValue(row({ status: 'APPROVED' }))
    expect(await approveHackathon('h1', {}, 'u1')).toMatchObject({ ok: false, status: 409 })
    p.hackathon.findUnique.mockResolvedValue(row({ mergedIntoId: 'x' }))
    expect(await approveHackathon('h1', {}, 'u1')).toMatchObject({ ok: false, status: 409 })
    p.hackathon.findUnique.mockResolvedValueOnce(row()).mockResolvedValueOnce(null)
    p.hackathon.updateMany.mockResolvedValue({ count: 0 })
    expect(await approveHackathon('h1', {}, 'u1')).toMatchObject({ ok: false, status: 409 })
  })
})

describe('rejectHackathon / mergeHackathon', () => {
  it('rejects with a trimmed reason, once', async () => {
    expect((await rejectHackathon('h1', '  not   a hackathon ', 'u1')).ok).toBe(true)
    expect(p.hackathon.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'REJECTED', rejectReason: 'not a hackathon' })
    p.hackathon.updateMany.mockResolvedValue({ count: 0 })
    expect(await rejectHackathon('h1', '', 'u1')).toMatchObject({ ok: false, status: 409 })
  })

  it('merges a candidate into a survivor: sightings move, empty fields fill, the duplicate closes', async () => {
    p.hackathon.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => (where.id === 'dupe' ? row({ id: 'dupe', organizer: 'Example Labs', urlKey: 'a.test/dupe' }) : row({ id: 'keep', urlKey: 'a.test/keep' })))
    expect((await mergeHackathon('dupe', 'keep', 'u1')).ok).toBe(true)
    expect(p.hackathon.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 'dupe', status: 'CANDIDATE' }, data: { status: 'REJECTED', mergedIntoId: 'keep' } })
    expect(p.hackathonSighting.updateMany.mock.calls[0][0]).toEqual({ where: { hackathonId: 'dupe' }, data: { hackathonId: 'keep' } })
    expect(p.hackathon.update.mock.calls[0][0]).toEqual({ where: { id: 'keep' }, data: { organizer: 'Example Labs' } })
  })

  it('refuses to merge a decided hackathon, into itself, or into a merged row', async () => {
    expect(await mergeHackathon('a', 'a', 'u1')).toMatchObject({ ok: false, status: 400 })
    p.hackathon.findUnique.mockResolvedValue(row({ status: 'APPROVED' }))
    expect(await mergeHackathon('a', 'b', 'u1')).toMatchObject({ ok: false, status: 409 })
    p.hackathon.findUnique.mockResolvedValue(row({ mergedIntoId: 'z' }))
    expect(await mergeHackathon('a', 'b', 'u1')).toMatchObject({ ok: false, status: 409 })
  })
})

describe('addManual', () => {
  it('adds a candidate by link, pre-filling the title only when robots.txt allows a visit', async () => {
    p.hackathon.findUnique.mockResolvedValue(null)
    const fetchImpl = vi.fn(async () => new Response('', { status: 404 })) as unknown as typeof fetch
    const r = await addManual({ url: 'https://example-hack.devpost.com/?utm=x' }, 'u1', { fetchImpl })
    expect(r).toEqual({ ok: true, id: 'new1' })
    expect(p.hackathon.create.mock.calls[0][0].data).toMatchObject({ title: 'Page Title', summary: 'Page description', url: 'https://example-hack.devpost.com', urlKey: 'example-hack.devpost.com' })
    expect(p.hackathon.create.mock.calls[0][0].data.sightings.create[0]).toMatchObject({ source: 'MANUAL', byDiscordId: 'u1' })
  })

  it('does not visit a site whose robots.txt says no', async () => {
    p.hackathon.findUnique.mockResolvedValue(null)
    const fetchImpl = vi.fn(async () => new Response('User-agent: *\nDisallow: /', { status: 200 })) as unknown as typeof fetch
    await addManual({ url: 'https://example.com/hack' }, 'u1', { fetchImpl })
    expect(unfurl).not.toHaveBeenCalled()
    expect(p.hackathon.create.mock.calls[0][0].data.title).toBe('example.com')
  })

  it('refuses bad links, listing pages and a link already in the list', async () => {
    expect(await addManual({ url: 'ftp://x' }, 'u1')).toMatchObject({ ok: false, status: 400 })
    expect(await addManual({ url: 'https://ethglobal.com/events' }, 'u1')).toMatchObject({ ok: false, status: 400 })
    p.hackathon.findUnique.mockResolvedValue({ id: 'old' })
    expect(await addManual({ url: 'https://example.com/hack', title: 'x' }, 'u1')).toMatchObject({ ok: false, status: 409, existingId: 'old' })
  })
})
