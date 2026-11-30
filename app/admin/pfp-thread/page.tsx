// app/admin/pfp-thread/page.tsx
//
// Import the X PFP thread: for each of the thread's posts, confirm which member it is and set the image
// (cropped square, tan background) as that member's PFP. One click per member, nothing is bulk-applied.
// Dread Pizza Roberts only, pinned to the role id; the API checks it again.

import type { Metadata } from "next";
import Link from "next/link";
import { getSession } from "@/app/lib/session";
import { isDreadPizzaRoberts } from "@/app/lib/mission-review-access";
import { PfpThreadAdmin } from "./PfpThreadAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Admin · PFP thread",
  description: "Set members' PFPs from the X PFP thread.",
  robots: { index: false, follow: false },
};

export default async function AdminPfpThreadPage() {
  const session = await getSession();
  const allowed = session?.discordId ? await isDreadPizzaRoberts(session.discordId) : false;

  if (!allowed) {
    return (
      <main className="min-h-screen bg-background text-foreground flex items-center justify-center p-5">
        <div className="text-center">
          <h1 className="text-2xl mb-3">Access Denied</h1>
          <p className="text-foreground/60">{session ? "The PFP thread import is for Dread Pizza Roberts." : "Please log in with Discord."}</p>
          {!session && (
            <Link href="/login?returnTo=/admin/pfp-thread" className="inline-block mt-4 underline">
              Log in
            </Link>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-background text-foreground p-5 md:p-10">
      <div className="mx-auto max-w-5xl grid gap-5">
        <header className="grid gap-2">
          <p className="overline text-tomato m-0">§ ··· Admin</p>
          <h1 className="font-[family-name:var(--font-display)] font-black text-3xl m-0">PFP thread import</h1>
          <p className="m-0 text-foreground/70">
            The 24 posts of the{" "}
            <a href="https://x.com/PizzaDAOCrew/status/1965145109126881406" className="underline" target="_blank" rel="noreferrer">
              X PFP thread
            </a>
            . Check the match, pick the square that leaves out the lettering, then Set as PFP. A member who already saved their own PFP is only replaced when you tick Replace. Setting only works on production.
          </p>
        </header>
        <PfpThreadAdmin />
      </div>
    </main>
  );
}
