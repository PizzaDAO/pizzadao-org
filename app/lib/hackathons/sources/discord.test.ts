// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/app/lib/db')

import { prisma } from '@/app/lib/db'
import { everyoneCanView, messageText, runDiscordSource, snowflakeFromDate } from './discord'
import type { SourceCtx } from './shared'

const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>
const now = new Date('2026-11-30T12:00:00Z')
const ctx = (over: Partial<SourceCtx> = {}): SourceCtx => ({ now, dryRun: false, fetchImpl: vi.fn() as unknown as typeof fetch, model: 'm', maxNew: 15, deadline: Date.now() + 60_000, ...over })
const CH = '111111111111111111'
const GUILD = '999999999999999999'

beforeEach(() => {
  vi.clearAllMocks()
  p.hackathonSourceState.findUnique.mockResolvedValue(null)
  p.hackathonSighting.findUnique.mockResolvedValue(null)
  p.hackathon.findUnique.mockResolvedValue(null)
  p.hackathon.create.mockResolvedValue({ id: 'h1' })
})

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

describe('helpers', () => {
  it('makes a snowflake for a date and reads message text with embeds', () => {
    expect(BigInt(snowflakeFromDate(new Date('2026-11-16T12:00:00Z')))).toBeGreaterThan(BigInt(0))
    expect(messageText({ id: '1', content: 'look', embeds: [{ title: 'Hack', url: 'https://x.devpost.com' }] })).toBe('look\nHack https://x.devpost.com')
  })

  it('computes what @everyone can see from the role permissions plus the channel overwrite', () => {
    const VIEW = '1024'
    const ch = (ow: Array<{ id: string; type: number; allow?: string; deny?: string }> = []) => ({ guild_id: GUILD, permission_overwrites: ow })
    expect(everyoneCanView(ch(), VIEW)).toBe(true)
    expect(everyoneCanView(ch(), '0')).toBe(false) // the guild role does not grant View Channel
    expect(everyoneCanView(ch([{ id: GUILD, type: 0, deny: VIEW }]), VIEW)).toBe(false)
    expect(everyoneCanView(ch([{ id: GUILD, type: 0, allow: VIEW }]), '0')).toBe(true)
    expect(everyoneCanView(ch([{ id: GUILD, type: 0, deny: '2048' }]), VIEW)).toBe(true)
    // A role overwrite does not make a channel public to @everyone.
    expect(everyoneCanView(ch([{ id: '5', type: 0, allow: VIEW }]), '0')).toBe(false)
    // Administrator sees all.
    expect(everyoneCanView(ch([{ id: GUILD, type: 0, deny: VIEW }]), '8')).toBe(true)
  })
})

describe('runDiscordSource', () => {
  const messages = [
    { id: '1580000000000000003', content: 'Anyone joining https://sample-chain-hack.devpost.com ?', author: { id: '42' } },
    { id: '1580000000000000002', content: 'hackathon bot spam', author: { id: '7', bot: true } },
    { id: '1580000000000000001', content: 'gm', author: { id: '43' } },
    { id: '1580000000000000004', content: 'hackathon via webhook', author: { id: '8' }, webhook_id: '5' },
  ]
  const api = (channel: object = { id: CH, guild_id: GUILD, type: 0, permission_overwrites: [] }, everyone = '1024') =>
    vi.fn(async (url: string) => (url.includes('/messages') ? jsonRes(messages) : url.includes('/roles') ? jsonRes([{ id: GUILD, permissions: everyone }]) : jsonRes(channel))) as unknown as typeof fetch

  it('queues a human message with a hackathon link, credits who spotted it, skips bots and chatter', async () => {
    const extract = vi.fn(async () => ({ title: 'Sample Chain Hack', url: 'https://sample-chain-hack.devpost.com', kind: 'HACKATHON' as const }))
    const r = await runDiscordSource(ctx({ fetchImpl: api(), extract: extract as never }), [CH], 'token')
    expect(r).toMatchObject({ ok: true, seen: 4, matched: 1, queued: 1 })
    expect(extract).toHaveBeenCalledTimes(1)
    const sighting = p.hackathon.create.mock.calls[0][0].data.sightings.create[0]
    expect(sighting).toMatchObject({ source: 'DISCORD', sourceRef: `discord:${CH}:1580000000000000003`, byDiscordId: '42' })
    expect(sighting.excerpt.length).toBeLessThanOrEqual(400)
    // The cursor moves to the newest message.
    expect(p.hackathonSourceState.upsert.mock.calls.at(-1)![0].update.cursor).toBe('1580000000000000004')
    expect(p.hackathonSourceState.upsert.mock.calls.at(-1)![0].update.lastError).toBeNull()
  })

  it('never reads a private channel', async () => {
    const fetchImpl = api({ id: CH, guild_id: GUILD, type: 0, permission_overwrites: [{ id: GUILD, type: 0, deny: '1024', allow: '0' }] })
    const r = await runDiscordSource(ctx({ fetchImpl }), [CH], 'token')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/private channel/)
    const urls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]))
    expect(urls.some((u) => u.includes('/messages'))).toBe(false)
  })

  it('never reads a channel whose @everyone role lacks View Channel, or whose permissions cannot be read', async () => {
    for (const fetchImpl of [api(undefined, '0'), vi.fn(async (u: string) => (u.includes('/roles') ? new Response('', { status: 500 }) : u.includes('/messages') ? jsonRes(messages) : jsonRes({ id: CH, guild_id: GUILD, type: 0 }))) as unknown as typeof fetch]) {
      const r = await runDiscordSource(ctx({ fetchImpl }), [CH], 'token')
      expect(r.ok).toBe(false)
      expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.some((c) => String(c[0]).includes('/messages'))).toBe(false)
    }
  })

  it('never reads threads (public, private or announcement threads) or forum channels', async () => {
    for (const type of [10, 11, 12, 15, 2]) {
      const fetchImpl = api({ id: CH, guild_id: GUILD, type, permission_overwrites: [] })
      const r = await runDiscordSource(ctx({ fetchImpl }), [CH], 'token')
      expect(r.ok, String(type)).toBe(false)
      expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.some((c) => String(c[0]).includes('/messages')), String(type)).toBe(false)
    }
  })

  it('saves the cursor after every batch, and keeps a later error in the final state', async () => {
    const page = (n: number, ids: string[]) => ids.map((id) => ({ id, content: 'gm', author: { id: '43' } })).slice(0, n)
    const first = Array.from({ length: 100 }, (_, i) => `15800000000000${String(1000 + i).padStart(5, '0')}`)
    let calls = 0
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/messages')) return ++calls === 1 ? jsonRes(page(100, first)) : new Response('', { status: 500 })
      if (url.includes('/roles')) return jsonRes([{ id: GUILD, permissions: '1024' }])
      return jsonRes({ id: CH, guild_id: GUILD, type: 0, permission_overwrites: [] })
    }) as unknown as typeof fetch
    const r = await runDiscordSource(ctx({ fetchImpl }), [CH], 'token')
    const saves = p.hackathonSourceState.upsert.mock.calls.map((c) => c[0].update)
    expect(saves[0].cursor).toBe(first[99]) // after the first batch, before the failing second one
    expect(saves[0]).not.toHaveProperty('lastError') // a mid-run save leaves the error alone
    expect(saves.at(-1).lastError).toMatch(/messages unreadable \(500\)/)
    expect(saves.at(-1).cursor).toBe(first[99])
    expect(r.ok).toBe(false)
  })

  it('only ever sends GETs with the bot token (it never posts)', async () => {
    const fetchImpl = api()
    await runDiscordSource(ctx({ fetchImpl, extract: vi.fn(async () => null) as never }), [CH], 'token')
    for (const c of (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls) expect((c[1] as RequestInit).method ?? 'GET').toBe('GET')
  })

  it('does nothing without channels or a token, and a dry run writes nothing', async () => {
    expect((await runDiscordSource(ctx(), [], 'token')).notes).toEqual(['no channels are watched'])
    expect((await runDiscordSource(ctx(), [CH], undefined)).error).toBe('discord_not_configured')
    const extract = vi.fn(async () => ({ title: 'Sample Chain Hack', url: 'https://sample-chain-hack.devpost.com', kind: 'HACKATHON' as const }))
    const r = await runDiscordSource(ctx({ fetchImpl: api(), dryRun: true, extract: extract as never }), [CH], 'token')
    expect(r.wouldQueue).toHaveLength(1)
    expect(p.hackathon.create).not.toHaveBeenCalled()
    expect(p.hackathonSourceState.upsert).not.toHaveBeenCalled()
  })

  describe('private channels', () => {
    const PRIVATE = { id: CH, guild_id: GUILD, type: 0, permission_overwrites: [{ id: GUILD, type: 0, deny: '1024', allow: '0' }] }
    const secret = 'SECRET-CHATTER about https://sample-chain-hack.devpost.com'
    const msgs = [{ id: '1580000000000000003', content: `${secret} hackathon`, author: { id: '42' } }]
    const apiP = () => vi.fn(async (url: string) => (url.includes('/messages') ? jsonRes(msgs) : url.includes('/roles') ? jsonRes([{ id: GUILD, permissions: '1024' }]) : jsonRes(PRIVATE))) as unknown as typeof fetch
    const rich = { title: 'Sample Chain Hack', url: 'https://sample-chain-hack.devpost.com', kind: 'HACKATHON' as const, summary: secret, prizeText: secret, organizer: secret, location: secret, online: true, tags: ['x'], confidence: 'high' as const, startsAt: new Date('2026-12-20T00:00:00Z') }

    it('still refuses a private channel that is not in the private list (even if another id is)', async () => {
      const fetchImpl = apiP()
      const r = await runDiscordSource(ctx({ fetchImpl }), [CH], 'token', ['222222222222222222'])
      expect(r.ok).toBe(false)
      expect(r.error).toMatch(/private channel/)
      expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.some((c) => String(c[0]).includes(`/channels/${CH}/messages`))).toBe(false)
    })

    it('reads a private channel in the list, and keeps no message text anywhere it persists', async () => {
      const extract = vi.fn(async () => rich)
      const r = await runDiscordSource(ctx({ fetchImpl: apiP(), extract: extract as never }), [], 'token', [CH])
      expect(r).toMatchObject({ ok: true, queued: 1 })
      expect(extract).toHaveBeenCalledTimes(1)
      expect((extract.mock.calls[0] as unknown as [{ private: boolean }])[0].private).toBe(true)
      const data = p.hackathon.create.mock.calls[0][0].data
      const sighting = data.sightings.create[0]
      expect(sighting.excerpt).toBeNull()
      expect(sighting).toMatchObject({ source: 'DISCORD', byDiscordId: null })
      expect(data).toMatchObject({ title: 'Sample Chain Hack', kind: 'HACKATHON', summary: null, prizeText: null, organizer: null, location: null, online: null, tags: [] })
      expect(data.startsAt).toEqual(new Date('2026-12-20T00:00:00Z'))
      const persisted = JSON.stringify([...p.hackathon.create.mock.calls, ...p.hackathonSighting.upsert.mock.calls, ...p.hackathonSighting.create.mock.calls, ...p.hackathonEvent.create.mock.calls, ...p.hackathonSourceState.upsert.mock.calls])
      expect(persisted).not.toContain('SECRET')
    })

    it('stores no text for a private post that is not a hackathon', async () => {
      await runDiscordSource(ctx({ fetchImpl: apiP(), extract: vi.fn(async () => null) as never }), [], 'token', [CH])
      const up = p.hackathonSighting.upsert.mock.calls[0][0]
      expect(up.create.excerpt).toBeNull()
      expect(JSON.stringify(p.hackathonSighting.upsert.mock.calls)).not.toContain('SECRET')
    })

    it('public channels behave as before (excerpt and summary kept) when a private list exists', async () => {
      const extract = vi.fn(async () => rich)
      await runDiscordSource(ctx({ fetchImpl: api(), extract: extract as never }), [CH], 'token', ['222222222222222222'])
      const data = p.hackathon.create.mock.calls[0][0].data
      expect(data.summary).toBe(rich.summary)
      expect(data.sightings.create[0].excerpt).toContain('Anyone joining')
    })
  })

  it('fails soft when Discord errors', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 500 })) as unknown as typeof fetch
    const r = await runDiscordSource(ctx({ fetchImpl }), [CH], 'token')
    expect(r.ok).toBe(false)
    expect(p.hackathonSourceState.upsert.mock.calls.at(-1)![0].update.lastError).toMatch(/channel unreadable/)
  })
})

describe('discordJumpLink', () => {
  it('links public sightings and hides where a private one was posted', async () => {
    const { discordJumpLink } = await import('../admin-view')
    expect(discordJumpLink('discord:111111:222222', '999999')).toBe('https://discord.com/channels/999999/111111/222222')
    expect(discordJumpLink('discord:111111:222222', '999999', ['111111'])).toBeNull()
  })
})
