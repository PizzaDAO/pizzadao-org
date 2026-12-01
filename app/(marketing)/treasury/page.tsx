import { notFound } from "next/navigation";
import { pageMeta } from "@/app/(marketing)/_site/meta";
import { getTreasurySnapshot, loadTreasuryConfig } from "@/app/lib/treasury/snapshot";
import TreasuryView from "./TreasuryView";

export const runtime = "nodejs";
// Prerendered and refreshed every 10 minutes and on settings saves (see app/lib/revalidate-public.ts), the same
// pattern as /features. A 404 baked in by a switch that is off heals at the next revalidate.
export const dynamic = "force-static";
export const revalidate = 600;

export const metadata = pageMeta({
  path: "/treasury",
  title: "Treasury",
  description: "What PizzaDAO holds on-chain: balances of the DAO wallets, read live from the blockchain.",
});

export default async function Page() {
  // Off (the default), or no wallets listed, or settings that cannot be read: the page does not exist.
  const cfg = await loadTreasuryConfig().catch(() => null);
  if (!cfg?.publicEnabled || cfg.config.wallets.length === 0) notFound();
  const snapshot = await getTreasurySnapshot({ config: cfg.config }).catch(() => null);
  return <TreasuryView snapshot={snapshot} intro={cfg.introText} />;
}
