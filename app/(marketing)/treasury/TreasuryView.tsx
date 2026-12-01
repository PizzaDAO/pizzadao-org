import SiteNav from "@/app/(marketing)/_site/components/SiteNav";
import Footer from "@/app/(marketing)/_site/components/Footer";
import type { SnapshotChain, SnapshotHolding, SnapshotWallet, TreasurySnapshot } from "@/app/lib/treasury/snapshot";

type Props = { snapshot: TreasurySnapshot | null; intro: string };

const DEFAULT_INTRO = "What PizzaDAO holds on-chain, read live from the blockchain.";

const usdFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usdFmt2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const numFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });

const amt = (a: string) => {
  const n = Number(a);
  return n > 0 && n < 0.0001 ? "<0.0001" : numFmt.format(n);
};
const usd = (n: number | null) => (n === null ? "no price" : n >= 1000 ? usdFmt.format(n) : usdFmt2.format(n));
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

function HoldingRow({ h }: { h: SnapshotHolding }) {
  return (
    <li className="flex items-baseline justify-between gap-3 text-[14px]">
      <span className="min-w-0">
        <span className="font-medium text-ink">{h.symbol}</span>{" "}
        <span className="text-ink/60">{amt(h.amount)}</span>
        {h.priceUsd !== null && <span className="hidden text-ink/45 sm:inline"> @ {usd(h.priceUsd)}</span>}
      </span>
      <span className={h.usd === null ? "text-tomato" : "tabular-nums text-ink"}>{usd(h.usd)}</span>
    </li>
  );
}

function ChainBlock({ c }: { c: SnapshotChain }) {
  if (c.holdings.length === 0 && c.hiddenDust === 0) return null;
  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink/60">
        <span className="font-semibold uppercase tracking-wide text-ink/75">{c.label}</span>
        {c.safe && (
          <a className="rounded-full border border-ink/25 px-2 py-0.5 hover:border-ink" href={c.safe.appUrl} target="_blank" rel="noopener noreferrer">
            Multisig, {c.safe.threshold} of {c.safe.owners} signers
          </a>
        )}
        <a className="underline decoration-ink/30 hover:text-tomato" href={c.explorerUrl} target="_blank" rel="noopener noreferrer">
          Explorer
        </a>
        {c.stale && <span className="rounded-full bg-tomato/10 px-2 py-0.5 text-tomato">as of {utc(c.asOf)}</span>}
        <span className="ml-auto tabular-nums text-ink/70">{usd(c.usd)}</span>
      </div>
      {c.holdings.length > 0 ? (
        <ul className="mt-2 grid gap-1.5 border-t border-ink/10 pt-2">
          {c.holdings.map((h) => (
            <HoldingRow key={`${h.symbol}:${h.token ?? "native"}`} h={h} />
          ))}
        </ul>
      ) : (
        <p className="mt-2 border-t border-ink/10 pt-2 text-[13px] text-ink/55">Below the dust line.</p>
      )}
    </div>
  );
}

function WalletCard({ w }: { w: SnapshotWallet }) {
  const safe = w.chains.find((c) => c.safe);
  return (
    <li className="rounded-2xl border border-ink/15 bg-white/60 p-4 md:p-5" data-testid="treasury-wallet">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-serif text-lg font-bold leading-snug text-ink">{w.label}</h3>
        <span className="font-serif text-xl font-bold tabular-nums text-ink">{usd(w.usd)}</span>
      </div>
      {w.note && <p className="mt-1 text-[13px] text-ink/65">{w.note}</p>}
      <p className="mt-1 break-all font-mono text-[12px] text-ink/55">
        {short(w.address)}
        {safe ? " · Safe" : ""}
      </p>
      {w.chains.map((c) => (
        <ChainBlock key={c.chain} c={c} />
      ))}
      {w.chains.every((c) => c.holdings.length === 0 && c.hiddenDust === 0) && w.unavailableChains.length === 0 && (
        <p className="mt-3 text-[13px] text-ink/55">Nothing held on the tracked assets.</p>
      )}
      {w.unavailableChains.length > 0 && (
        <p className="mt-3 text-[12.5px] text-tomato">Could not read {w.unavailableChains.join(", ")} right now.</p>
      )}
    </li>
  );
}

export default function TreasuryView({ snapshot, intro }: Props) {
  return (
    <main className="relative min-h-[100svh] bg-cream text-ink">
      <SiteNav solid />
      <section className="pt-28 md:pt-36">
        <div className="container">
          <p className="mk-overline text-tomato">§ Treasury</p>
          <h1 className="font-serif mt-3 text-4xl font-bold leading-tight md:text-6xl">PizzaDAO Treasury</h1>
          <p className="font-serif mt-4 max-w-[62ch] text-[16px] leading-relaxed text-ink/70 md:text-lg">{intro || DEFAULT_INTRO}</p>
        </div>
      </section>
      {!snapshot ? (
        <section className="pb-24 pt-10">
          <div className="container">
            <p className="rounded-2xl border border-ink/15 bg-white/60 p-5 text-[15px] text-ink/75" data-testid="treasury-unavailable">
              Balances unavailable right now. Please check back soon.
            </p>
          </div>
        </section>
      ) : (
        <>
          <section className="pt-8">
            <div className="container">
              <p className="font-serif text-5xl font-bold tabular-nums md:text-7xl" data-testid="treasury-total">
                {snapshot.totalUsd === null ? "No price data" : usdFmt.format(snapshot.totalUsd)}
              </p>
              <p className="mt-2 text-[13px] text-ink/60">
                as of {utc(snapshot.asOf)} · prices: {snapshot.priceSource}
                {snapshot.pricesStale && ` (earlier prices${snapshot.pricesAsOf ? ` from ${utc(snapshot.pricesAsOf)}` : ""}, the price service did not answer for some)`}
              </p>
              {snapshot.partial && <p className="mt-1 text-[13px] text-tomato">Some chains could not be read just now; their last known figures are marked.</p>}
              {snapshot.unpricedCount > 0 && (
                <p className="mt-1 text-[13px] text-ink/60">{snapshot.unpricedCount} holding(s) have no price and are not in the total.</p>
              )}
            </div>
          </section>
          <section className="pt-10">
            <div className="container">
              <h2 className="font-serif text-2xl font-bold md:text-3xl">By wallet</h2>
              <ul className="mt-5 grid gap-4 md:grid-cols-2">
                {snapshot.wallets.map((w) => (
                  <WalletCard key={w.address} w={w} />
                ))}
              </ul>
            </div>
          </section>
          <section className="pt-12">
            <div className="container">
              <h2 className="font-serif text-2xl font-bold md:text-3xl">By asset</h2>
              <ul className="mt-5 grid gap-2" data-testid="treasury-assets">
                {snapshot.assets.map((a) => (
                  <li key={a.symbol} className="rounded-xl border border-ink/15 bg-white/60 px-4 py-3">
                    <div className="flex items-baseline justify-between gap-3 text-[15px]">
                      <span>
                        <span className="font-medium">{a.symbol}</span> <span className="text-ink/60">{amt(a.amount)}</span>
                      </span>
                      <span className={a.usd === null ? "text-tomato" : "tabular-nums"}>{usd(a.usd)}{a.partlyUnpriced && <span className="text-tomato"> (partly unpriced)</span>}</span>
                    </div>
                    {a.parts.length > 1 && (
                      <p className="mt-0.5 text-[12.5px] text-ink/55">{a.parts.map((p) => `${amt(p.amount)} on ${p.label}`).join(" + ")}</p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </>
      )}
      <section className="pb-24 pt-12">
        <div className="container">
          <p className="max-w-[70ch] text-[12.5px] leading-relaxed text-ink/55">
            Prices: DefiLlama. Excludes NFTs, DeFi/LP positions, and off-chain funds (bank). Not shown: small Solana and NEAR balances. Read-only, updated
            about every 30 minutes. Only listed tokens are tracked.
          </p>
        </div>
      </section>
      <Footer />
    </main>
  );
}
