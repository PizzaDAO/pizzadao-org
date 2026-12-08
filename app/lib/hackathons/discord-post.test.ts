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
import { escapeDiscord, postHackathon, refreshPostedHackathon, renderHackathonPost, resolveUncertainPost } from './discord-post'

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
  // The expired-claim sweep (where postClaimedAt < cutoff) finds nothing; the claim itself succeeds.
  p.hackathon.updateMany.mockImplementation(async ({ where }: { where: { postClaimedAt?: { lt?: Date } | null } }) => ({ count: where.postClaimedAt && typeof where.postClaimedAt === 'object' && 'lt' in where.postClaimedAt ? 0 : 1 }))
  p.hackathon.count.mockResolvedValue(0)
  p.hackathonEvent.findFirst.mockResolvedValue({ data: { roles: [ROLE] } })
  p.hackathon.update.mockResolvedValue({})
  p.hackathonEvent.findMany.mockResolvedValue([])
  p.hackathonEvent.create.mockResolvedValue({})
  // The refresh lease claim / renew (raw UPDATEs): granted.
  ;(prisma as unknown as { $executeRaw: ReturnType<typeof vi.fn> }).$executeRaw.mockResolvedValue(1)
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

describe('escaping fetched text', () => {
  it('neutralizes markdown, masked links, headings and mentions', () => {
    const out = escapeDiscord('# Win [free](https://evil.test) <@123> <@&456> @everyone @here *bold* `code` > quote\n- item')
    expect(out).not.toMatch(/<@/)
    expect(out).not.toContain('@everyone')
    expect(out).not.toContain('@here')
    expect(out).toContain('\\[free\\]\\(https://evil.test\\)')
    expect(out.startsWith('\\#')).toBe(true)
    expect(out).not.toContain('\n')
  })

  it('applies to every fetched field of the post, so none can ping or format', () => {
    const r = renderHackathonPost(hackathon({ title: '<@123> @everyone', organizer: '[x](https://e.test)', summary: '<@&777777777777777777> hi', location: '# big', online: false, prizeText: '@here **' }) as never, [])
    expect(r.content).not.toMatch(/<@/)
    expect(r.content).not.toMatch(/@everyone|@here/)
    expect(r.content).toContain('by \\[x\\]\\(https://e.test\\)')
    expect(r.allowed_mentions).toEqual({ parse: [] })
  })
})

describe('claims', () => {
  it('the claim excludes uncertain posts and open claims, and runs under the cap lock', async () => {
    await postHackathon('h1', 'u1', { env: prod, fetchImpl: okFetch() as never, now })
    const claim = p.hackathon.updateMany.mock.calls.find((c) => c[0].data.postClaimedAt === now)![0]
    expect(claim.where).toMatchObject({ id: 'h1', postedAt: null, postMessageId: null, postClaimedAt: null })
    expect(JSON.stringify(claim.where.OR)).toContain('"startsWith":"uncertain:"')
    expect(JSON.stringify(claim.where.OR)).toContain('"postError":null')
    expect(p.$transaction).toHaveBeenCalled()
    // The lock is a void SELECT: through $queryRaw it fails on the Neon adapter, so it must go through $executeRaw.
    expect(p.$executeRaw).toHaveBeenCalled()
    expect(p.$queryRaw).not.toHaveBeenCalled()
    expect(String(((p.$executeRaw as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as string[])[0])).toMatch(/pg_advisory_xact_lock/)
  })

  it('an expired claim becomes an uncertain failure, never a new claim and never a post', async () => {
    p.hackathon.updateMany.mockImplementation(async ({ where }: { where: { postClaimedAt?: { lt?: Date } | null } }) => ({ count: where.postClaimedAt && typeof where.postClaimedAt === 'object' && 'lt' in where.postClaimedAt ? 1 : 0 }))
    const fetchImpl = okFetch()
    const r = await postHackathon('h1', 'u1', { env: prod, fetchImpl: fetchImpl as never, now })
    expect(r).toEqual({ ok: false, reason: 'uncertain_needs_a_person', uncertain: true })
    expect(p.hackathon.updateMany.mock.calls[0][0].data).toEqual({ postClaimedAt: null, postError: 'uncertain: claim expired' })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(p.$transaction).not.toHaveBeenCalled()
  })

  it('the text-channel post has a timeout, and a timeout is uncertain', async () => {
    const fetchImpl = vi.fn(async (_u: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      throw new DOMException('timed out', 'TimeoutError')
    })
    const r = await postHackathon('h1', 'u1', { env: prod, fetchImpl: fetchImpl as never, now })
    expect(r).toMatchObject({ ok: false, uncertain: true })
  })

  it('open claims and unresolved uncertain posts that may have tagged roles count against the weekly cap', async () => {
    p.hackathon.count.mockResolvedValue(3)
    const fetchImpl = okFetch()
    const r = await postHackathon('h1', 'u1', { env: prod, fetchImpl: fetchImpl as never, now })
    expect(r).toMatchObject({ ok: true, mode: 'live', roles: [] })
    expect(JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body)).allowed_mentions).toEqual({ parse: [] })
    const where = p.hackathon.count.mock.calls[0][0].where
    expect(where).toMatchObject({ id: { not: 'h1' }, postedAt: null, pingRoleIds: { isEmpty: false } })
  })

  it('the cap is decided inside the lock: a post that fit when previewed loses its roles if another took the slot', async () => {
    // The preview count (outside the lock) sees room; by the time the lock is held another post has taken the slot.
    p.hackathon.count.mockResolvedValueOnce(0).mockResolvedValue(3)
    const fetchImpl = okFetch()
    const r = await postHackathon('h1', 'u1', { env: prod, fetchImpl: fetchImpl as never, now })
    expect(r).toMatchObject({ ok: true, mode: 'live', roles: [] })
  })
})

describe('source guard', () => {
  it('the advisory lock uses $executeRaw and no $queryRaw appears for it', async () => {
    const fs = await import('node:fs')
    const src = fs.readFileSync(new URL('./discord-post.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/\$executeRaw`SELECT pg_advisory_xact_lock/)
    expect(src).not.toMatch(/\$queryRaw/)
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

  it('an edit never adds back roles the weekly cap removed from the post', async () => {
    p.hackathon.findUnique.mockResolvedValue(posted({ postHash: 'old' }))
    p.hackathonEvent.findFirst.mockResolvedValue({ data: { roles: [] } })
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    await refreshPostedHackathon('h1', { env: prod, fetchImpl: fetchImpl as never })
    expect(JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body)).content).not.toContain('<@&')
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
  it('a resolved post counts as role-tagging for the cap and keeps its roles for edits', async () => {
    p.hackathon.findUnique.mockResolvedValue({ postError: 'uncertain: x', pingRoleIds: [ROLE] })
    await resolveUncertainPost('h1', { messageId: '888888888888888888' }, 'u1')
    expect(p.hackathonEvent.create.mock.calls.some((c) => c[0].data.kind === 'posted' && c[0].data.data.roles[0] === ROLE)).toBe(true)
  })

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

describe('team buttons (P4)', () => {
  it('no hk: buttons or counts unless team forming is on', () => {
    const r = renderHackathonPost(hackathon() as never, [], 'https://site.test')
    expect(JSON.stringify(r.components)).not.toContain('hk:')
    expect(r.content).not.toContain('👥')
  })

  it('with team info: the four hk: buttons in a second row, the counts line, and a different hash', () => {
    const off = renderHackathonPost(hackathon() as never, [], 'https://site.test')
    const on = renderHackathonPost(hackathon() as never, [], 'https://site.test', { hackathonId: 'h1', teams: 2, hackers: 1 })
    const ids = JSON.stringify(on.components)
    for (const id of ['hk:in:h1', 'hk:lft:h1', 'hk:new:h1', 'hk:teams:h1']) expect(ids).toContain(id)
    expect(on.components).toHaveLength(2)
    expect(on.content).toContain('👥 2 teams, 1 hacker')
    expect(on.hash).not.toBe(off.hash)
    expect(on.allowed_mentions).toEqual({ parse: [] })
    // No counts line before anyone joined.
    expect(renderHackathonPost(hackathon() as never, [], 'https://site.test', { hackathonId: 'h1', teams: 0, hackers: 0 }).content).not.toContain('👥')
  })

  it('a live post carries the buttons once teams are switched on', async () => {
    settingsState.set = new Set(['hackathons.postEnabled', 'hackathons.enabled', 'hackathons.teamsEnabled'])
    Object.assign(settingsState.values, { 'hackathons.enabled': true, 'hackathons.teamsEnabled': true })
    p.hackathonTeam.count.mockResolvedValue(0)
    p.hackathonTeamMember.findMany.mockResolvedValue([])
    p.hackathonInterest.findMany.mockResolvedValue([])
    const fetchImpl = okFetch()
    const r = await postHackathon('h1', 'rev1', { env: prod, fetchImpl: fetchImpl as never, now })
    expect(r).toMatchObject({ ok: true, mode: 'live' })
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body))
    expect(JSON.stringify(body.components)).toContain('hk:teams:h1')
  })
})

describe('refresh lease and dirty flag', () => {
  type Where = { id?: string; postRefreshToken?: string; postDirty?: boolean; postClaimedAt?: unknown }
  type Data = Record<string, unknown>
  const raw = () => (prisma as unknown as { $executeRaw: ReturnType<typeof vi.fn> }).$executeRaw
  const posted = (over: Record<string, unknown> = {}) => hackathon({ postedAt: now, postMessageId: '888888888888888888', postChannelId: '555555555555555555', postHash: 'old', ...over })
  const teamsOn = () => {
    settingsState.set = new Set(['hackathons.postEnabled', 'hackathons.enabled', 'hackathons.teamsEnabled'])
    Object.assign(settingsState.values, { 'hackathons.enabled': true, 'hackathons.teamsEnabled': true })
    p.hackathonTeamMember.findMany.mockResolvedValue([])
    p.hackathonInterest.findMany.mockResolvedValue([])
  }
  /** The owner token the claim wrote (a value of the first raw UPDATE). */
  const ownerToken = () => (raw().mock.calls[0] as unknown[]).slice(1).find((v) => typeof v === 'string' && /^[0-9a-f]{24}$/.test(v)) as string
  const contents = (fetchImpl: ReturnType<typeof vi.fn>) => (fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>).map((c) => JSON.parse(String(c[1].body)).content as string)

  beforeEach(() => {
    raw().mockReset()
    raw().mockResolvedValue(1)
    p.hackathon.findUnique.mockResolvedValue(posted())
    p.hackathon.updateMany.mockImplementation(async () => ({ count: 1 }))
  })

  it('another refresh holds the lease (claimed by the DB clock): mark dirty and return without touching Discord', async () => {
    raw().mockResolvedValue(0)
    const fetchImpl = vi.fn()
    expect(await refreshPostedHackathon('h1', { env: prod, fetchImpl: fetchImpl as never, now })).toEqual({ edited: false, reason: 'refresh_in_progress' })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(p.hackathon.updateMany.mock.calls[0][0]).toEqual({ where: { id: 'h1' }, data: { postDirty: true } })
    const sql = (raw().mock.calls[0][0] as string[]).join('?')
    expect(sql).toContain(`now() + interval '120 seconds'`)
    expect(sql).toContain(`"postRefreshUntil" < now()`)
  })

  it('every step after the claim is scoped to the owner token', async () => {
    await refreshPostedHackathon('h1', { env: prod, fetchImpl: vi.fn(async () => new Response('{}', { status: 200 })) as never, now })
    const token = ownerToken()
    const after = p.hackathon.updateMany.mock.calls.slice(1).map((c) => c[0].where as Where)
    expect(after.length).toBeGreaterThan(0)
    expect(after.every((w) => w.postRefreshToken === token)).toBe(true)
  })

  it('a stale holder (lease taken over) cannot store its hash, release, or edit again', async () => {
    teamsOn()
    p.hackathonTeam.count.mockResolvedValue(1)
    // The token no longer matches: every token-scoped write changes nothing.
    p.hackathon.updateMany.mockImplementation(async ({ where }: { where: Where }) => ({ count: where.postRefreshToken ? 0 : 1 }))
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    expect(await refreshPostedHackathon('h1', { env: prod, fetchImpl: fetchImpl as never, now })).toEqual({ edited: true, reason: 'lease_lost' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    // No release attempt after the lost lease, and nothing written without the token.
    const writes = p.hackathon.updateMany.mock.calls.slice(1).map((c) => c[0] as { where: Where; data: Data })
    expect(writes).toHaveLength(1)
    expect(writes[0].data).toEqual({ postHash: expect.any(String) })
  })

  it('a change made meanwhile (dirty at release) is rendered: the last change wins', async () => {
    teamsOn()
    p.hackathonTeam.count.mockResolvedValueOnce(1).mockResolvedValueOnce(2)
    let releases = 0
    p.hackathon.updateMany.mockImplementation(async ({ where }: { where: Where }) => ({ count: where.postDirty === false ? (releases++ === 0 ? 0 : 1) : 1 }))
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    expect(await refreshPostedHackathon('h1', { env: prod, fetchImpl: fetchImpl as never, now })).toEqual({ edited: true })
    const bodies = contents(fetchImpl)
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toContain('1 team,')
    expect(bodies[1]).toContain('2 teams,')
    // The renew (clears dirty) happened right before the second render, scoped to the token.
    const renew = (raw().mock.calls[1][0] as string[]).join('?')
    expect(renew).toContain('"postDirty" = false')
    expect(renew).toContain('"postRefreshToken" =')
  })

  it('out of time while still dirty: the lease is released and postDirty is NOT cleared', async () => {
    teamsOn()
    p.hackathonTeam.count.mockResolvedValue(1)
    p.hackathon.updateMany.mockImplementation(async ({ where }: { where: Where }) => ({ count: where.postDirty === false ? 0 : 1 }))
    const times = [0, 41_000]
    const clock = () => times.shift() ?? 41_000
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    expect(await refreshPostedHackathon('h1', { env: prod, fetchImpl: fetchImpl as never, now, clock })).toEqual({ edited: true, reason: 'still_changing' })
    // Only the claim ran: no renew (which would clear the flag without a render).
    expect(raw()).toHaveBeenCalledTimes(1)
    const last = p.hackathon.updateMany.mock.calls.at(-1)![0] as { where: Where; data: Data }
    expect(last.data).toEqual({ postRefreshUntil: null, postRefreshToken: null })
    expect(p.hackathon.updateMany.mock.calls.some((c) => (c[0] as { data: Data }).data.postDirty === false)).toBe(false)
  })

  it('counts that cannot be read never reach Discord (no "0 teams" post); the lease is released, dirty kept', async () => {
    teamsOn()
    p.hackathonTeam.count.mockRejectedValue(new Error('db down'))
    const fetchImpl = vi.fn()
    expect(await refreshPostedHackathon('h1', { env: prod, fetchImpl: fetchImpl as never, now })).toEqual({ edited: false, reason: 'counts_unavailable' })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(p.hackathon.updateMany.mock.calls.at(-1)![0]).toEqual({ where: { id: 'h1', postRefreshToken: ownerToken() }, data: { postRefreshUntil: null, postRefreshToken: null, postDirty: true } })
  })

  it('never holds a transaction around the Discord call', async () => {
    await refreshPostedHackathon('h1', { env: prod, fetchImpl: vi.fn(async () => new Response('{}', { status: 200 })) as never, now })
    expect((prisma as unknown as { $transaction: ReturnType<typeof vi.fn> }).$transaction).not.toHaveBeenCalled()
  })
})
