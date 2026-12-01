import { describe, expect, it } from 'vitest'
import { getAddress } from 'viem'
import { parseExtraTokens, parseWallets } from './config'
import { DEFAULT_TREASURY_WALLETS } from '@/app/lib/settings/treasury-settings'

const MAIN = '0xBA5E28a2D1C8cF67Ac9E0dfc850DC8b7b21A4DE2'

describe('parseWallets', () => {
  it('parses good lines, checksums lowercase addresses, skips blanks and comments', () => {
    const r = parseWallets(`\n# a comment\nMain | ${MAIN.toLowerCase()} | ethereum, Polygon | the note\n\nOps | ${MAIN.replace('BA5E', 'BA5F').toLowerCase()} | base\n`)
    expect(r.errors).toEqual([])
    expect(r.items).toEqual([
      { label: 'Main', address: MAIN, chains: ['ethereum', 'polygon'], note: 'the note' },
      { label: 'Ops', address: getAddress(MAIN.replace('BA5E', 'BA5F').toLowerCase()), chains: ['base'], note: '' },
    ])
  })

  it('rejects a bad checksum, an unknown chain, a wrong shape and duplicates', () => {
    const wrongCase = MAIN.replace('BA5E', 'ba5E')
    expect(parseWallets(`A | ${wrongCase} | ethereum`).errors[0]).toMatch(/line 1.*valid address/)
    expect(parseWallets(`A | ${MAIN} | solana`).errors[0]).toMatch(/unknown chain "solana"/)
    expect(parseWallets(`A | ${MAIN}`).errors[0]).toMatch(/use Label/)
    expect(parseWallets(`A | ${MAIN} | `).errors[0]).toMatch(/at least one chain/)
    expect(parseWallets(`A | 0x123 | base`).errors[0]).toMatch(/valid address/)
    const dup = parseWallets(`A | ${MAIN} | base\nB | ${MAIN.toLowerCase()} | base`)
    expect(dup.items).toHaveLength(1)
    expect(dup.errors[0]).toMatch(/line 2.*twice/)
  })

  it('the code default is six valid wallets in checksum casing, with no duplicate chains', () => {
    const r = parseWallets(DEFAULT_TREASURY_WALLETS)
    expect(r.errors).toEqual([])
    expect(r.items.map((w) => w.address)).toEqual([
      '0xBA5E28a2D1C8cF67Ac9E0dfc850DC8b7b21A4DE2',
      '0x8A14d56bbb30f0aaCBFae81F66CC651E92e90420',
      '0x6995cD5dA3710111c1d6826882a83Ed1Cc3B2467',
      '0xF41a98D4F2E52aa1ccB48F0b6539e955707b8F7a',
      '0x379a982DbC95dc3B5A343d1cB7a00d9cB1383663',
      '0x4ae57798AEF4aF99eD03818f83d2d8AcA89952c7',
    ])
    for (const w of r.items) expect(getAddress(w.address)).toBe(w.address)
    expect(r.items.map((w) => w.label)).toEqual([
      'Main treasury',
      'Operating Safe (Base)',
      'Safe (Base/Polygon)',
      'Operations wallet',
      'Payouts wallet',
      'Rare Pizza Box contract',
    ])
  })
})

describe('parseExtraTokens', () => {
  it('parses, rejects bad lines and duplicates', () => {
    const t = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
    const r = parseExtraTokens(`ethereum | ${t}\nbase | ${t.toLowerCase()}\nethereum | ${t}\nmars | ${t}\nbase`)
    expect(r.items).toEqual([
      { chain: 'ethereum', address: t },
      { chain: 'base', address: t },
    ])
    expect(r.errors).toHaveLength(3)
  })
})
