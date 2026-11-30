// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/app/lib/db')
const settingsState = vi.hoisted(() => ({ values: {} as Record<string, unknown>, set: new Set<string>(), readFailed: false, channel: '555555555555555555', channelType: 0 }))
vi.mock('@/app/lib/settings', () => ({
  loadSettings: vi.fn(async () => ({ readFailed: settingsState.readFailed, invalidKeys: [], isSet: (k: string) => settingsState.set.has(k), get: (k: string) => settingsState.values[k] })),
}))
vi.mock('@/app/lib/settings/channels', () => ({ savedChannelId: vi.fn(async () => settingsState.channel) }))
vi.mock('@/app/lib/discord-channels', () => ({ fetchChannel: vi.fn(async () => ({ ok: true, channel: { id: settingsState.channel, parentId: null, guildId: 'g', type: settingsState.channelType } })) }))

import { prisma } from '@/app/lib/db'
import { postHackathon, refreshPostedHackathon, renderHackathonPost, resolveUncertainPost } from './discord-post'

const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>
const ROLE = '777777777777777777'
const prod = { VERCEL_ENV: 'production', DISCORD_BOT_TOKEN: 'tok' }
const now = new Date('2026-11-30T12:00:00Z')

const hackathon = (over: Record<string, unknown> = {}) => ({
  id: 'h1', slug: 'example-agent-arena', status: 'APPROVED', kind: 'HACKATHON', title: 'Example Agent Arena', organizer: 'Example Labs', url: 'https://dorahacks.io/hackathon/example-agent-arena',
  summary: 'Build onchain agents.', online: true, location: null, startsAt: new Date('2027-01-10T00:00:00Z'), endsAt: new Date('2027-02-07T00:00:00Z'),
  registrationEndsAt: new Date('2027-01-05T00:00:00Z'), submissionEndsAt: new Date('2027-02-07T00:00:00Z'), prizeText: '$200K', pingRoleIds: [ROLE],
  postedAt: null, postMessageId: null, postChannelId: null, postError: null, postHash: null, ...over,
})

const okFetch = (id = '888888888888888888') => vi.fn(async () => new Response(JSON.stringify({ id }), { status: 200 }))

beforeEach(() => {
  vi.clearAllMocks()
  settingsState.readFailed = false
  settingsState.channel = '555555555555555555'
  settingsState.channelType = 0
  settingsState.set = new Set(['hackathons.postEnabled'])
  settingsState.values = { 'hackathons.postEnabled': true, 'hackathons.pingRoleAllowlist': [ROLE], 'hackathons.maxRolePingsPerWeek': 3 }
  p.hackathon.findUnique.mockResolvedValue(hackathon())
  p.hackathon.updateMany.mockResolvedValue({ count: 1 })
  p.hackathon.update.mockResolvedValue({})
  p.hackathonEvent.findMany.mockResolvedValue([])
  p.hackathonEvent.create.mockResolvedValue({})
})

describe('renderHackathonPost', () => {
  it('renders the facts, Discord timestamps and link buttons, and starts allowed_mentions from parse []', () => {
    const r = renderHackathonPost(hackathon() as never, [ROLE], 'https://site.test')
    expect(r.content).toContain('🍕 **Example Agent Arena** by Example Labs')
    expect(r.content).toContain('<t:1799539200:D>'.replace('1799539200', String(Math.floor(new Date('2027-01-10T00:00:00Z').getTime() / 1000))))
    expect(r.content).toContain('🌐 Online')
    expect(r.content).toContain('🏆 $200K')
    expect(r.content).toContain(`<@&${ROLE}>`)
    expect(r.allowed_mentions).toEqual({ parse: [], roles: [ROLE] })
    expect(JSON.stringify(r.components)).toContain('https://site.test/hackathons/example-agent-arena')
    // Link buttons only: no interaction handler is needed.
    expect(JSON.stringify(r.components)).not.toContain('custom_id')
  })

  it('never lets a title or summary ping: everyone/here never reach allowed_mentions', () => {
    const r = renderHackathonPost(hackathon({ title: '@everyone @here win', summary: '@everyone' }) as never, [])
    expect(r.allowed_mentions).toEqual({ parse: [] })
    expect(r.allowed_mentions).not.toHaveProperty('roles')
  })

  it('keeps the message under the Discord limit and gives a stable hash', () => {
    const long = hackathon({ summary: 'x'.repeat(5000), title: 't'.repeat(150) })
    expect(renderHackathonPost(long as never, []).content.length).toBeLessThanOrEqual(2000)
    expect(renderHackathonPost(hackathon() as never, []).hash).toBe(renderHackathonPost(hackathon() as never, []).hash)
  })
})

describe('postHackathon', () => {
  it('posts live in production with the switch on, tagging only the allowlisted role, and records it', async () => {
    const fetchImpl = okFetch()
    const r = await postHackathon('h1', 'u1', { env: prod, fetchImpl: fetchImpl as never, now })
    expect(r).toMatchObject({ ok: true, mode: 'live', messageId: '888888888888888888', roles: [ROLE] })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain('/channels/555555555555555555/messages')
    const body = JSON.parse(String(init.body))
    expect(body.allowed_mentions).toEqual({ parse: [], roles: [ROLE] })
    expect(p.hackathon.update.mock.calls.at(-1)![0].data).toMatchObject({ postMessageId: '888888888888888888', postedAt: now, postClaimedAt: null })
    expect(p.hackathonEvent.create.mock.calls.at(-1)![0].data).toMatchObject({ kind: 'posted' })
  })

  it('is a dry run (records what it would say, calls Discord never) when posting is off, on a preview, or with no channel or token', async () => {
    const cases: Array<[string, () => void, Record<string, string | undefined>]> = [
      ['posting is switched off', () => { settingsState.values['hackathons.postEnabled'] = false; settingsState.set = new Set() }, prod],
      ['posting is switched off', () => undefined, { ...prod, HACKATHON_POST_ENABLED: 'off' }],
      ['not a production deploy', () => undefined, { VERCEL_ENV: 'preview', HACKATHON_POST_ENABLED: '1', DISCORD_BOT_TOKEN: 'tok' }],
      ['no hackathons channel', () => { settingsState.channel = '' }, prod],
      ['bot is not configured', () => undefined, { VERCEL_ENV: 'production' }],
      ['settings could not be read', () => { settingsState.readFailed = true }, prod],
    ]
    for (const [why, setup, env] of cases) {
      vi.clearAllMocks()
      settingsState.readFailed = false
      settingsState.channel = '555555555555555555'
      settingsState.set = new Set(['hackathons.postEnabled'])
      settingsState.values['hackathons.postEnabled'] = true
      p.hackathon.findUnique.mockResolvedValue(hackathon())
      p.hackathonEvent.findMany.mockResolvedValue([])
      setup()
      const fetchImpl = okFetch()
      const r = await postHackathon('h1', 'u1', { env, fetchImpl: fetchImpl as never, now })
      expect(r, why).toMatchObject({ ok: true, mode: 'dry-run' })
      expect((r as { why: string }).why, why).toContain(why)
      expect(fetchImpl, why).not.toHaveBeenCalled()
      expect(p.hackathon.updateMany, why).not.toHaveBeenCalled()
      expect(p.hackathonEvent.create.mock.calls.at(-1)![0].data, why).toMatchObject({ kind: 'post_dry_run' })
    }
  })

  it('refuses anything that is not an approved hackathon, and a second post', async () => {
    p.hackathon.findUnique.mockResolvedValue(hackathon({ status: 'CANDIDATE' }))
    expect(await postHackathon('h1', 'u1', { env: prod })).toEqual({ ok: false, reason: 'not_approved' })
    p.hackathon.findUnique.mockResolvedValue(hackathon({ kind: 'GRANT' }))
    expect(await postHackathon('h1', 'u1', { env: prod })).toEqual({ ok: false, reason: 'not_approved' })
    p.hackathon.findUnique.mockResolvedValue(hackathon({ postedAt: now, postMessageId: '1' }))
    expect(await postHackathon('h1', 'u1', { env: prod })).toEqual({ ok: false, reason: 'already_posted' })
  })

  it('tags only allowlisted roles: a role removed from the allowlist is dropped', async () => {
    p.hackathon.findUnique.mockResolvedValue(hackathon({ pingRoleIds: [ROLE, '666666666666666666'] }))
    const fetchImpl = okFetch()
    const r = await postHackathon('h1', 'u1', { env: prod, fetchImpl: fetchImpl as never, now })
    expect((r as { roles: string[] }).roles).toEqual([ROLE])
    expect(JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body)).allowed_mentions.roles).toEqual([ROLE])
  })

  it('posts without tagging once the weekly cap of role-tagging posts is used', async () => {
    p.hackathonEvent.findMany.mockResolvedValue([{ data: { roles: [ROLE] } }, { data: { roles: [ROLE] } }, { data: { roles: [ROLE] } }, { data: { roles: [] } }])
    const fetchImpl = okFetch()
    const r = await postHackathon('h1', 'u1', { env: prod, fetchImpl: fetchImpl as never, now })
    expect(r).toMatchObject({ ok: true, mode: 'live', roles: [] })
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body))
    expect(body.allowed_mentions).toEqual({ parse: [] })
    expect(body.content).not.toContain('<@&')
  })

  it('creates a forum post when the channel is a forum', async () => {
    settingsState.channelType = 15
    const fetchImpl = okFetch('999999999999999999')
    const r = await postHackathon('h1', 'u1', { env: prod, fetchImpl: fetchImpl as never, now })
    expect(r).toMatchObject({ ok: true, mode: 'live', messageId: '999999999999999999', channelId: '999999999999999999' })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain('/channels/555555555555555555/threads')
    expect(JSON.parse(String(init.body)).message.allowed_mentions).toEqual({ parse: [], roles: [ROLE] })
  })

  it('two requests cannot both post: a lost claim posts nothing', async () => {
    p.hackathon.updateMany.mockResolvedValue({ count: 0 })
    const fetchImpl = okFetch()
    expect(await postHackathon('h1', 'u1', { env: prod, fetchImpl: fetchImpl as never, now })).toEqual({ ok: false, reason: 'already_posting' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('a 5xx or a network error is marked uncertain and is never retried blindly', async () => {
    const fetchImpl = vi.fn(async () => new Response('oops', { status: 502 }))
    const r = await postHackathon('h1', 'u1', { env: prod, fetchImpl: fetchImpl as never, now })
    expect(r).toMatchObject({ ok: false, uncertain: true })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(p.hackathon.update.mock.calls.at(-1)![0].data.postError).toMatch(/^uncertain:/)
    // The next attempt is refused until a person resolves it.
    p.hackathon.findUnique.mockResolvedValue(hackathon({ postError: 'uncertain: x' }))
    expect(await postHackathon('h1', 'u1', { env: prod, fetchImpl: okFetch() as never, now })).toEqual({ ok: false, reason: 'uncertain_needs_a_person', uncertain: true })
  })

  it('a 4xx (nothing was posted) releases the claim without the uncertain flag', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"message":"Missing Access"}', { status: 403 }))
    const r = await postHackathon('h1', 'u1', { env: prod, fetchImpl: fetchImpl as never, now })
    expect(r).toMatchObject({ ok: false, uncertain: false })
    expect(p.hackathon.update.mock.calls.at(-1)![0].data.postError).not.toMatch(/^uncertain:/)
  })
})

describe('refreshPostedHackathon', () => {
  const posted = (over: Record<string, unknown> = {}) => hackathon({ postedAt: now, postMessageId: '888888888888888888', postChannelId: '555555555555555555', ...over })

  it('does nothing when the rendered text did not change', async () => {
    const h = posted()
    p.hackathon.findUnique.mockResolvedValue({ ...h, postHash: renderHackathonPost(h as never, [ROLE]).hash })
    const fetchImpl = vi.fn()
    expect(await refreshPostedHackathon('h1', { env: prod, fetchImpl: fetchImpl as never })).toEqual({ edited: false, reason: 'unchanged' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('edits without any pings when the text changed', async () => {
    p.hackathon.findUnique.mockResolvedValue(posted({ postHash: 'old' }))
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    expect(await refreshPostedHackathon('h1', { env: prod, fetchImpl: fetchImpl as never })).toEqual({ edited: true })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.method).toBe('PATCH')
    expect(url).toContain('/messages/888888888888888888')
    expect(JSON.parse(String(init.body)).allowed_mentions).toEqual({ parse: [] })
  })

  it('never edits while posting is off', async () => {
    p.hackathon.findUnique.mockResolvedValue(posted({ postHash: 'old' }))
    const fetchImpl = vi.fn()
    expect(await refreshPostedHackathon('h1', { env: { VERCEL_ENV: 'preview', DISCORD_BOT_TOKEN: 't' }, fetchImpl: fetchImpl as never })).toEqual({ edited: false, reason: 'posting_off' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('resolveUncertainPost', () => {
  it('only resolves an uncertain post, with a message id or a reset', async () => {
    p.hackathon.findUnique.mockResolvedValue({ postError: null })
    expect((await resolveUncertainPost('h1', { reset: true }, 'u1')).ok).toBe(false)
    p.hackathon.findUnique.mockResolvedValue({ postError: 'uncertain: x' })
    expect((await resolveUncertainPost('h1', {}, 'u1')).ok).toBe(false)
    expect((await resolveUncertainPost('h1', { messageId: 'abc' }, 'u1')).ok).toBe(false)
    expect((await resolveUncertainPost('h1', { messageId: '888888888888888888' }, 'u1')).ok).toBe(true)
    expect(p.hackathon.update.mock.calls.at(-1)![0].data).toMatchObject({ postMessageId: '888888888888888888', postError: null })
    expect((await resolveUncertainPost('h1', { reset: true }, 'u1')).ok).toBe(true)
  })
})
