/**
 * The public treasury page (plans/artichoke-82046.md): the page, its JSON twin and the header link.
 * Everything is off by default. This file imports only types from ./registry.
 */
import { z } from 'zod'
import { parseExtraTokens, parseWallets } from '@/app/lib/treasury/config'
import type { SettingDef } from './registry'

const ENV_NOTE = 'The matching env var set to off always wins; on preview deploys only the env var counts.'

const toggle = (key: string, label: string, help: string, confirmOn: string): SettingDef<boolean> => ({
  key,
  area: 'treasury',
  label,
  help: `${help} ${ENV_NOTE}`,
  schema: z.boolean(),
  default: false,
  onReadFailure: { value: false },
  input: { type: 'bool' },
  confirm: (from, to) => (to && !from ? confirmOn : null),
})

const publicEnabled = toggle(
  'treasury.publicEnabled',
  'Show the public treasury page',
  'Off, /treasury and /api/public/treasury answer 404. On, anyone can see the balances of the listed wallets.',
  'The public treasury page and its JSON will go live with the listed wallets.',
)

const navLinkEnabled = toggle(
  'treasury.navLinkEnabled',
  'Show a treasury link in the website header',
  'Adds a "Treasury" link to the marketing header. Does nothing while the page itself is off.',
  'The website header will link to the treasury page.',
)

/** The confirmed DAO wallets (Snax, 2026-11-30). All public addresses, in checksum casing. */
export const DEFAULT_TREASURY_WALLETS = [
  'Main treasury | 0xBA5E28a2D1C8cF67Ac9E0dfc850DC8b7b21A4DE2 | ethereum,polygon | pizzadao.eth, Safe',
  'Operating Safe (Base) | 0x8A14d56bbb30f0aaCBFae81F66CC651E92e90420 | base,polygon,ethereum | Pays GPP hosts and crew',
  'Safe (Base/Polygon) | 0x6995cD5dA3710111c1d6826882a83Ed1Cc3B2467 | base,polygon,optimism',
  'Operations wallet | 0xF41a98D4F2E52aa1ccB48F0b6539e955707b8F7a | ethereum,base,polygon,optimism,arbitrum | dreadpizzaroberts.eth',
  'Payouts wallet | 0x379a982DbC95dc3B5A343d1cB7a00d9cB1383663 | ethereum,polygon | Small ETH payouts',
  'Rare Pizza Box contract | 0x4ae57798AEF4aF99eD03818f83d2d8AcA89952c7 | ethereum,optimism,polygon | NFT mint/purchase revenue',
].join('\n')

const wallets: SettingDef<string> = {
  key: 'treasury.wallets',
  area: 'treasury',
  label: 'Treasury wallets',
  help: 'One per line: Label | 0xaddress | chains | optional note. Chains: ethereum, base, polygon, optimism, arbitrum. Mixed-case addresses must have a valid checksum. An empty list makes the page answer 404.',
  schema: z
    .string()
    .trim()
    .max(4000)
    .refine((v) => parseWallets(v).errors.length === 0, 'A wallet line is invalid (label | 0xaddress | chains | note)'),
  default: DEFAULT_TREASURY_WALLETS,
  onReadFailure: { value: DEFAULT_TREASURY_WALLETS },
  input: { type: 'text', maxLength: 4000, multiline: true },
}

const extraAssets: SettingDef<string> = {
  key: 'treasury.extraAssets',
  area: 'treasury',
  label: 'Extra tokens to track',
  help: 'One per line: chain | 0xtoken. Added to the built-in list; symbol and decimals are read from the token.',
  schema: z
    .string()
    .trim()
    .max(2000)
    .refine((v) => parseExtraTokens(v).errors.length === 0, 'A token line is invalid (chain | 0xtoken)'),
  default: '',
  onReadFailure: { value: '' },
  input: { type: 'text', maxLength: 2000, multiline: true },
}

const minUsd: SettingDef<number> = {
  key: 'treasury.minUsd',
  area: 'treasury',
  label: 'Dust line (USD)',
  help: 'Priced holdings worth less than this are hidden and left out of the total. Unpriced tokens are always listed.',
  schema: z.number().int().min(0).max(1000),
  default: 1,
  onReadFailure: { value: 1 },
  input: { type: 'int', min: 0, max: 1000, unit: 'USD' },
}

const cacheMinutes: SettingDef<number> = {
  key: 'treasury.cacheMinutes',
  area: 'treasury',
  label: 'Balances cache (minutes)',
  help: 'How long a snapshot of balances and prices is reused before the chains are read again.',
  schema: z.number().int().min(5).max(1440),
  default: 30,
  onReadFailure: { value: 30 },
  input: { type: 'int', min: 5, max: 1440, unit: 'minutes' },
}

const DEFAULT_INTRO = 'What PizzaDAO holds on-chain, read live from the blockchain.'

const introText: SettingDef<string> = {
  key: 'treasury.introText',
  area: 'treasury',
  label: 'Treasury page intro',
  help: 'One short paragraph under the page title.',
  schema: z.string().trim().max(500),
  default: DEFAULT_INTRO,
  onReadFailure: { value: DEFAULT_INTRO },
  input: { type: 'text', maxLength: 500, multiline: true },
}

export const TREASURY_SETTINGS = {
  'treasury.publicEnabled': publicEnabled,
  'treasury.navLinkEnabled': navLinkEnabled,
  'treasury.wallets': wallets,
  'treasury.extraAssets': extraAssets,
  'treasury.minUsd': minUsd,
  'treasury.cacheMinutes': cacheMinutes,
  'treasury.introText': introText,
} as const satisfies Record<string, SettingDef>
