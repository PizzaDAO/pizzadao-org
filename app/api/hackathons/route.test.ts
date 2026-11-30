// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db')
const toggle = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@/app/lib/settings/toggles', () => ({ toggleEnabled: toggle }))

import { prisma } from '@/app/lib/db'
import { GET as list } from './route'
import { GET as detail } from './[slug]/route'

const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>
const future = new Date(Date.now() + 10 * 86_400_000)
const past = new Date(Date.now() - 10 * 86_400_000)
const row = (over: Record<string, unknown> = {}) => ({
  id: 'internal-id', slug: 'a-b', status: 'APPROVED', kind: 'HACKATHON', title: 'A B', organizer: 'Org', url: 'https://x.test/a', urlKey: 'x.test/a', summary: null, online: true, location: null,
  startsAt: null, endsAt: null, registrationEndsAt: null, submissionEndsAt: future, prizeText: null, tags: [], decidedBy: 'rev1', pingRoleIds: ['7'], postMessageId: '1', rejectReason: null, ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  toggle.mockResolvedValue(true)
})

describe('public hackathon API', () => {
  it('answers 404 while hackathons.enabled is off, without touching the database', async () => {
    toggle.mockResolvedValue(false)
    expect((await list()).status).toBe(404)
    expect((await detail(new Request('http://x'), { params: Promise.resolve({ slug: 'a-b' }) })).status).toBe(404)
    expect(p.hackathon.findMany).not.toHaveBeenCalled()
    expect(p.hackathon.findFirst).not.toHaveBeenCalled()
  })

  it('reads only approved hackathons and splits upcoming from past', async () => {
    p.hackathon.findMany.mockResolvedValue([row(), row({ slug: 'old', submissionEndsAt: past })])
    const res = await list()
    expect(p.hackathon.findMany.mock.calls[0][0].where).toMatchObject({ status: 'APPROVED', kind: 'HACKATHON' })
    const body = await res.json()
    expect(body.upcoming.map((h: { slug: string }) => h.slug)).toEqual(['a-b'])
    expect(body.past.map((h: { slug: string }) => h.slug)).toEqual(['old'])
  })

  it('never exposes ids, decisions, role ids, Discord post ids or the dedupe key', async () => {
    p.hackathon.findMany.mockResolvedValue([row()])
    p.hackathon.findFirst.mockResolvedValue(row())
    const text = JSON.stringify(await (await list()).json()) + JSON.stringify(await (await detail(new Request('http://x'), { params: Promise.resolve({ slug: 'a-b' }) })).json())
    for (const secret of ['internal-id', 'rev1', '"7"', 'postMessageId', 'urlKey', 'pingRoleIds', 'decidedBy', 'sightings']) expect(text).not.toContain(secret)
  })

  it('the detail page only finds approved hackathons by a well-formed slug', async () => {
    p.hackathon.findFirst.mockResolvedValue(null)
    expect((await detail(new Request('http://x'), { params: Promise.resolve({ slug: 'nope' }) })).status).toBe(404)
    expect(p.hackathon.findFirst.mock.calls[0][0].where).toMatchObject({ status: 'APPROVED', slug: 'nope' })
    expect((await detail(new Request('http://x'), { params: Promise.resolve({ slug: '../etc' }) })).status).toBe(404)
  })
})
