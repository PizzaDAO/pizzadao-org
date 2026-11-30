// app/admin/pfp-members/page.tsx
//
// Draw a mafia portrait for a member and set it as their PFP: for attendees who have no picture of their own,
// or to redraw one member's (search by name). Dread Pizza Roberts only, pinned to the role id; the API checks
// it again. Drawing spends OpenAI credit (admin cap 40 a day).

import type { Metadata } from "next";
import Link from "next/link";
import { getSession } from "@/app/lib/session";
import { isDreadPizzaRoberts } from "@/app/lib/mission-review-access";
import { PfpMembersAdmin } from "./PfpMembersAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Admin · PFP members",
  description: "Draw a portrait for a member and set it as their PFP.",
  robots: { index: false, follow: false },
};

export default async function AdminPfpMembersPage({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  const sp = await searchParams;
  const initialQuery = (Array.isArray(sp.q) ? sp.q[0] : sp.q)?.slice(0, 60) ?? "";
  const session = await getSession();
  const allowed = session?.discordId ? await isDreadPizzaRoberts(session.discordId) : false;

  if (!allowed) {
    return (
      <main className="min-h-screen bg-background text-foreground flex items-center justify-center p-5">
        <div className="text-center">
          <h1 className="text-2xl mb-3">Access Denied</h1>
          <p className="text-foreground/60">{session ? "This page is for Dread Pizza Roberts." : "Please log in with Discord."}</p>
          {!session && (
            <Link href="/login?returnTo=/admin/pfp-members" className="inline-block mt-4 underline">
              Log in
            </Link>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-background text-foreground p-5 md:p-10">
      <div className="mx-auto max-w-4xl grid gap-5">
        <header className="grid gap-2">
          <p className="overline text-tomato m-0">§ ··· Admin</p>
          <h1 className="font-[family-name:var(--font-display)] font-black text-3xl m-0">PFP members</h1>
          <p className="m-0 text-foreground/70">
            Members with no picture of their own. Filter by a call or the last N days, or search a name to redraw someone who already has one. Draw portrait spends OpenAI credit (up to 40 a day, up to 5 per member); look at it, then Set as PFP. Drawing and setting only work on production.
          </p>
        </header>
        <PfpMembersAdmin initialQuery={initialQuery} />
      </div>
    </main>
  );
}
