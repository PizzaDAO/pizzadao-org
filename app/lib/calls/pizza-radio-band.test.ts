// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { bandRadio, noopBandRadio, parseRadioStatus, pizzaRadioBand } from './pizza-radio-band'

const env = { VERCEL_ENV: 'production', PIZZA_RADIO_URL: 'https://radio.test/', PIZZA_RADIO_API_KEY: 'k' }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('pizza-radio band adapter', () => {
  it('is a no-op unless production and configured', async () => {
    for (const e of [{}, { ...env, VERCEL_ENV: 'preview' }, { ...env, PIZZA_RADIO_URL: '' }, { ...env, PIZZA_RADIO_API_KEY: ' ' }]) {
      const r = bandRadio(e)
      expect(r).toBe(noopBandRadio)
      expect(r.live).toBe(false)
      expect(await r.status()).toBeNull()
      expect(await r.songs()).toEqual([])
      expect(await r.queueNext({ channelId: 'c', id: 'a.mp3', trackSeq: 1 })).toBe('failed')
    }
    expect(bandRadio(env).live).toBe(true)
  })
  it('reads the band section, and treats a missing one (older pizza-radio) as no band', async () => {
    const band = { trackSeq: 3, trackId: 'a.mp3', title: 'A', elapsedMs: 1000, durationMs: 90_000, endsInMs: 89_000, played: 2, maxSongs: null, playedIds: ['a.mp3'], queuedNext: null }
    const f = vi.fn(async () => json({ channelId: 'c', kind: 'band', band }))
    const r = pizzaRadioBand(env, f as never)
    expect(await r.status()).toEqual({ channelId: 'c', kind: 'band', band })
    expect(f).toHaveBeenCalledWith('https://radio.test/status', expect.objectContaining({ method: 'GET', headers: { Authorization: 'Bearer k' } }))
    expect(parseRadioStatus({ channelId: 'c', kind: 'band' })).toEqual({ channelId: 'c', kind: 'band', band: null })
    expect(parseRadioStatus({ channelId: 'c', kind: 'band', band: { trackSeq: 'x' } })?.band).toBeNull()
    expect(parseRadioStatus(null)).toBeNull()
  })
  it('keeps a null duration', () => {
    expect(parseRadioStatus({ band: { trackSeq: 1, elapsedMs: 5, durationMs: null, endsInMs: null } })?.band).toMatchObject({ durationMs: null, endsInMs: null, maxSongs: null })
  })
  it('lists songs once per 10 minutes', async () => {
    let t = 0
    const f = vi.fn(async () => json([{ id: 'a.mp3', title: 'A', durationMs: 1 }, { id: 'b.mp3', title: 'B', durationMs: null }, { nope: true }]))
    const r = pizzaRadioBand(env, f as never, () => t)
    expect(await r.songs()).toEqual([{ id: 'a.mp3', title: 'A', durationMs: 1 }, { id: 'b.mp3', title: 'B', durationMs: null }])
    t = 5 * 60_000
    await r.songs()
    expect(f).toHaveBeenCalledTimes(1)
    t = 11 * 60_000
    await r.songs()
    expect(f).toHaveBeenCalledTimes(2)
  })
  it('maps band-next answers to results', async () => {
    const cases: Array<[Response, string]> = [
      [json({ ok: true, queuedNext: 'a.mp3' }), 'ok'],
      [json({ error: 'stale', trackSeq: 4 }, 409), 'stale'],
      [json({ error: 'not-playing' }, 409), 'not-playing'],
      [json({ error: 'unknown song' }, 400), 'failed'],
      [json({ error: 'x' }, 500), 'failed'],
    ]
    for (const [res, want] of cases) {
      const f = vi.fn(async () => res)
      expect(await pizzaRadioBand(env, f as never).queueNext({ channelId: 'c', id: 'a.mp3', trackSeq: 3 })).toBe(want)
      expect(JSON.parse((f.mock.calls as unknown as Array<[string, { body: string }]>)[0][1].body)).toEqual({ channelId: 'c', id: 'a.mp3', trackSeq: 3 })
    }
  })
  it('never throws: a network failure is null, empty or failed, and every request has a timeout', async () => {
    const f = vi.fn(async () => {
      throw new Error('boom')
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const r = pizzaRadioBand(env, f as never)
    expect(await r.status()).toBeNull()
    expect(await r.songs()).toEqual([])
    expect(await r.queueNext({ channelId: 'c', id: 'a', trackSeq: 1 })).toBe('failed')
    expect((f.mock.calls as unknown as Array<[string, { signal?: AbortSignal }]>).every((c) => c[1].signal instanceof AbortSignal)).toBe(true)
    warn.mockRestore()
  })
})
