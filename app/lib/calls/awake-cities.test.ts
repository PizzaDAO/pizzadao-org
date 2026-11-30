// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/lib/db', () => ({ prisma: {} }))

import { cityKeyFromPartyName, fetchCityTimezones, inWindow, localHourIn, mergeTimezones, pickAwakeCities, resetCityTimezoneCache } from './awake-cities'
import { pickRandomCity } from './live-announce'

beforeEach(() => resetCityTimezoneCache())

describe('cityKeyFromPartyName', () => {
  it('lowercases and trims the city part', () => {
    expect(cityKeyFromPartyName('Global Pizza Party  Lisbon ')).toBe('lisbon')
    expect(cityKeyFromPartyName('Global Pizza Party - New York')).toBe('new york')
    expect(cityKeyFromPartyName('Some other party')).toBeNull()
    expect(cityKeyFromPartyName('Global Pizza Party')).toBeNull()
  })
})

describe('window and local hour', () => {
  it('uses [from, to) and wraps past midnight', () => {
    expect(inWindow(9, 9, 22)).toBe(true)
    expect(inWindow(22, 9, 22)).toBe(false)
    expect(inWindow(8, 9, 22)).toBe(false)
    expect(inWindow(23, 20, 2)).toBe(true)
    expect(inWindow(1, 20, 2)).toBe(true)
    expect(inWindow(5, 20, 2)).toBe(false)
    expect(inWindow(5, 5, 5)).toBe(false)
  })
  it('follows daylight saving time: a Sunday 13:00 New York call', () => {
    const summer = new Date('2026-07-12T17:00:00Z') // 13:00 EDT
    const winter = new Date('2026-12-13T18:00:00Z') // 13:00 EST
    expect(localHourIn('America/New_York', summer)).toBe(13)
    expect(localHourIn('America/New_York', winter)).toBe(13)
    expect(localHourIn('Europe/Berlin', winter)).toBe(19)
    expect(localHourIn('Asia/Tokyo', winter)).toBe(3)
    expect(localHourIn('Not/AZone', winter)).toBeNull()
  })
})

describe('pickAwakeCities', () => {
  const tz = new Map([
    ['berlin', 'Europe/Berlin'],
    ['lisbon', 'Europe/Lisbon'],
    ['denver', 'America/Denver'],
    ['tokyo', 'Asia/Tokyo'],
    ['sydney', 'Australia/Sydney'],
  ])
  const now = new Date('2026-12-13T18:00:00Z') // Sunday 13:00 ET
  const base = { pool: [...tz.keys(), 'nowhere'], tzByKey: tz, now, fromHour: 9, toHour: 22, count: 10, recent: [], fixed: [], pickOne: pickRandomCity, random: () => 0 }
  it('gives Europe and the Americas, not Asia, and skips an unknown time zone', () => {
    expect(pickAwakeCities(base).sort()).toEqual(['berlin', 'denver', 'lisbon'])
  })
  it('caps the count, never repeats a city or a fixed group, and avoids recent picks', () => {
    expect(pickAwakeCities({ ...base, count: 2 })).toHaveLength(2)
    expect(pickAwakeCities({ ...base, fixed: ['berlin'] }).sort()).toEqual(['denver', 'lisbon'])
    expect(pickAwakeCities({ ...base, count: 1, recent: ['berlin', 'denver'] })).toEqual(['lisbon'])
  })
  it('returns nothing when nobody is awake', () => {
    expect(pickAwakeCities({ ...base, now: new Date('2026-12-13T03:00:00Z'), pool: ['berlin', 'lisbon'] })).toEqual([])
  })
})

describe('mergeTimezones and fetchCityTimezones', () => {
  it('lets the setting win and ignores bad lines', () => {
    const m = mergeTimezones(new Map([['a', 'Europe/Berlin']]), 'a = Asia/Tokyo\nb = Nope/Zone\nnonsense')
    expect(m.get('a')).toBe('Asia/Tokyo')
    expect(m.has('b')).toBe(false)
  })
  const res = (body: unknown, ok = true) => ({ ok, json: async () => body }) as unknown as Response
  it('reads the public list, caches it, and fails to an empty map', async () => {
    const f = vi.fn(async () => res({ events: [{ name: 'Global Pizza Party Lisbon', timezone: 'Europe/Lisbon' }, { name: 'Global Pizza Party Bad', timezone: 'No/Zone' }, { name: 'x', timezone: 'Europe/Berlin' }] }))
    const m = await fetchCityTimezones({}, f as unknown as typeof fetch, 1000)
    expect([...m]).toEqual([['lisbon', 'Europe/Lisbon']])
    await fetchCityTimezones({}, f as unknown as typeof fetch, 2000)
    expect(f).toHaveBeenCalledTimes(1)
    expect(String((f.mock.calls[0] as unknown[])[0])).toBe('https://api.rsv.pizza/api/gpp/events?limit=2000')
    resetCityTimezoneCache()
    expect((await fetchCityTimezones({}, (async () => res({}, false)) as unknown as typeof fetch)).size).toBe(0)
    expect((await fetchCityTimezones({}, (async () => res({ nope: 1 })) as unknown as typeof fetch)).size).toBe(0)
    expect((await fetchCityTimezones({}, (async () => { throw new Error('boom') }) as unknown as typeof fetch)).size).toBe(0)
  })
})
