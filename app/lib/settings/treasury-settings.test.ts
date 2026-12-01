import { describe, expect, it } from 'vitest'
import { AREA_LABELS, SETTINGS, parseSetting } from './registry'
import { TOGGLES } from './toggles'
import { DEFAULT_TREASURY_WALLETS } from './treasury-settings'

describe('treasury settings', () => {
  it('everything is off or at its planned default', () => {
    expect(AREA_LABELS.treasury).toBe('Treasury')
    expect(SETTINGS['treasury.publicEnabled'].default).toBe(false)
    expect(SETTINGS['treasury.navLinkEnabled'].default).toBe(false)
    expect(SETTINGS['treasury.wallets'].default).toBe(DEFAULT_TREASURY_WALLETS)
    expect(SETTINGS['treasury.extraAssets'].default).toBe('')
    expect(SETTINGS['treasury.minUsd'].default).toBe(1)
    expect(SETTINGS['treasury.cacheMinutes'].default).toBe(30)
    expect(SETTINGS['treasury.introText'].default).toBe('What PizzaDAO holds on-chain, read live from the blockchain.')
    expect(TOGGLES['treasury.publicEnabled'].env).toBe('TREASURY_PUBLIC_ENABLED')
    expect(TOGGLES['treasury.navLinkEnabled'].env).toBe('TREASURY_NAV_LINK_ENABLED')
    expect(TOGGLES['treasury.publicEnabled'].legacy(undefined)).toBe(false)
    expect(TOGGLES['treasury.navLinkEnabled'].legacy(undefined)).toBe(false)
  })

  it('blocks a bad wallet line or token line on save', () => {
    expect(parseSetting('treasury.wallets', 'A | 0xnope | base').ok).toBe(false)
    expect(parseSetting('treasury.wallets', 'A | 0xBA5E28a2D1C8cF67Ac9E0dfc850DC8b7b21A4DE2 | mars').ok).toBe(false)
    expect(parseSetting('treasury.wallets', '').ok).toBe(true)
    expect(parseSetting('treasury.extraAssets', 'base | nope').ok).toBe(false)
    expect(parseSetting('treasury.minUsd', 5000).ok).toBe(false)
    expect(parseSetting('treasury.cacheMinutes', 1).ok).toBe(false)
  })
})
