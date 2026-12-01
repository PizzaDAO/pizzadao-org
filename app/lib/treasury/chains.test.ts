import { describe, expect, it } from 'vitest'
import { getAddress } from 'viem'
import { CHAIN_KEYS, CHAINS } from './chains'
import { BUILT_IN_TOKENS } from './tokens'

describe('chain registry and token allowlist', () => {
  it('every chain has an explorer, a Safe prefix, a price id and multicall3', () => {
    for (const k of CHAIN_KEYS) {
      const c = CHAINS[k]
      expect(c.explorer).toMatch(/^https:\/\//)
      expect(c.safePrefix).toBeTruthy()
      expect(c.llama).toBeTruthy()
      expect(c.nativePriceId).toBeTruthy()
      expect(c.viem.contracts?.multicall3?.address).toBeTruthy()
      expect(c.publicRpc).not.toMatch(/alchemy|key/i)
    }
  })

  it('every token address is checksummed and unique per chain', () => {
    const seen = new Set<string>()
    for (const t of BUILT_IN_TOKENS) {
      expect(getAddress(t.address)).toBe(t.address)
      const id = `${t.chain}:${t.address}`
      expect(seen.has(id)).toBe(false)
      seen.add(id)
    }
    expect(BUILT_IN_TOKENS.filter((t) => t.chain === 'ethereum').map((t) => t.symbol)).toEqual(
      expect.arrayContaining(['WETH', 'wstETH', 'stETH', 'USDC', 'USDT', 'DAI', 'SAFE', 'DOG', 'LDO', 'CRV']),
    )
  })
})
