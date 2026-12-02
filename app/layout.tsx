import type { Metadata } from "next";
import { Fragment, Suspense } from "react";
import localFont from "next/font/local";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { pickMessages, ROOT_NAMESPACES } from "@/app/lib/i18n/route-namespaces";
import "./globals.css";
import { Providers } from "./providers";
import CornerLinks from "@/app/ui/CornerLinks";
import SiteHeader from "@/app/ui/SiteHeader";
import NavTracker from "@/app/ui/NavTracker";
import { XConnectNotice } from "@/app/ui/XConnectNotice";
import { MagicLoginLandedNotice } from "@/app/ui/MagicLoginLandedNotice";
import { GlobalBallotPreparer } from "@/app/proposals/_components/GlobalBallotPreparer";
import { speedInsightsEnabled } from "@/app/lib/marketing-site";
import { SITE_URL } from "@/app/lib/site-url";

// Fonts are self-hosted (app/fonts, latin subset; licenses alongside) so the
// build never has to fetch from Google Fonts.

// Body / UI sans — matches pizzadao.org marketing site. Asap (variable wght).
const asapSans = localFont({
  variable: "--font-sans-asap",
  src: [{ path: "./fonts/Asap-latin-variable.woff2", weight: "400 700", style: "normal" }],
  display: "swap",
});

// Display / headings — Asap Condensed.
const asapDisplay = localFont({
  variable: "--font-display-asap-condensed",
  src: [
    { path: "./fonts/AsapCondensed-500-latin.woff2", weight: "500", style: "normal" },
    { path: "./fonts/AsapCondensed-600-latin.woff2", weight: "600", style: "normal" },
    { path: "./fonts/AsapCondensed-700-latin.woff2", weight: "700", style: "normal" },
    { path: "./fonts/AsapCondensed-800-latin.woff2", weight: "800", style: "normal" },
  ],
  display: "swap",
});

// anchovy-28942: Rock Salt — handwritten editorial accent. Used by the
// `.handwritten` utility in globals.css and the restyled NameStep margin
// annotations. Single weight, swap display so we never block render.
const rockSalt = localFont({
  variable: "--font-handwritten-rock-salt",
  src: [{ path: "./fonts/RockSalt-400-latin.woff2", weight: "400", style: "normal" }],
  display: "swap",
  preload: false, // decorative accent: fetched when first used, not on every page load
});

// Kept for `font-mono` consumers (app/tech/projects/[slug]/page.tsx).
const geistMono = localFont({
  variable: "--font-geist-mono",
  src: [{ path: "./fonts/GeistMono-latin-variable.woff2", weight: "100 900", style: "normal" }],
  display: "swap",
  preload: false, // only the tech project pages use it
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "PizzaDAO",
    template: "%s · PizzaDAO",
  },
  description: "The world's largest pizza co-op.",
  openGraph: {
    siteName: "PizzaDAO",
    type: "website",
    // Default share card for every page that doesn't set its own (the marketing pages set theirs in pageMeta).
    images: [{ url: "/marketing/assets/hero-crowd.jpg", width: 1920, height: 1080, alt: "PizzaDAO" }],
  },
  twitter: { card: "summary_large_image" },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Resolved by app/lib/i18n/request.ts (cookie → Accept-Language → default).
  const locale = await getLocale();
  // Only the root chrome's namespaces; route segments add theirs with <RouteMessages> (see route-namespaces.ts).
  // Server code reads the full catalog.
  const messages = pickMessages(await getMessages(), ROOT_NAMESPACES);

  return (
    <html lang={locale} suppressHydrationWarning>
      <body
        className={`${asapSans.variable} ${asapDisplay.variable} ${rockSalt.variable} ${geistMono.variable} antialiased`}
      >
        <NextIntlClientProvider locale={locale} messages={messages}>
          <Providers>
            <NavTracker />
            <XConnectNotice />
            <MagicLoginLandedNotice />
            <GlobalBallotPreparer />
            <Suspense fallback={null}><SiteHeader /></Suspense>
            {/* No Suspense around the page: notFound() thrown under one cannot set the status, so a missing page
                came back as a blank 200 (and a prerendered one was cached that way).
                The keyed Fragment is load-bearing: the page arrives as a lazy RSC element, and if its client chunk
                is still loading when hydration reaches this div, React 19.2 suspends on the div itself, then
                replays it and tries to claim the div's first child (<main>) as the div: hydration error #418.
                Under a Fragment the suspend and replay happen on the Fragment fiber, which claims no DOM node. */}
            <div id="main-content">
              <Fragment key="page">{children}</Fragment>
            </div>
          </Providers>
        </NextIntlClientProvider>
        {/* Suggestion + GitHub links - Fixed Bottom Right */}
        <CornerLinks />
        {speedInsightsEnabled() && <SpeedInsights />}
      </body>
    </html>
  );
}

