/**
 * Reads balances for the listed wallets, one viem multicall (Multicall3) per chain: the native balance,
 * balanceOf for every tracked token and, for Safes, getThreshold() and the owner COUNT. Server-side only:
 * the Alchemy URL holds ALCHEMY_API_KEY, so it is built here and never returned. Owner addresses are never
 * kept: only their number leaves getOwners().
 *
 * The client is injectable (tests pass a fake). A failed balance call is "unknown", never 0: the whole
 * wallet-on-chain read is then marked incomplete so the snapshot can fall back to its last good figures.
 */
import { createPublicClient, erc20Abi, fallback, http, parseAbi } from 'viem'
import type { ChainDef } from './chains'
import type { TokenDef } from './tokens'

export const RPC_TIMEOUT_MS = 3_500

type CallResult = { status: 'success'; result: unknown } | { status: 'failure'; error: unknown }

export interface MulticallClient {
  multicall(args: { contracts: readonly unknown[]; allowFailure: true }): Promise<CallResult[]>
}

export type ClientFactory = (chain: ChainDef) => MulticallClient

const multicall3Abi = parseAbi(['function getEthBalance(address addr) view returns (uint256 balance)'])
const safeAbi = parseAbi(['function getThreshold() view returns (uint256)', 'function getOwners() view returns (address[])'])

/** The real client: Alchemy first when ALCHEMY_API_KEY is set, then the keyless public RPC. */
export const defaultClientFactory: ClientFactory = (chain) => {
  const key = process.env.ALCHEMY_API_KEY
  const opts = { timeout: RPC_TIMEOUT_MS, retryCount: 0 }
  const transports = [
    ...(key ? [http(`https://${chain.alchemy}.g.alchemy.com/v2/${key}`, opts)] : []),
    http(chain.publicRpc, opts),
  ]
  return createPublicClient({ chain: chain.viem, transport: fallback(transports) }) as unknown as MulticallClient
}

export interface RawHolding {
  symbol: string
  /** null for the chain's native coin. */
  token: `0x${string}` | null
  decimals: number
  /** The raw integer balance, as a decimal string (JSON/KV safe). */
  raw: string
}

export interface WalletChainData {
  wallet: `0x${string}`
  chain: ChainDef['key']
  /** Set only when the address answered like a Safe on this chain. */
  safe: { threshold: number; owners: number } | null
  holdings: RawHolding[]
  /** False when any balance call failed: the holdings are not trustworthy. */
  complete: boolean
}

export async function readChain(
  client: MulticallClient,
  chain: ChainDef,
  wallets: ReadonlyArray<`0x${string}`>,
  tokens: ReadonlyArray<TokenDef>,
): Promise<WalletChainData[]> {
  const multicall3 = chain.viem.contracts?.multicall3?.address
  if (!multicall3) throw new Error(`no multicall3 on ${chain.key}`)
  const contracts: unknown[] = []
  for (const wallet of wallets) {
    contracts.push({ address: multicall3, abi: multicall3Abi, functionName: 'getEthBalance', args: [wallet] })
    for (const t of tokens) contracts.push({ address: t.address, abi: erc20Abi, functionName: 'balanceOf', args: [wallet] })
    contracts.push({ address: wallet, abi: safeAbi, functionName: 'getThreshold' })
    contracts.push({ address: wallet, abi: safeAbi, functionName: 'getOwners' })
  }
  const results = await client.multicall({ contracts, allowFailure: true })
  if (results.length !== contracts.length) throw new Error('multicall returned an unexpected number of results')
  const per = tokens.length + 3
  return wallets.map((wallet, w) => {
    const slice = results.slice(w * per, (w + 1) * per)
    const holdings: RawHolding[] = []
    let complete = true
    const take = (r: CallResult, symbol: string, token: `0x${string}` | null, decimals: number) => {
      if (r.status !== 'success' || typeof r.result !== 'bigint') {
        complete = false
        return
      }
      if (r.result > BigInt(0)) holdings.push({ symbol, token, decimals, raw: r.result.toString() })
    }
    take(slice[0], chain.nativeSymbol, null, 18)
    tokens.forEach((t, i) => take(slice[1 + i], t.symbol, t.address, t.decimals))
    const thr = slice[tokens.length + 1]
    const owners = slice[tokens.length + 2]
    const safe =
      thr.status === 'success' && owners.status === 'success' && typeof thr.result === 'bigint' && Array.isArray(owners.result) && thr.result > BigInt(0)
        ? { threshold: Number(thr.result), owners: owners.result.length }
        : null
    return { wallet, chain: chain.key, safe, holdings, complete }
  })
}

/** symbol() and decimals() for tokens added through the extra-tokens setting. A token that does not answer is left out. */
export async function readTokenMeta(
  client: MulticallClient,
  addresses: ReadonlyArray<`0x${string}`>,
): Promise<Map<`0x${string}`, { symbol: string; decimals: number }>> {
  const out = new Map<`0x${string}`, { symbol: string; decimals: number }>()
  if (addresses.length === 0) return out
  const contracts = addresses.flatMap((address) => [
    { address, abi: erc20Abi, functionName: 'symbol' },
    { address, abi: erc20Abi, functionName: 'decimals' },
  ])
  const results = await client.multicall({ contracts, allowFailure: true })
  addresses.forEach((address, i) => {
    const s = results[i * 2]
    const d = results[i * 2 + 1]
    if (s?.status === 'success' && d?.status === 'success' && typeof s.result === 'string' && typeof d.result === 'number') {
      out.set(address, { symbol: s.result.slice(0, 12), decimals: d.result })
    }
  })
  return out
}
