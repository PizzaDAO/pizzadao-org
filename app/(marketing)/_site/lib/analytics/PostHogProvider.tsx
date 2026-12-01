"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  captureAttribution,
  initPostHog,
  setActive,
  trackPageView,
} from "./posthog";

/**
 * Mounts PostHog and tracks client-side route changes as $pageview events. Rendered only by the
 * marketing layout, so the app's own pages never load it.
 *
 * It renders nothing and takes no children: useSearchParams needs a Suspense boundary, and that boundary must
 * wrap only this tracker, never the page. A page inside a Suspense boundary that calls notFound() is rendered
 * as an empty 200 instead of a 404 (see MarketingProviders).
 */
const PostHogProvider = () => {
  const pathname = usePathname() || "/";
  const search = useSearchParams()?.toString() ?? "";

  // Init once on mount.
  useEffect(() => {
    initPostHog();
    setActive(true);
    captureAttribution();
    // Leaving the marketing layout (soft navigation into the app) stops all capturing.
    return () => setActive(false);
  }, []);

  // Capture pageview on every route change.
  useEffect(() => {
    trackPageView(pathname, search ? `?${search}` : "");
  }, [pathname, search]);

  return null;
};

export default PostHogProvider;
