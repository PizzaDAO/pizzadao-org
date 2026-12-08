// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { addThreadMember, removeThreadMember } from './discord-threads'

const T = '777777777777777777'
const U = '111111111111111111'
const res = (status: number) => vi.fn(async () => new Response(null, { status }))

describe('thread members', () => {
  it('adds with PUT and removes with DELETE on the thread-members endpoint', async () => {
    const f = res(204)
    expect(await addThreadMember(T, U, { fetchImpl: f as never, botToken: 'tok' })).toEqual({ ok: true })
    expect(await removeThreadMember(T, U, { fetchImpl: f as never, botToken: 'tok' })).toEqual({ ok: true })
    const calls = f.mock.calls as unknown as Array<[string, RequestInit]>
    expect(calls.map(([u, i]) => [i.method, u])).toEqual([
      ['PUT', `https://discord.com/api/v10/channels/${T}/thread-members/${U}`],
      ['DELETE', `https://discord.com/api/v10/channels/${T}/thread-members/${U}`],
    ])
    expect((calls[0][1].headers as Record<string, string>).Authorization).toBe('Bot tok')
  })

  it('removing someone who is not in the thread counts as done; other failures are reasons, never throws', async () => {
    expect(await removeThreadMember(T, U, { fetchImpl: res(404) as never, botToken: 'tok' })).toEqual({ ok: true })
    expect(await addThreadMember(T, U, { fetchImpl: res(403) as never, botToken: 'tok' })).toEqual({ ok: false, reason: 'add_member_http_403' })
    expect(await addThreadMember(T, U, { fetchImpl: vi.fn(async () => { throw new Error('x') }) as never, botToken: 'tok' })).toEqual({ ok: false, reason: 'network_error' })
    expect(await addThreadMember('nope', U, { fetchImpl: res(204) as never, botToken: 'tok' })).toEqual({ ok: false, reason: 'bad_id' })
  })
})
