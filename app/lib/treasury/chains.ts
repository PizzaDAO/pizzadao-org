/**
 * The chains the public treasury page reads (plans/artichoke-82046.md). Pure data: no secrets here.
 * The Alchemy URL is built server-side in balances.ts from ALCHEMY_API_KEY and never leaves it.
 */
import { arbitrum, base, mainnet, optimism, polygon, type Chain } from 'viem/chains'

export const CHAIN_KEYS = ['ethereum', 'base', 'polygon', 'optimism', 'arbitrum'] as const
export type ChainKey = (typeof CHAIN_KEYS)[number]

export interface ChainDef {
  key: ChainKey
  label: string
  viem: Chain
  /** Alchemy network slug: https://{slug}.g.alchemy.com/v2/<key>. */
  alchemy: string
  /** Keyless public RPC, used when Alchemy is not configured or fails. */
  publicRpc: string
  explorer: string
  /** Prefix of a Safe app link: app.safe.global/home?safe=<prefix>:<address>. */
  safePrefix: string
  /** DefiLlama chain name for `chain:address` price ids. */
  llama: string
  nativeSymbol: string
  /** DefiLlama id of the native coin. */
  nativePriceId: string
}

export const CHAINS: Record<ChainKey, ChainDef> = {
  ethereum: {
    key: 'ethereum',
    label: 'Ethereum',
    viem: mainnet,
    alchemy: 'eth-mainnet',
    publicRpc: 'https://ethereum-rpc.publicnode.com',
    explorer: 'https://etherscan.io',
    safePrefix: 'eth',
    llama: 'ethereum',
    nativeSymbol: 'ETH',
    nativePriceId: 'coingecko:ethereum',
  },
  base: {
    key: 'base',
    label: 'Base',
    viem: base,
    alchemy: 'base-mainnet',
    publicRpc: 'https://base-rpc.publicnode.com',
    explorer: 'https://basescan.org',
    safePrefix: 'base',
    llama: 'base',
    nativeSymbol: 'ETH',
    nativePriceId: 'coingecko:ethereum',
  },
  polygon: {
    key: 'polygon',
    label: 'Polygon',
    viem: polygon,
    alchemy: 'polygon-mainnet',
    publicRpc: 'https://polygon-bor-rpc.publicnode.com',
    explorer: 'https://polygonscan.com',
    safePrefix: 'matic',
    llama: 'polygon',
    nativeSymbol: 'POL',
    nativePriceId: 'coingecko:polygon-ecosystem-token',
  },
  optimism: {
    key: 'optimism',
    label: 'Optimism',
    viem: optimism,
    alchemy: 'opt-mainnet',
    publicRpc: 'https://optimism-rpc.publicnode.com',
    explorer: 'https://optimistic.etherscan.io',
    safePrefix: 'oeth',
    llama: 'optimism',
    nativeSymbol: 'ETH',
    nativePriceId: 'coingecko:ethereum',
  },
  arbitrum: {
    key: 'arbitrum',
    label: 'Arbitrum',
    viem: arbitrum,
    alchemy: 'arb-mainnet',
    publicRpc: 'https://arbitrum-one-rpc.publicnode.com',
    explorer: 'https://arbiscan.io',
    safePrefix: 'arb1',
    llama: 'arbitrum',
    nativeSymbol: 'ETH',
    nativePriceId: 'coingecko:ethereum',
  },
}

export function isChainKey(v: string): v is ChainKey {
  return (CHAIN_KEYS as readonly string[]).includes(v)
}
