import { describe, expect, it } from 'vitest'
import { readChain, readTokenMeta, type MulticallClient } from './balances'
import { CHAINS } from './chains'
import { builtInTokens } from './tokens'
import { fakeClientFactory } from './testing'

const W1 = '0xBA5E28a2D1C8cF67Ac9E0dfc850DC8b7b21A4DE2' as const
const W2 = '0x8A14d56bbb30f0aaCBFae81F66CC651E92e90420' as const
const USDC = builtInTokens('base').find((t) => t.symbol === 'USDC')!

describe('readChain', () => {
  it('builds one multicall for all wallets and reads native, tokens and Safe counts', async () => {
    const calls: unknown[][] = []
    const inner = fakeClientFactory({
      base: {
        wallets: {
          [W1]: { native: BigInt('20000000000000000'), tokens: { [USDC.address]: BigInt(311_870_000) }, safe: { threshold: 2, owners: ['0xaaa', '0xbbb', '0xccc'] } },
          [W2]: { native: BigInt(0) },
        },
      },
    })(CHAINS.base)
    const client: MulticallClient = { multicall: async (a) => (calls.push([...a.contracts]), inner.multicall(a)) }
    const out = await readChain(client, CHAINS.base, [W1, W2], builtInTokens('base'))
    expect(calls).toHaveLength(1)
    expect(out[0].complete).toBe(true)
    expect(out[0].holdings).toEqual([
      { symbol: 'ETH', token: null, decimals: 18, raw: '20000000000000000' },
      { symbol: 'USDC', token: USDC.address, decimals: 6, raw: '311870000' },
    ])
    expect(out[0].safe).toEqual({ threshold: 2, owners: 3 })
    expect(out[1].holdings).toEqual([])
    expect(out[1].safe).toBeNull()
    // Owner addresses are never kept.
    expect(JSON.stringify(out)).not.toContain('0xaaa')
  })

  it('marks a wallet incomplete when a balance call fails (unknown, never 0)', async () => {
    const client = fakeClientFactory({ base: { wallets: { [W1]: { failNative: true, tokens: { [USDC.address]: BigInt(5) } } } } })(CHAINS.base)
    const [r] = await readChain(client, CHAINS.base, [W1], builtInTokens('base'))
    expect(r.complete).toBe(false)
  })

  it('lets a whole-chain failure propagate', async () => {
    const client = fakeClientFactory({ base: { wallets: {}, throws: true } })(CHAINS.base)
    await expect(readChain(client, CHAINS.base, [W1], builtInTokens('base'))).rejects.toThrow('rpc down')
  })
})

describe('readTokenMeta', () => {
  it('reads symbol and decimals and drops tokens that do not answer', async () => {
    const A = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as const
    const B = '0xdAC17F958D2ee523a2206206994597C13D831ec7' as const
    const client: MulticallClient = {
      multicall: async () => [
        { status: 'success', result: 'FOO' },
        { status: 'success', result: 8 },
        { status: 'failure', error: new Error('x') },
        { status: 'success', result: 6 },
      ],
    }
    const m = await readTokenMeta(client, [A, B])
    expect([...m.entries()]).toEqual([[A, { symbol: 'FOO', decimals: 8 }]])
  })
})
