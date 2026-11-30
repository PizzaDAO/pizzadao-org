// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { similarTo, slugify, titleSimilarity } from './dedupe'

describe('dedupe', () => {
  it('scores the same event written two ways highly and different events low', () => {
    expect(titleSimilarity('ETHGlobal Lisbon 2027', 'ETHGlobal Lisbon 2027 Hackathon')).toBeGreaterThanOrEqual(0.6)
    expect(titleSimilarity('ETHGlobal Lisbon 2027', 'Solana Colosseum')).toBeLessThan(0.2)
  })

  it('suggests similar events within a month, never itself, and ignores far-apart dates', () => {
    const t = { id: 'a', title: 'Example Onchain Build Week', startsAt: new Date('2027-02-10') }
    const others = [
      { id: 'b', title: 'Example Onchain Build Week 2027', startsAt: new Date('2027-02-12') },
      { id: 'c', title: 'Example Onchain Build Week', startsAt: new Date('2027-09-01') },
      { id: 'a', title: 'Example Onchain Build Week', startsAt: null },
      { id: 'd', title: 'Something else', startsAt: null },
    ]
    expect(similarTo(t, others).map((o) => o.id)).toEqual(['b'])
  })

  it('makes safe slugs', () => {
    expect(slugify('ETHGlobal: Lisbon 2027!')).toBe('ethglobal-lisbon-2027')
    expect(slugify('Ünïcode Hack')).toBe('unicode-hack')
    expect(slugify('!!!')).toBe('hackathon')
    expect(slugify('a'.repeat(100)).length).toBeLessThanOrEqual(60)
  })
})
