// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db')
const state = vi.hoisted(() => ({ set: new Set<string>(['hackathons.teamThreadsEnabled']), values: { 'hackathons.teamThreadsEnabled': true } as Record<string, unknown>, channel: '555555555555555555' }))
vi.mock('@/app/lib/settings', () => ({
  loadSettings: vi.fn(async () => ({ readFailed: false, invalidKeys: [], isSet: (k: string) => state.set.has(k), get: (k: string) => state.values[k] })),
}))
vi.mock('@/app/lib/settings/channels', () => ({ savedChannelId: vi.fn(async () => state.channel) }))
const createPrivateThread = vi.hoisted(() => vi.fn())
vi.mock('@/app/lib/buddy/thread', () => ({ createPrivateThread }))
const threads = vi.hoisted(() => ({ addThreadMember: vi.fn(async () => ({ ok: true })), removeThreadMember: vi.fn(async () => ({ ok: true })) }))
vi.mock('@/app/lib/discord-threads', () => threads)
const refresh = vi.hoisted(() => vi.fn(async () => ({ edited: false })))
vi.mock('./discord-post', async (orig) => ({ ...(await orig<typeof import('./discord-post')>()), refreshPostedHackathon: refresh }))

import { prisma } from '@/app/lib/db'
import { postJoinRequest, renderTeamIntro, runTeamEffect, syncTeamThread, threadName } from './team-threads'

const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>
const A = '111111111111111111'
const B = '222222222222222222'
const T = 'team00000000000001'
const prod = { VERCEL_ENV: 'production', DISCORD_BOT_TOKEN: 'tok' }
const team = (over: Record<string, unknown> = {}) => ({
  id: T,
  name: 'Slice Squad',
  status: 'FORMING',
  captainDiscordId: A,
  threadId: null,
  threadClaimedAt: null,
  threadError: null,
  hackathonId: 'h1',
  hackathon: { title: 'Pizza Hack', url: 'https://pizza.devpost.com', slug: 'pizza-hack', submissionEndsAt: new Date('2027-02-01T00:00:00Z') },
  members: [{ discordId: A }, { discordId: B }],
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  state.set = new Set(['hackathons.teamThreadsEnabled'])
  state.channel = '555555555555555555'
  p.hackathonTeam.findUnique.mockResolvedValue(team())
  p.hackathonTeam.updateMany.mockImplementation(async (arg: { data: Record<string, unknown> }) => ({ count: 'threadClaimedAt' in arg.data && arg.data.threadClaimedAt === null ? 0 : 1 }))
  p.hackathonTeam.update.mockResolvedValue({})
  p.hackathonEvent.create.mockResolvedValue({})
  createPrivateThread.mockResolvedValue({ ok: true, threadId: '777777777777777777' })
  // The roster read after the thread is stored: unchanged by default.
  p.hackathonTeamMember.findMany.mockResolvedValue([{ discordId: A }, { discordId: B }])
  p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'ACTIVE' })
})

describe('gates: nothing reaches Discord unless everything is on', () => {
  it.each([
    ['a preview deploy', { VERCEL_ENV: 'preview', DISCORD_BOT_TOKEN: 'tok' }, () => {}],
    ['the switch off', prod, () => state.set.clear()],
    ['the kill switch', { ...prod, HACKATHON_TEAM_THREADS_ENABLED: 'off' }, () => {}],
    ['no channel', prod, () => (state.channel = '')],
    ['no bot token', { VERCEL_ENV: 'production' }, () => {}],
  ])('%s', async (_name, env, arrange) => {
    arrange()
    const r = await syncTeamThread(T, { add: [A] }, { env })
    expect(r.state).toBe('off')
    expect(createPrivateThread).not.toHaveBeenCalled()
    expect(threads.addThreadMember).not.toHaveBeenCalled()
    expect(p.hackathonTeam.updateMany).not.toHaveBeenCalled()
  })
})

describe('creating the team thread', () => {
  it('claims, opens a private thread with every active member, and stores it', async () => {
    const r = await syncTeamThread(T, { add: [A] }, { env: prod })
    expect(r).toEqual({ state: 'ok', threadId: '777777777777777777', created: true })
    expect(threads.addThreadMember).not.toHaveBeenCalled()
    const [input, opts] = createPrivateThread.mock.calls[0]
    expect(input).toMatchObject({ channelId: '555555555555555555', name: '🍕 Slice Squad · Pizza Hack', userIds: [A, B] })
    expect(input.content).toContain('Checklist')
    expect(opts.botToken).toBe('tok')
    expect(p.hackathonTeam.update.mock.calls[0][0].data).toMatchObject({ threadId: '777777777777777777', threadChannelId: '555555555555555555', threadClaimedAt: null })
    expect(p.hackathonEvent.create.mock.calls[0][0].data.kind).toBe('thread_created')
  })

  it('after creating, adds people who joined meanwhile and removes people who left', async () => {
    const C = '333333333333333333'
    p.hackathonTeamMember.findMany.mockResolvedValue([{ discordId: A }, { discordId: C }])
    const r = await syncTeamThread(T, { add: [A] }, { env: prod })
    expect(r).toMatchObject({ state: 'ok', created: true })
    expect(threads.addThreadMember.mock.calls).toEqual([['777777777777777777', C, expect.objectContaining({ botToken: 'tok' })]])
    expect(threads.removeThreadMember.mock.calls).toEqual([['777777777777777777', B, expect.objectContaining({ botToken: 'tok' })]])
  })

  it('reconcile re-checks each person right before adding them (someone who left since is skipped)', async () => {
    const C = '333333333333333333'
    p.hackathonTeamMember.findMany.mockResolvedValue([{ discordId: A }, { discordId: B }, { discordId: C }])
    p.hackathonTeamMember.findUnique.mockResolvedValue({ status: 'LEFT' })
    await syncTeamThread(T, { add: [A] }, { env: prod })
    expect(threads.addThreadMember).not.toHaveBeenCalled()
  })

  it('a thread made but not finished (ok:false with a thread id) is still reconciled with the roster', async () => {
    createPrivateThread.mockResolvedValue({ ok: false, reason: 'add_member_http_403', threadId: '888888888888888888' })
    const C = '333333333333333333'
    p.hackathonTeamMember.findMany.mockResolvedValue([{ discordId: A }, { discordId: C }])
    expect((await syncTeamThread(T, { add: [A] }, { env: prod })).state).toBe('failed')
    expect((threads.addThreadMember.mock.calls as unknown as string[][]).map((c) => [c[0], c[1]])).toEqual([
      ['888888888888888888', A],
      ['888888888888888888', C],
    ])
  })

  it('a partial create also removes people from the first list who left meanwhile', async () => {
    createPrivateThread.mockResolvedValue({ ok: false, reason: 'post_http_500', threadId: '888888888888888888' })
    // A and B were in the create call; B has left since.
    p.hackathonTeamMember.findMany.mockResolvedValue([{ discordId: A }])
    await syncTeamThread(T, { add: [A] }, { env: prod })
    expect((threads.removeThreadMember.mock.calls as unknown as string[][]).map((c) => [c[0], c[1]])).toEqual([['888888888888888888', B]])
  })

  it('an uncertain earlier attempt is never retried blindly', async () => {
    p.hackathonTeam.findUnique.mockResolvedValue(team({ threadError: 'uncertain: timeout' }))
    expect((await syncTeamThread(T, { add: [B] }, { env: prod })).state).toBe('uncertain')
    expect(createPrivateThread).not.toHaveBeenCalled()
  })

  it('a claim held by another request is left alone; a stale claim becomes uncertain', async () => {
    p.hackathonTeam.updateMany.mockResolvedValue({ count: 0 })
    expect((await syncTeamThread(T, { add: [B] }, { env: prod })).state).toBe('busy')
    p.hackathonTeam.updateMany.mockResolvedValueOnce({ count: 1 })
    expect((await syncTeamThread(T, { add: [B] }, { env: prod })).state).toBe('uncertain')
    expect(createPrivateThread).not.toHaveBeenCalled()
  })

  it('a 5xx / timeout while creating marks it uncertain; a thread that exists is kept', async () => {
    createPrivateThread.mockResolvedValue({ ok: false, reason: 'timeout', uncertain: true })
    expect((await syncTeamThread(T, { add: [A] }, { env: prod })).state).toBe('uncertain')
    expect(p.hackathonTeam.update.mock.calls[0][0].data).toMatchObject({ threadClaimedAt: null, threadError: 'uncertain: timeout' })
    p.hackathonTeam.update.mockClear()
    createPrivateThread.mockResolvedValue({ ok: false, reason: 'add_member_http_403', threadId: '888888888888888888' })
    await syncTeamThread(T, { add: [A] }, { env: prod })
    expect(p.hackathonTeam.update.mock.calls[0][0].data).toMatchObject({ threadId: '888888888888888888', threadError: 'add_member_http_403' })
  })

  it('a withdrawn team gets no new thread', async () => {
    p.hackathonTeam.findUnique.mockResolvedValue(team({ status: 'WITHDRAWN' }))
    expect((await syncTeamThread(T, { add: [A] }, { env: prod })).state).toBe('off')
    expect(createPrivateThread).not.toHaveBeenCalled()
  })
})

describe('keeping the roster in step', () => {
  it('adds joiners and removes leavers in the existing thread', async () => {
    p.hackathonTeam.findUnique.mockResolvedValue(team({ threadId: '777777777777777777' }))
    const r = await syncTeamThread(T, { add: [B], remove: [A] }, { env: prod })
    expect(r).toEqual({ state: 'ok', threadId: '777777777777777777' })
    expect(threads.addThreadMember).toHaveBeenCalledWith('777777777777777777', B, expect.objectContaining({ botToken: 'tok' }))
    expect(threads.removeThreadMember).toHaveBeenCalledWith('777777777777777777', A, expect.objectContaining({ botToken: 'tok' }))
    expect(createPrivateThread).not.toHaveBeenCalled()
  })

  it('a failed add is recorded, not thrown', async () => {
    p.hackathonTeam.findUnique.mockResolvedValue(team({ threadId: '777777777777777777' }))
    threads.addThreadMember.mockResolvedValueOnce({ ok: false, reason: 'add_member_http_403' } as never)
    const r = await syncTeamThread(T, { add: [B] }, { env: prod })
    expect(r).toMatchObject({ state: 'ok', failed: [`add ${B}: add_member_http_403`] })
    expect(p.hackathonEvent.create.mock.calls[0][0].data.kind).toBe('thread_failed')
  })
})

describe('join requests and the post', () => {
  it('the request card pings only the captain and carries Accept / Decline', async () => {
    p.hackathonTeam.findUnique.mockResolvedValue({ threadId: '777777777777777777', captainDiscordId: A })
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    expect(await postJoinRequest(T, B, { env: prod, fetchImpl: fetchImpl as never })).toBe(true)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://discord.com/api/v10/channels/777777777777777777/messages')
    const body = JSON.parse(init.body as string)
    expect(body.allowed_mentions).toEqual({ parse: [], users: [A] })
    expect(JSON.stringify(body.components)).toContain(`hk:acc:${T}:${B}`)
    expect(JSON.stringify(body.components)).toContain(`hk:dec:${T}:${B}`)
  })

  it('no request card on a preview', async () => {
    const fetchImpl = vi.fn()
    expect(await postJoinRequest(T, B, { env: { VERCEL_ENV: 'preview' }, fetchImpl: fetchImpl as never })).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('runTeamEffect syncs the thread and refreshes the post counts, and never throws', async () => {
    p.hackathonTeam.findUnique.mockResolvedValue(team({ threadId: '777777777777777777' }))
    await runTeamEffect({ hackathonId: 'h1', teamId: T, add: [B] }, { env: prod })
    expect(threads.addThreadMember).toHaveBeenCalled()
    expect(refresh).toHaveBeenCalledWith('h1', expect.anything())
    refresh.mockRejectedValueOnce(new Error('boom'))
    await expect(runTeamEffect({ hackathonId: 'h1', teamId: T }, { env: prod })).resolves.toBeUndefined()
  })
})

describe('rendering', () => {
  it('names and intro text are plain (no pings beyond the captain)', () => {
    const intro = renderTeamIntro({ name: '@everyone [x](y)', captainDiscordId: A }, { title: '<@&1>', url: 'https://e.test', slug: 's', submissionEndsAt: null }, 'https://site.test')
    expect(intro).not.toContain('@everyone')
    expect(intro).not.toContain('<@&1>')
    expect(intro).toContain(`<@${A}>`)
    expect(intro).toContain('https://site.test/hackathons/s')
    expect(threadName('x'.repeat(80), 'y'.repeat(80)).length).toBe(100)
  })
})
