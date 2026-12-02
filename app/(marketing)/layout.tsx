import "./marketing.css";
import type { Metadata } from "next";
import { Fragment } from "react";
import MarketingProviders from "@/app/(marketing)/_site/MarketingProviders";
import { marketingRobots } from "@/app/lib/marketing-site";

// The marketing pages (plans/pizzadao-org-to-vercel.md, Phase 2). They stay noindex until
// NEXT_PUBLIC_MARKETING_INDEXABLE is on. The app header hides itself on these paths and each page
// renders its own marketing nav and footer. PostHog loads here only, never on the app's pages.
export const metadata: Metadata = {
  robots: marketingRobots(),
};

export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mk">
      {/* No Suspense around the page: it would turn notFound() into a blank 200 (see MarketingProviders).
          The keyed Fragment keeps a still-loading client element from suspending on this div during
          hydration (React error #418; see the root layout). */}
      <Fragment key="providers">
        <MarketingProviders>{children}</MarketingProviders>
      </Fragment>
    </div>
  );
}
