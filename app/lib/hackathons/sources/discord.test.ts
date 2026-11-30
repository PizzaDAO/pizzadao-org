// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/app/lib/db')

import { prisma } from '@/app/lib/db'
import { channelDeniesEveryone, messageText, runDiscordSource, snowflakeFromDate } from './discord'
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

  it('treats a channel that denies View Channel to @everyone as private', () => {
    expect(channelDeniesEveryone({ guild_id: GUILD, permission_overwrites: [{ id: GUILD, type: 0, deny: '1024' }] })).toBe(true)
    expect(channelDeniesEveryone({ guild_id: GUILD, permission_overwrites: [{ id: GUILD, type: 0, deny: '2048' }] })).toBe(false)
    expect(channelDeniesEveryone({ guild_id: GUILD })).toBe(false)
  })
})

describe('runDiscordSource', () => {
  const messages = [
    { id: '1580000000000000003', content: 'Anyone joining https://sample-chain-hack.devpost.com ?', author: { id: '42' } },
    { id: '1580000000000000002', content: 'hackathon bot spam', author: { id: '7', bot: true } },
    { id: '1580000000000000001', content: 'gm', author: { id: '43' } },
    { id: '1580000000000000004', content: 'hackathon via webhook', author: { id: '8' }, webhook_id: '5' },
  ]
  const api = (channel: object = { id: CH, guild_id: GUILD, permission_overwrites: [] }) =>
    vi.fn(async (url: string) => (url.includes('/messages') ? jsonRes(messages) : jsonRes(channel))) as unknown as typeof fetch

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
  })

  it('never reads a private channel', async () => {
    const fetchImpl = api({ id: CH, guild_id: GUILD, permission_overwrites: [{ id: GUILD, type: 0, deny: '1024', allow: '0' }] })
    const r = await runDiscordSource(ctx({ fetchImpl }), [CH], 'token')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/private channel skipped/)
    const urls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]))
    expect(urls.some((u) => u.includes('/messages'))).toBe(false)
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

  it('fails soft when Discord errors', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 500 })) as unknown as typeof fetch
    const r = await runDiscordSource(ctx({ fetchImpl }), [CH], 'token')
    expect(r.ok).toBe(false)
  })
})
