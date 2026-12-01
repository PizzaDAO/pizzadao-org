/**
 * Parses the two treasury list settings and hashes them for the cache key. Pure.
 *
 *   treasury.wallets      one per line: Label | 0xaddress | ethereum,base | optional note
 *   treasury.extraTokens  one per line: chain | 0xtoken
 *
 * A mixed-case address must carry a valid checksum (an all-lowercase one is accepted and checksummed).
 * No Node-only imports: the settings registry (which imports this) can end up in client bundles.
 */
import { getAddress, isAddress } from 'viem'
import { CHAIN_KEYS, isChainKey, type ChainKey } from './chains'

export interface WalletConfig {
  label: string
  address: `0x${string}`
  chains: ChainKey[]
  note: string
}

export interface ExtraToken {
  chain: ChainKey
  address: `0x${string}`
}

export interface ParseResult<T> {
  items: T[]
  /** One message per bad line ("line 2: ..."). A non-empty list blocks a save. */
  errors: string[]
}

export const MAX_WALLETS = 20
export const MAX_EXTRA_TOKENS = 30

function lines(text: string): Array<{ no: number; parts: string[] }> {
  return text
    .split(/\r?\n/)
    .map((raw, i) => ({ no: i + 1, raw: raw.trim() }))
    .filter((l) => l.raw !== '' && !l.raw.startsWith('#'))
    .map((l) => ({ no: l.no, parts: l.raw.split('|').map((p) => p.trim()) }))
}

function checksummed(raw: string): `0x${string}` | null {
  if (!isAddress(raw, { strict: true })) return null
  return getAddress(raw)
}

export function parseWallets(text: string): ParseResult<WalletConfig> {
  const items: WalletConfig[] = []
  const errors: string[] = []
  const seen = new Set<string>()
  for (const { no, parts } of lines(text)) {
    if (parts.length < 3 || parts.length > 4) {
      errors.push(`line ${no}: use Label | 0xaddress | chains | optional note`)
      continue
    }
    const [label, rawAddress, rawChains, note = ''] = parts
    if (!label || label.length > 60) {
      errors.push(`line ${no}: the label must be 1 to 60 characters`)
      continue
    }
    if (note.length > 120) {
      errors.push(`line ${no}: the note must be 120 characters or fewer`)
      continue
    }
    const address = checksummed(rawAddress)
    if (!address) {
      errors.push(`line ${no}: "${rawAddress}" is not a valid address (or its checksum casing is wrong)`)
      continue
    }
    const chains: ChainKey[] = []
    let bad = false
    for (const c of rawChains.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)) {
      if (!isChainKey(c)) {
        errors.push(`line ${no}: unknown chain "${c}" (use ${CHAIN_KEYS.join(', ')})`)
        bad = true
        break
      }
      if (!chains.includes(c)) chains.push(c)
    }
    if (bad) continue
    if (chains.length === 0) {
      errors.push(`line ${no}: list at least one chain`)
      continue
    }
    if (seen.has(address)) {
      errors.push(`line ${no}: ${address} is listed twice`)
      continue
    }
    seen.add(address)
    items.push({ label, address, chains, note })
  }
  if (items.length > MAX_WALLETS) errors.push(`at most ${MAX_WALLETS} wallets`)
  return { items, errors }
}

export function parseExtraTokens(text: string): ParseResult<ExtraToken> {
  const items: ExtraToken[] = []
  const errors: string[] = []
  const seen = new Set<string>()
  for (const { no, parts } of lines(text)) {
    if (parts.length !== 2) {
      errors.push(`line ${no}: use chain | 0xtoken`)
      continue
    }
    const chain = parts[0].toLowerCase()
    if (!isChainKey(chain)) {
      errors.push(`line ${no}: unknown chain "${parts[0]}" (use ${CHAIN_KEYS.join(', ')})`)
      continue
    }
    const address = checksummed(parts[1])
    if (!address) {
      errors.push(`line ${no}: "${parts[1]}" is not a valid address (or its checksum casing is wrong)`)
      continue
    }
    const id = `${chain}:${address}`
    if (seen.has(id)) {
      errors.push(`line ${no}: ${id} is listed twice`)
      continue
    }
    seen.add(id)
    items.push({ chain, address })
  }
  if (items.length > MAX_EXTRA_TOKENS) errors.push(`at most ${MAX_EXTRA_TOKENS} extra tokens`)
  return { items, errors }
}

export interface TreasuryConfig {
  wallets: WalletConfig[]
  extraTokens: ExtraToken[]
  minUsd: number
  cacheMinutes: number
}
