import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// A page rendered inside a <Suspense> boundary that calls notFound() does not get a 404: the error is caught by
// the boundary, the shell renders, and the response is a blank 200 (a prerendered page is cached that way). So
// no layout, and no provider a layout wraps the page in, may put a Suspense boundary around {children}.

const APP = path.resolve(__dirname, "..");

function layouts(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) return name === "node_modules" || name.startsWith(".") ? [] : layouts(p);
    return name === "layout.tsx" ? [p] : [];
  });
}

const stripComments = (src: string) => src.replace(/\{?\/\*[\s\S]*?\*\/\}?/g, "").replace(/^\s*\/\/.*$/gm, "");

/** The bodies of every <Suspense>...</Suspense> in the source. */
const suspenseBodies = (src: string) => [...stripComments(src).matchAll(/<Suspense\b[^>]*>([\s\S]*?)<\/Suspense>/g)].map((m) => m[1]);

const files = [...layouts(APP), path.join(APP, "(marketing)/_site/MarketingProviders.tsx")];

describe("no Suspense boundary around the page", () => {
  it("finds the root and marketing layouts", () => {
    const rel = files.map((f) => path.relative(APP, f));
    expect(rel).toContain("layout.tsx");
    expect(rel).toContain(path.join("(marketing)", "layout.tsx"));
  });

  it.each(files.map((f) => [path.relative(APP, f), f]))("%s", (_n, f) => {
    for (const body of suspenseBodies(readFileSync(f, "utf8"))) expect(body).not.toMatch(/\{children\}|<MarketingProviders\b/);
  });

  it("catches the old pattern", () => {
    expect(suspenseBodies('<Suspense fallback={null}><div id="main-content">{children}</div></Suspense>')[0]).toMatch(/\{children\}/);
  });
});

// Without a boundary above, a host element whose direct child is a still-loading client element suspends on itself
// during hydration; React then replays it and claims its first child as the element (#418, mismatch on
// <div id="main-content"> vs the page's <main>). A keyed Fragment between them takes the suspend instead.
describe("keyed Fragment between the layout's host element and the page", () => {
  it("root layout", () => {
    const src = stripComments(readFileSync(path.join(APP, "layout.tsx"), "utf8"));
    expect(src).toMatch(/<div id="main-content">\s*<Fragment key="page">\{children\}<\/Fragment>\s*<\/div>/);
  });

  it("marketing layout", () => {
    const src = stripComments(readFileSync(path.join(APP, "(marketing)/layout.tsx"), "utf8"));
    expect(src).toMatch(/<div className="mk">\s*<Fragment key="providers">\s*<MarketingProviders>/);
  });
});
