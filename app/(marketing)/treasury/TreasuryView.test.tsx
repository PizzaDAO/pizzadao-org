// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/(marketing)/_site/components/SiteNav", () => ({ default: () => null }));
vi.mock("@/app/(marketing)/_site/components/Footer", () => ({ default: () => null }));

import TreasuryView from "./TreasuryView";
import { getTreasurySnapshot } from "@/app/lib/treasury/snapshot";
import { parseWallets } from "@/app/lib/treasury/config";
import { fakeClientFactory, memoryCache } from "@/app/lib/treasury/testing";

const MAIN = "0xBA5E28a2D1C8cF67Ac9E0dfc850DC8b7b21A4DE2";
const OWNER = "0x7d2e00000000000000000000000000000000beef";

async function snapshot() {
  return getTreasurySnapshot({
    config: { wallets: parseWallets(`Main treasury | ${MAIN} | ethereum | pizzadao.eth, Safe`).items, extraTokens: [], minUsd: 1, cacheMinutes: 30 },
    clientFactory: fakeClientFactory({
      ethereum: { wallets: { [MAIN]: { native: BigInt("1000000000000000000"), safe: { threshold: 4, owners: [OWNER, OWNER, OWNER, OWNER, OWNER, OWNER, OWNER] } } } },
    }),
    fetchPrices: async () => ({ "coingecko:ethereum": 2000 }),
    cache: memoryCache(),
    now: () => Date.UTC(2026, 10, 30, 12, 0),
  });
}

describe("TreasuryView", () => {
  it("shows the total, as-of time, Safe badge and footnote, and leaks no keys, RPC URLs or signers", async () => {
    process.env.ALCHEMY_API_KEY = "SECRET-ALCHEMY-KEY-123";
    const html = renderToStaticMarkup(<TreasuryView snapshot={await snapshot()} intro="" />);
    delete process.env.ALCHEMY_API_KEY;
    expect(html).toContain("PizzaDAO Treasury");
    expect(html).toContain("$2,000");
    expect(html).toContain("2026-11-30 12:00 UTC");
    expect(html).toContain("Multisig, 4 of 7 signers");
    expect(html).toContain("Prices: DefiLlama");
    expect(html).toContain("off-chain funds (bank)");
    expect(html).toContain("small Solana and NEAR balances");
    expect(html).toContain(`app.safe.global/home?safe=eth:${MAIN}`);
    expect(html).not.toContain("SECRET-ALCHEMY-KEY-123");
    expect(html).not.toMatch(/alchemy|publicnode|\/v2\//i);
    expect(html).not.toContain(OWNER);
    expect(html).not.toContain("0x7d2e");
  });

  it("says balances are unavailable, never $0, when there is no snapshot", () => {
    const html = renderToStaticMarkup(<TreasuryView snapshot={null} intro="" />);
    expect(html).toContain("Balances unavailable right now");
    expect(html).not.toContain("$0");
  });

  it("keeps the chain header with a dust note, and prints tiny amounts as <0.0001", () => {
    const html = renderToStaticMarkup(
      <TreasuryView
        intro=""
        snapshot={{
          asOf: "2026-11-30T12:00:00.000Z", priceSource: "DefiLlama", pricesStale: true, pricesAsOf: "2026-11-30T11:00:00.000Z", totalUsd: 0, unpricedCount: 1, partial: false,
          assets: [{ symbol: "X", amount: "0.00001", usd: null, partlyUnpriced: false, parts: [] }],
          wallets: [{ label: "W", address: MAIN, note: "", usd: 0, unavailableChains: [], chains: [{ chain: "base", label: "Base", explorerUrl: "https://basescan.org/address/x", safe: null, usd: 0, holdings: [], hiddenDust: 2, stale: false, asOf: "" }] }],
        }}
      />,
    );
    expect(html).toContain("Base");
    expect(html).toContain("Below the dust line");
    expect(html).toContain("&lt;0.0001");
    expect(html).toContain("earlier prices from 2026-11-30 11:00 UTC");
  });
});
