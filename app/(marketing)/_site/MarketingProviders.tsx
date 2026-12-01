"use client";

import { Suspense, type ReactNode } from "react";
import { TooltipProvider } from "@/app/(marketing)/_site/components/ui/tooltip";
import { Toaster } from "@/app/(marketing)/_site/components/ui/toaster";
import ScrollToTop from "@/app/(marketing)/_site/components/ScrollToTop";
import BennyPeek from "@/app/(marketing)/_site/components/BennyPeek";
import PostHogProvider from "@/app/(marketing)/_site/lib/analytics/PostHogProvider";

/**
 * Client-side wrappers the marketing pages share (the app's own query client comes from the root layout).
 *
 * The pages themselves must not sit inside a Suspense boundary: notFound() thrown under one does not reach the
 * not-found page during prerendering, so a switched-off /treasury or /features was cached as a blank 200. Only
 * the PostHog tracker (it reads useSearchParams) gets its own boundary.
 */
export default function MarketingProviders({ children }: { children: ReactNode }) {
  return (
    <TooltipProvider>
      <Toaster />
      <Suspense fallback={null}>
        <PostHogProvider />
      </Suspense>
      <ScrollToTop />
      <BennyPeek />
      {children}
    </TooltipProvider>
  );
}
