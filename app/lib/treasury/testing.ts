/** Fakes for the treasury tests: a multicall client and a memory cache. Nothing here touches the network. */
import type { ClientFactory, MulticallClient } from './balances'
import type { ChainKey } from './chains'
import type { TreasuryCache } from './snapshot'

export interface FakeWallet {
  native?: bigint
  /** Token address (any casing) -> raw balance. */
  tokens?: Record<string, bigint>
  safe?: { threshold: number; owners: string[] }
  /** Make this wallet's native balance call fail. */
  failNative?: boolean
}

export type FakeChain = { wallets: Record<string, FakeWallet>; throws?: boolean }

export function fakeClientFactory(chains: Partial<Record<ChainKey, FakeChain>>): ClientFactory {
  return (chain) => {
    const spec = chains[chain.key]
    const client: MulticallClient = {
      async multicall({ contracts }) {
        if (!spec || spec.throws) throw new Error('rpc down')
        return (contracts as Array<{ address: string; functionName: string; args?: string[] }>).map((c) => {
          const wallet = (c.functionName === 'getEthBalance' ? c.args![0] : c.functionName === 'balanceOf' ? c.args![0] : c.address).toLowerCase()
          const w = Object.entries(spec.wallets).find(([a]) => a.toLowerCase() === wallet)?.[1]
          const fail = { status: 'failure' as const, error: new Error('reverted') }
          if (c.functionName === 'getEthBalance') return w && !w.failNative ? { status: 'success' as const, result: w.native ?? BigInt(0) } : fail
          if (c.functionName === 'balanceOf') {
            const raw = w && Object.entries(w.tokens ?? {}).find(([a]) => a.toLowerCase() === c.address.toLowerCase())?.[1]
            return { status: 'success' as const, result: raw ?? BigInt(0) }
          }
          if (c.functionName === 'getThreshold') return w?.safe ? { status: 'success' as const, result: BigInt(w.safe.threshold) } : fail
          if (c.functionName === 'getOwners') return w?.safe ? { status: 'success' as const, result: w.safe.owners } : fail
          return fail
        })
      },
    }
    return client
  }
}

export function memoryCache(): TreasuryCache & { store: Map<string, { value: unknown; ttl: number }> } {
  const store = new Map<string, { value: unknown; ttl: number }>()
  return {
    store,
    async get<T>(key: string) {
      return (store.get(key)?.value as T) ?? null
    },
    async set<T>(key: string, value: T, ttl: number) {
      store.set(key, { value: JSON.parse(JSON.stringify(value)), ttl })
    },
  }
}
