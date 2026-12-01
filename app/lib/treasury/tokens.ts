/**
 * The built-in token allowlist: only these (plus the `treasury.extraTokens` setting) are read, so spam
 * tokens never appear. Addresses are run through getAddress when the module loads.
 */
import { getAddress } from 'viem'
import type { ChainKey } from './chains'

export interface TokenDef {
  chain: ChainKey
  address: `0x${string}`
  symbol: string
  decimals: number
}

const RAW: Record<ChainKey, Array<[symbol: string, address: string, decimals: number]>> = {
  ethereum: [
    ['WETH', '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', 18],
    ['wstETH', '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', 18],
    ['stETH', '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84', 18],
    ['USDC', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 6],
    ['USDT', '0xdAC17F958D2ee523a2206206994597C13D831ec7', 6],
    ['DAI', '0x6B175474E89094C44Da98b954EedeAC495271d0F', 18],
    ['SAFE', '0x5aFE3855358E112B5647B952709E6165e1c1eEEe', 18],
    ['DOG', '0xBAac2B4491727D78D2b78815144570b9f2Fe8899', 18],
    ['LDO', '0x5A98FcBEA516Cf06857215779Fd812CA3beF1B32', 18],
    ['CRV', '0xD533a949740bb3306d119CC777fa900bA034cd52', 18],
  ],
  base: [
    ['WETH', '0x4200000000000000000000000000000000000006', 18],
    ['USDC', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 6],
  ],
  polygon: [
    ['WETH', '0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619', 18],
    ['USDC', '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', 6],
    ['USDC.e', '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174', 6],
  ],
  optimism: [
    ['WETH', '0x4200000000000000000000000000000000000006', 18],
    ['USDC', '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', 6],
    ['OP', '0x4200000000000000000000000000000000000042', 18],
  ],
  arbitrum: [
    ['WETH', '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', 18],
    ['USDC', '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 6],
    ['ARB', '0x912CE59144191C1204E64559FE8253a0e49E6548', 18],
  ],
}

export const BUILT_IN_TOKENS: TokenDef[] = (Object.keys(RAW) as ChainKey[]).flatMap((chain) =>
  RAW[chain].map(([symbol, address, decimals]) => ({ chain, address: getAddress(address.toLowerCase()), symbol, decimals })),
)

export function builtInTokens(chain: ChainKey): TokenDef[] {
  return BUILT_IN_TOKENS.filter((t) => t.chain === chain)
}
