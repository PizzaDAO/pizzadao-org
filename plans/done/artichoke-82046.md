# artichoke-82046: public treasury page on pizzadao.org

Source: community call 2026-11-29, action item T1 (19:24). Enzo said: "we should probably build a treasury page on pizzadao.org that just shows our balances". It would replace the manual "treasury update" segment on calls.

## Goal

Add a public page, `pizzadao.org/treasury`, that shows what the DAO holds right now:

- the total in USD;
- each wallet, with its chains and its tokens;
- each asset, added up across all wallets.

Every figure comes from on-chain reads with an "as of" time. The page is cheap to serve (cached), and it is OFF by default. While it is off, `/treasury` returns 404.

A small JSON twin at `GET /api/public/treasury` sits behind the same switch. Metalhead or the call agenda can read it later for the treasury update.

## What exists today (found in the repo and next to it)

- There are no treasury, multisig or Safe addresses anywhere in pizzadao-org: not in code, settings, env names or docs. The only hex addresses are:
  - the POAP contract (`app/lib/poap.ts`);
  - about 180 Global Pizza Party event contracts (`data/gpp-contracts.json`);
  - the Rare Pizzas Box NFT contract (in `plans/done/*`).
- The repo does link to a treasury: `https://treasury.pizzadao.xyz`, in mission text and in tests in `app/lib/discord-markup.test.ts`. That URL 301-redirects to `tinyurl.com/4a4vwbcm`, which leads to a **Zapper bundle** of six addresses. That bundle is today's public "treasury view". The addresses below come from it.
- In `rsv-pizza` (a sibling repo), `backend/src/lib/invoicePdf.ts` uses `0xF41a…8F7a` / `dreadpizzaroberts.eth` as the Rare Pizzas, LLC payment address. rsv-pizza also has a USDC payout hot wallet on Base. Its address comes from `USDC_PAYOUT_WALLET_PRIVATE_KEY`, so it is not in the code.
- Infrastructure we can reuse:
  - `viem` (already a dependency);
  - `ALCHEMY_API_KEY` (used by `app/lib/nft.ts`; the chain URLs are in `app/lib/nft-config.ts`);
  - `BASE_RPC_URL`;
  - the Vercel KV cache (`app/api/lib/cache.ts`: `cacheGet` / `cacheSet`);
  - the settings registry with toggles (`app/lib/settings/registry.ts`, `toggles.ts`);
  - the "page is a 404 until switched on" pattern (`app/(marketing)/features/page.tsx`, `features.publicEnabled`, `/api/public/features-nav`);
  - `app/lib/revalidate-public.ts`, which revalidates a page when its settings are saved.

## Addresses found: Snax, please confirm which are DAO treasury

I checked each address read-only on 2026-11-29: `eth_getCode`, plus Safe `getThreshold()` / `getOwners()` through public RPCs, ENS through ensdata, and token lists from Blockscout. All figures are approximate.

| # | Address | What it is | Chains with funds (approx.) | Proposed |
|---|---|---|---|---|
| 1 | `0xBA5E28a2D1C8cF67Ac9E0dfc850DC8b7b21A4DE2` | **`pizzadao.eth` resolves here.** A Safe: 4-of-7 on Ethereum; on Polygon a separate 2-of-3 Safe at the same address. | Ethereum: about 18.83 wstETH (about $39k), 4.2M DOG (about $1.4k), 9,240 SAFE (about $730), 118 DAI, 0.07 WETH, LDO, CRV, stETH, 0.22 ETH. Polygon: 2,525 POL, 25 USDC.e | **Main treasury** (include) |
| 2 | `0x8a14d56BBB30f0aacBfAe81F66CC651E92E90420` | A Safe, 2-of-4, on Ethereum, Base and Polygon. The owners include dreadpizzaroberts.eth. | Base: 311.87 USDC, 0.02 ETH. Polygon: 16.5 POL | Operating Safe? (include if yes) |
| 3 | `0x6995cD5DA3710111c1D6826882A83ED1cc3b2467` | A Safe, 4-of-7, on Base, Optimism and Polygon. The signer set differs from #1, but 2 signers overlap. | About 2.5 USDC, 1 POL (dust) | Unknown purpose: what is it? |
| 4 | `0xF41a98D4F2E52aa1ccB48F0b6539e955707b8F7a` | `dreadpizzaroberts.eth`. An EOA, with an EIP-7702 delegation on Ethereum and Base. rsv-pizza uses it as the Rare Pizzas, LLC invoice address. | Base: 3.84 ETH. Ethereum: 0.21 ETH. Polygon: 0.93 POL | **Ask:** DAO money or a person/LLC wallet? |
| 5 | `0x379a982dBc95Dc3b5a343D1CB7A00D9cB1383663` | An EOA. It is a signer on Safe #1 (both chains). | Ethereum: 0.18 ETH, Polygon: 0.5 POL | Signer wallet: exclude? |
| 6 | `0x4ae57798AEF4aF99eD03818f83d2d8AcA89952c7` | The **Rare Pizzas Box NFT contract** (Ethereum). | Ethereum: 0.24 ETH held by the contract (mint proceeds?). There are also stray balances at the same address on Optimism (0.08 ETH) and Polygon (11.6 POL), where no contract exists. | Ask: show it as "contract balance (withdrawable)", or leave it out? |
| 7 | `0x21b8fb0ee9dd34fd2b4b6a9fef56acbe43cc238a` | The Zapper bundle's `id` (whoever created the bundle). | Empty everywhere | Not a treasury: exclude |
| 8 | rsv-pizza USDC payout hot wallet (address not in code) | It pays host reimbursements on Base. | Unknown | Ask: include it as "payout float"? Send the address if yes |

These are not treasury and are never shown: the POAP contract, the GPP event contracts, and the USDC/WETH token contracts.

## Decisions (recommended defaults; Snax can override)

1. **Data source: RPC reads of an allowlist, not an indexer.** For each chain, one viem `multicall` (Multicall3) reads the native balance (`getEthBalance`) and `balanceOf` for every allowlisted token, for every wallet on that chain.
   - It uses Alchemy RPC (`https://{net}.g.alchemy.com/v2/${ALCHEMY_API_KEY}`), with a public RPC as fallback.
   - It is deterministic, shows no spam tokens (Blockscout listed 21 spam tokens on #4, some claiming trillions of "USDC"), and needs no new vendor or key.
   - Chains: **Ethereum, Base, Polygon, Optimism, Arbitrum**. These are where the wallets above have activity; Arbitrum is dust today.
2. **Prices: DefiLlama** (`https://coins.llama.fi/prices/current/{chain:token,...}`). It is free and needs no key. It covers wstETH, stETH, DOG, SAFE and POL, which Alchemy Prices may not.
   - A token with no price (or a price older than 24h, per the response's `timestamp`) still shows its amount. It shows "no price", is left out of the USD total, and the page says so.
   - Stablecoins are not hard-coded to $1. We use the reported price, so a depeg shows.
3. **Token allowlist in code**, with an "extra tokens" setting to add more.
   - Ethereum: ETH, WETH, wstETH, stETH, USDC, USDT, DAI, SAFE, DOG, LDO, CRV.
   - Base: ETH, WETH, USDC.
   - Polygon: POL, WETH, USDC, USDC.e.
   - Optimism: ETH, WETH, USDC, OP.
   - Arbitrum: ETH, WETH, USDC, ARB.
   - Extra tokens are read with `symbol()` and `decimals()` on-chain and cached.
   - NFTs, LP and DeFi positions (Aave, Uniswap and so on) are **out of scope** for v1. The page footnote says so. wstETH and stETH are plain tokens, so they count.
4. **Safes and EOAs are handled the same way** (they are just addresses).
   - For Safes, the card adds a badge: "Multisig, 4 of 7 signers", read with `getThreshold()` and `getOwners().length` in the same multicall. It also adds a link to `app.safe.global/home?safe=<chain>:<address>`.
   - Signer addresses are never shown.
   - The Safe Transaction Service API is not used: it now needs an API key and does not cover EOAs.
5. **Caching.**
   - The page is `force-static` with `revalidate = 600`, the same ISR pattern as `/features`.
   - The snapshot builder writes KV `treasury:snapshot:v1:<configHash>` with TTL = `treasury.cacheMinutes` (default 30). It also always writes `treasury:lastgood:v1`, with no TTL.
   - If a chain or price call fails, that chain shows its last-good figures, marked "as of <time>". If nothing has ever succeeded, the page says "Balances unavailable right now" rather than showing $0.
   - Every outbound call has an 8 s timeout, and the whole build has a 20 s budget. Saving a `treasury.*` setting revalidates `/treasury`.
6. **No cron and no history table in v1.** Phase 2, optional: a daily `/api/cron/treasury` writes a `TreasurySnapshot` row so the page and the call agenda can show "change since last call". That needs a migration and one more cron line, so it waits for Snax to ask.
7. **Wallet list is a setting with code defaults.** After Snax confirms, the confirmed wallets become the code default, so previews work without saved rows (the addresses are public anyway). The setting can still add, relabel or remove wallets. If the list is empty, the page returns 404 even while it is switched on.

## What is shown

The total is the sum of priced holdings above the dust line, across all listed wallets.

- **Header:** "PizzaDAO Treasury", the total USD, "as of HH:MM UTC", and the intro text (setting).
- **By wallet:** one card per wallet, showing:
  - the label and an optional note (for example "Main treasury, Safe");
  - the short address with copy and explorer links (Etherscan, Basescan, Polygonscan, Optimistic Etherscan, Arbiscan);
  - the Safe badge, plus a Safe app link;
  - the wallet's USD subtotal;
  - per-chain rows of token, amount, price and USD.
- **By asset:** the same token summed across wallets and chains (for example "USDC: 311.87 on Base + 25 on Polygon"), sorted by USD.
- Holdings under the dust line (`treasury.minUsd`, default $1) are hidden. Unpriced tokens are always listed, flagged "no price".
- **Footnote:**
  - "Prices: DefiLlama."
  - "Excludes NFTs, DeFi/LP positions, and off-chain funds (bank, Rare Pizzas, LLC)."
  - "Read-only, updated about every 30 minutes."
- **JSON** (`/api/public/treasury`): the same snapshot (wallets, holdings, totals, `asOf`, `priceSource`, stale flags), with `Cache-Control: public, s-maxage=600`.

## What must stay private (never on the page or in the JSON)

- `ALCHEMY_API_KEY` and any RPC URLs that contain keys. All fetches run server-side only; the client gets rendered HTML and JSON.
- Safe signer addresses and owner lists. Only the "N of M" count is shown.
- Anything from payments: payment requests, payees, payee fingerprints, receipts, reimbursement amounts, the treasury role ids. This page does not read those tables at all.
- Transaction history (who was paid, and when). It is not in v1. If it is ever added, it needs its own review, because it reveals payees.
- Wallets Snax does not confirm: personal or signer EOAs (#4 and #5 until confirmed), and the payout hot wallet unless he says yes.
- No per-viewer data. The page is identical for everyone and is cached.

## Settings (new area `treasury`; everything off or empty by default)

| Key | Type | Default | Notes |
|---|---|---|---|
| `treasury.publicEnabled` | bool toggle (`TOGGLES`, env `TREASURY_PUBLIC_ENABLED`) | off | Off means `/treasury` and `/api/public/treasury` return 404. If the settings can't be read, it counts as off. On previews only the env var counts. |
| `treasury.navLinkEnabled` | bool toggle (env `TREASURY_NAV_LINK_ENABLED`) | off | Adds "Treasury" to the marketing header. Does nothing while the page is off. |
| `treasury.wallets` | multiline text, one per line: `Label \| 0xaddress \| ethereum,base,polygon \| optional note` | the confirmed list (empty until Snax confirms) | A line that fails validation (checksum, unknown chain) blocks the save. |
| `treasury.extraTokens` | multiline text: `chain \| 0xtoken` | empty | Added to the built-in allowlist. |
| `treasury.minUsd` | int 0–1000 | 1 | Dust line. |
| `treasury.cacheMinutes` | int 5–1440 | 30 | Snapshot TTL. |
| `treasury.introText` | text (max 500) | "What PizzaDAO holds on-chain, read live from the blockchain." | |

Add `treasury` to `SettingArea` and `AREA_LABELS` ("Treasury"). Add a `pageForSetting` mapping for `treasury.` → `/treasury`.

## Files to change or add

- `app/lib/settings/treasury-settings.ts` (new): the settings above, using the same style as `features-settings.ts`.
- `app/lib/settings/registry.ts`: add the `treasury` area and label, and spread `TREASURY_SETTINGS`.
- `app/lib/settings/toggles.ts`: add the two toggles.
- `app/lib/revalidate-public.ts`: add `treasury: '/treasury'` and the `treasury.` prefix.
- `app/lib/treasury/chains.ts` (new): chain registry (viem chain, Alchemy network slug, public RPC fallback, explorer base, Safe app prefix, DefiLlama chain name, native symbol and its DefiLlama id).
- `app/lib/treasury/tokens.ts` (new): the built-in allowlist (address, symbol, decimals per chain).
- `app/lib/treasury/config.ts` (new): parse and validate `treasury.wallets` and `treasury.extraTokens` (with `getAddress` checksum); config hash.
- `app/lib/treasury/balances.ts` (new): a per-chain multicall builder and reader (native, ERC-20, Safe threshold and owner count). An injectable client makes it testable.
- `app/lib/treasury/prices.ts` (new): a DefiLlama batch fetch (with a cap on ids per request), a staleness check, and an injectable fetch.
- `app/lib/treasury/snapshot.ts` (new): combines balances and prices into totals by wallet and asset, filters dust, merges last-good data, and handles the KV read and write. Exports `getTreasurySnapshot()`.
- `app/(marketing)/treasury/page.tsx` and `TreasuryView.tsx` (new): the page. Use the marketing site's components and typography. Mobile-first: cards stack, and tables collapse to rows.
- `app/(marketing)/treasury/page.test.tsx` (new).
- `app/api/public/treasury/route.ts` (new) and its test.
- `app/api/public/features-nav/route.ts`, or a sibling `treasury-nav`, plus `app/(marketing)/_site/components/SiteNav.tsx`: the optional header link, using the same fetch-a-flag pattern as the features link.
- `app/lib/treasury/*.test.ts` (new).
- Optional: mention `/treasury` in the `calls.hostChecklist` help text. Do not change the checklist default; Snax edits his checklist in Settings.

## Implementation steps

1. Add the settings file, registry area and toggles. Run the registry tests (the key-name regex, the "no secret-like names" check, and defaults that pass their schema).
2. Add the chain registry and token allowlist. Unit-test that every address is checksummed and every chain has an explorer and a price id.
3. Add the config parser and its tests (good lines, bad checksum, unknown chain, duplicates, blank lines).
4. Build the balances reader: one `multicall({ allowFailure: true })` per chain. A failed sub-call becomes "unknown", never 0. Test it with a fake client.
5. Build the prices module: batch, handle a missing price, a stale price and a timeout. Test it with fake fetch.
6. Build the snapshot: combine, total, dust, last-good fallback, KV. Test totals, an unpriced token kept out of the total, a failing chain falling back to last-good, and "never $0 when everything failed".
7. Build the page and view: 404 when off, when the wallet list is empty, or when settings fail. Then the header, wallet cards and asset table. Add `pageMeta` (title "Treasury", description).
8. Add the JSON route behind the same switch.
9. Add the nav link behind its toggle.
10. After Snax confirms, set the confirmed wallets as the `treasury.wallets` default. The registry test locks that default.

## Alternatives considered

- **Keep the Zapper bundle link (or a redirect from `/treasury`).** No build, and it is already public. But it is a third-party UI with spam tokens, the bundle itself can't be edited (it is a tinyurl), it has no branding, and it can't feed Metalhead. A link to it can stay as a "full detail" footnote if Snax wants.
- **Alchemy Portfolio API (`/assets/tokens/by-address`, with prices).** Balances and prices in one call, but:
  - each request takes at most 2 addresses and 5 networks;
  - it returns every spam token, so we'd still need the allowlist;
  - it puts the balance and the price on one vendor.
  It is a good fit for an admin-only "unlisted tokens worth over $X found" hint later.
- **Safe Transaction Service balances.** It needs an API key (since 2025), covers Safes only, and adds a vendor.
- **DeBank or Zapper APIs.** Paid keys, and they include DeFi positions. That is overkill for v1.
- **A client-side wagmi read.** It would expose RPC usage and be slow on mobile. Server-side with a cache is better.

## Risks

- **Wrong wallet listed.** Showing a personal wallet as DAO money is the main reputational risk. Mitigations: the page is off by default, the wallet list comes from Snax's confirmation, and the defaults are locked by a test.
- **Price gaps or outages.** DefiLlama can be down, or have no price for a long-tail token. Unpriced tokens are flagged and kept out of the total, and last-good data is reused. The page never shows a fake $0.
- **RPC limits.** About 5 multicalls every 30 minutes is trivial on Alchemy. The public fallbacks may rate-limit, but that is acceptable as a fallback only.
- **Missed holdings.** A new token sent to the treasury is invisible until it is allowlisted. The footnote says the page shows "tracked assets", and the extra-tokens setting fixes it. A phase 2 admin hint can surface unknown tokens.
- **Safe on multiple chains.** The same address can be a different Safe per chain (#1 is 4-of-7 on Ethereum and 2-of-3 on Polygon), so the badge is per chain.
- **Phishing.** A public treasury attracts address-poisoning spam. We only show and link the exact configured addresses, and never transaction history.

## How to verify

- **Tests** (capped, per the global rules):
  - While working: `npx vitest run --changed origin/main --maxWorkers=3`.
  - Before merging: `npx vitest run --maxWorkers=3` and `npx tsc --noEmit`.
  - Coverage: the config parser, the multicall assembly (fake client), the price merge, the snapshot totals and fallbacks, page 404 when off or empty, the JSON route switch, and the registry defaults and toggle tests.
- **Local:** run `TREASURY_PUBLIC_ENABLED=1 npm run dev`, open `/treasury`, and check the totals against the table above and against Etherscan/Basescan for one or two tokens. Check at 375 px width.
- **Vercel preview:**
  - Deploy with `vercel-deploy` (preview). With no env, `/treasury` must return 404 and the header must not change.
  - Then redeploy the preview with `TREASURY_PUBLIC_ENABLED=1`, set as a preview-scoped env var for that deploy (never production). Check that:
    - the page renders, and the "as of" time and price source show;
    - the Safe badges read "4 of 7" (#1 on Ethereum) and "2 of 4" (#2);
    - no signer addresses appear in the HTML or the JSON (grep the response for `0x7d2e` and `0x8284`);
    - `/api/public/treasury` matches the page;
    - the response headers show caching, and a second load is served from cache.
  - Nothing on the preview posts or writes anywhere except KV.
- **Production:** after merging, the page stays off. Snax reviews the numbers on the preview, then flips `treasury.publicEnabled` in Settings, and the nav link later if he wants it.

## Open questions for Snax

1. Which of addresses #1–#8 are DAO treasury, and what labels should they have? My guess: #1 "Main treasury (pizzadao.eth)" and #2 "Operating Safe". #3–#6 and #8 need your call.
2. Should Rare Pizzas, LLC funds (#4) appear as a separate "LLC" section, or not at all?
3. Do you want a link to the Zapper bundle as "full detail", or should `treasury.pizzadao.xyz` be repointed to `pizzadao.org/treasury` once this is live? Repointing needs a DNS/redirect change via `~/Code/namecheap` only.
4. Phase 2: do you want the daily snapshot and "change since last call" (one migration and one cron)?

## Snax's decisions (2026-11-29)
- Which addresses count: asked the "finance" Claude session (offline; message queued). Build waits on its answer.

## Snax's decisions (2026-11-30, confirmed by the finance session's books)

Include all six EVM addresses as the code-default `treasury.wallets` (labels from the finance books):

| Label | Address | Chains | Note |
|---|---|---|---|
| Main treasury | 0xBA5E28a2D1C8cF67Ac9E0dfc850DC8b7b21A4DE2 | ethereum,polygon | pizzadao.eth, Safe |
| Operating Safe (Base) | 0x8a14d56BBB30f0aacBfAe81F66CC651E92E90420 | base,polygon,ethereum | Pays GPP hosts and crew |
| Safe (Base/Polygon) | 0x6995cD5DA3710111c1D6826882A83ED1cc3b2467 | base,polygon,optimism | |
| Operations wallet | 0xF41a98D4F2E52aa1ccB48F0b6539e955707b8F7a | ethereum,base,polygon,optimism,arbitrum | dreadpizzaroberts.eth |
| Payouts wallet | 0x379a982dBc95Dc3b5a343D1CB7A00D9cB1383663 | ethereum,polygon | Small ETH payouts |
| Rare Pizza Box contract | 0x4ae57798AEF4aF99eD03818f83d2d8AcA89952c7 | ethereum,optimism,polygon | NFT mint/purchase revenue |

- The 0x379a wallet is a DAO wallet that also signs Safe #1. Showing it is fine. The rule "never show signer lists" still holds: the page never prints Safe owner lists.
- Non-EVM accounts (Solana Cp2SFHqbKb98Gao3YS1CqCAtMxyMD8uKCmg4esoYtV1G, pizzadao.near) are skipped in v1. The footnote says: "Not shown: small Solana and NEAR balances."
- The rsv-pizza payout hot wallet is excluded; the finance books don't track it.
- Footnote wording: replace "off-chain funds (bank, Rare Pizzas, LLC)" with "off-chain funds (bank)", because the LLC's on-chain wallets are shown.

## Implementation notes
- The extra-tokens setting is named `treasury.extraAssets` (the registry test bans key names containing "token").
- `/treasury` revalidates every 600 s, so the marketing static-pages test now expects 600 for this page.
