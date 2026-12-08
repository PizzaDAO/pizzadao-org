// app/lib/rate-limit.ts
// Per-IP rate limiting for public / cost-bearing API routes.
//
// Backend selection:
//   - Upstash Redis (via @upstash/ratelimit) when KV_REST_API_URL and
//     KV_REST_API_TOKEN are set. These are the same env vars @vercel/kv uses
//     in app/api/lib/cache.ts, so no new configuration is needed in prod.
//   - Otherwise a best-effort in-memory fixed-window limiter. This is only
//     per-instance (each serverless instance / cold start has its own counters),
//     so it is a speed bump for local dev and preview, not a hard guarantee.
//
// If Redis errors at runtime we fail OPEN (allow the request) and log, so an
// Upstash outage can never take the site down.
//
// Usage in a route:
//   const limited = await enforceRateLimit(req, "suggestions")
//   if (limited) return limited
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { createHash } from "crypto";
import { NextResponse } from "next/server";

export interface RateLimitRule {
  /** Max requests allowed per window. */
  limit: number;
  /** Window length in seconds. */
  windowSec: number;
}

/** Named limits. Keep these generous: many members share NAT'd IPs at events. */
export const RATE_LIMITS = {
  suggestions: { limit: 5, windowSec: 10 * 60 },
  "suggestions-upload": { limit: 10, windowSec: 10 * 60 },
  "spotlight-upload": { limit: 10, windowSec: 10 * 60 },
  "memes-upload": { limit: 10, windowSec: 10 * 60 },
  "city-autocomplete": { limit: 60, windowSec: 60 },
  "city-region": { limit: 20, windowSec: 60 },
  "city-timezone": { limit: 20, windowSec: 60 },
  namegen: { limit: 30, windowSec: 60 },
  "activation": { limit: 30, windowSec: 60 },
  "trivia-command": { limit: 10, windowSec: 60 },
  "magic-login": { limit: 5, windowSec: 15 * 60 },
  // Polled every 3 s by a "check your DMs" tab for up to ~11 min (about 220 calls).
  "magic-login-status": { limit: 300, windowSec: 15 * 60 },
  "vote-anonymous": { limit: 60, windowSec: 10 * 60 },
  // Per member (keyed by Discord id, not IP): plans/mission-verification.md §6.3.
  // Daily job post verification: per member; each check reads up to ~300 Discord messages.
  // Per member (keyed by Discord id): Start crew call button; each press can write to Discord.
  "crew-call-start": { limit: 3, windowSec: 10 * 60 },
  "jobs-verify": { limit: 3, windowSec: 60 },
  "missions-check": { limit: 1, windowSec: 30 },
  "missions-check-daily": { limit: 30, windowSec: 24 * 60 * 60 },
  "missions-command": { limit: 1, windowSec: 60 },
  // /vouch, /level, /profile: per member.
  "member-command": { limit: 10, windowSec: 60 },
  // /bounty (list, claim, mine, giveup): per member.
  "bounty-command": { limit: 10, windowSec: 60 },
  // /task (list, claim, mine, drop): per member.
  "task-command": { limit: 10, windowSec: 60 },
  // Hackathon teams (interest, create, join, leave, accept): per member, the web and Discord together.
  "hackathon-team": { limit: 20, windowSec: 60 },
  // /task add (writes a crew task): per member, on top of task-command.
  "task-add": { limit: 5, windowSec: 10 * 60 },
  // Member claims: per session, on top of the checks inside each route.
  "auto-claim": { limit: 10, windowSec: 10 * 60 },
  "claim-member": { limit: 5, windowSec: 15 * 60 },
  // /metalhead (spoken call updates and their controls): per member.
  "metalhead-command": { limit: 10, windowSec: 60 },
  // Admin voice samples for the spoken call updates (each one is a paid text-to-speech call).
  "updates-sample": { limit: 12, windowSec: 10 * 60 },
  // /progress posts publicly: one per channel per 2 minutes.
  "progress-command": { limit: 1, windowSec: 120 },
  "missions-submit": { limit: 10, windowSec: 60 * 60 },
  "missions-bulk-review": { limit: 20, windowSec: 60 * 60 },
  // Manual mission approvals from a member profile (a reviewer, per Discord id).
  "missions-manual-approve": { limit: 30, windowSec: 60 * 60 },
  "referral-search": { limit: 60, windowSec: 60 },
  // /join?lane= remembering a lane card pick (plans/lane-cards-mission-onboarding.md).
  "lane-intent": { limit: 30, windowSec: 60 },
  // Lane guide writes (pin, tick a step): they sit in front of a member lookup, so keep them cheap to refuse.
  "lane-pin": { limit: 30, windowSec: 60 },
  "lane-progress": { limit: 60, windowSec: 60 },
  "vouch-request": { limit: 20, windowSec: 10 * 60 },
  // Disavow list (plans/disavow-list.md). The real nomination cap is the DB check.
  "disavow-nominate": { limit: 5, windowSec: 60 * 60 },
  "disavow-vote": { limit: 60, windowSec: 10 * 60 },
  "disavow-detail": { limit: 60, windowSec: 60 },
  "disavow-check": { limit: 120, windowSec: 60 },
  "mafia-name-claim": { limit: 30, windowSec: 10 * 60 },
  // AI finale portrait (plans/mafia-name-port.md). The global cap is overridden
  // from MAFIA_PORTRAIT_DAILY_CAP in the route and is checked fail-closed.
  "mafia-portrait-member": { limit: 5, windowSec: 24 * 60 * 60 },
  "mafia-portrait-global": { limit: 300, windowSec: 24 * 60 * 60 },
  // Public /get-your-mafia-name (Phase 3), keyed by IP: no session, so the
  // 3-per-IP portrait cap stands in for the member cap. Claims are cheap rows.
  "mafia-portrait-ip": { limit: 5, windowSec: 24 * 60 * 60 },
  // Sub-cap for ALL anonymous draws (override: MAFIA_PORTRAIT_PUBLIC_DAILY_CAP),
  // so a public flood cannot eat the members' share of the global cap.
  "mafia-portrait-public": { limit: 100, windowSec: 24 * 60 * 60 },
  // Admin "draw a portrait for a member" (/admin/pfp-members): its own sub-cap, so it is not charged to the
  // member's 5/day and cannot eat the whole global cap.
  "mafia-portrait-admin": { limit: 40, windowSec: 24 * 60 * 60 },
  "mafia-name-claim-public": { limit: 40, windowSec: 24 * 60 * 60 },
  // Call Slices claims, per member (Discord id). "Claim all" counts as one request.
  "slices-claim": { limit: 30, windowSec: 10 * 60 },
  // Pizza Passport check-ins: per IP and per member (Discord id).
  "passport-checkin-ip": { limit: 30, windowSec: 10 * 60 },
  "passport-checkin": { limit: 20, windowSec: 60 * 60 },
  // Payment requests (plans/host-fast-track.md), per member.
  "payments-create": { limit: 5, windowSec: 60 * 60 },
  "payments-upload": { limit: 20, windowSec: 60 * 60 },
  // Proposals: creating is per member;
  // the secret vote endpoint has no session, so it is throttled per IP (the IP is hashed in the limiter and never stored).
  "proposals-create": { limit: 5, windowSec: 60 * 60 },
  "proposals-vote": { limit: 60, windowSec: 10 * 60 },
  "proposals-member-search": { limit: 60, windowSec: 10 * 60 },
  // Follow-up action links (Telegram buttons): per token and per IP; possession of the link is the authority.
  "followup-link-token": { limit: 10, windowSec: 60 },
  "followup-link-ip": { limit: 30, windowSec: 60 },
  // Typed replies to follow-ups forwarded by trusted services: per source and sender.
  "followup-inbound": { limit: 20, windowSec: 60 },
  // rsv.pizza name-tag lookups: one shared key, so this is only a global backstop; rsv.pizza enforces the
  // per-user and per-event budgets (settings there) before calling.
  "nametag-members": { limit: 120, windowSec: 60 },
  // "Check again" on the profile: per member.
  "telegram-check": { limit: 3, windowSec: 10 * 60 },
  // Host-match card actions and the confirm page: per member.
  "telegram-host-match": { limit: 3, windowSec: 10 * 60 },
  // The confirm page POST has its own bucket, so asking for DMs cannot starve confirming.
  "telegram-host-match-confirm": { limit: 5, windowSec: 10 * 60 },
  // "Sign in with Telegram" on /login (plans/calzone-93434.md): starting a request, and the 3-second poll, per IP.
  "telegram-signin-start": { limit: 5, windowSec: 10 * 60 },
  "telegram-signin-status": { limit: 300, windowSec: 15 * 60 },
  // Starting a "link with the Telegram app" code: per member.
  "telegram-link-start": { limit: 5, windowSec: 10 * 60 },
  // PFP composer: saving a composite and uploading a base picture, per member.
  "pfp-compose": { limit: 20, windowSec: 10 * 60 },
  "pfp-upload": { limit: 10, windowSec: 10 * 60 },
  "pfp-restyle": { limit: 6, windowSec: 10 * 60 },
  // Public PFP download (the composed image is public anyway): per IP. The ready DM is at most one per member per 10 minutes.
  "pfp-download": { limit: 30, windowSec: 10 * 60 },
  // HEAD (does the member have a saved PFP?) has its own, looser bucket so the dashboard check never hides the button.
  "pfp-download-check": { limit: 300, windowSec: 10 * 60 },
  "pfp-ready-dm": { limit: 1, windowSec: 10 * 60 },
  // Capo image review votes, per member.
  "image-review-vote": { limit: 60, windowSec: 60 },
  // Daily PEP on the website (shares cooldowns with /collect): per IP and per member.
  "collect-income": { limit: 20, windowSec: 10 * 60 },
  "collect-income-status": { limit: 60, windowSec: 10 * 60 },
  // Live call Q&A and poll votes, per member.
  "live-vote": { limit: 40, windowSec: 60 },
  // The marketing pages' public forms (newsletter, contact/partners), per IP.
  "marketing-newsletter": { limit: 10, windowSec: 10 * 60 },
  "marketing-contact": { limit: 5, windowSec: 10 * 60 },
  // Newsletter confirm (signed link), per IP. Unsubscribe has no IP limit: the HMAC is the gate.
  "newsletter-confirm": { limit: 20, windowSec: 10 * 60 },
  // Trivia (plans/done/trivia.md): practice and daily answer checks, per IP and per member; reads and reports per IP.
  "trivia-practice": { limit: 30, windowSec: 60 },
  "trivia-daily": { limit: 30, windowSec: 60 },
  "trivia-read": { limit: 120, windowSec: 60 },
  "trivia-report": { limit: 5, windowSec: 10 * 60 },
  // Question suggestions: a burst guard per IP and per member. The real cap (5 per member per day) is in the database.
  "trivia-suggest": { limit: 10, windowSec: 10 * 60 },
  // Wallet ownership verification: nonce requests, per member (Discord id).
  "wallet-nonce": { limit: 20, windowSec: 10 * 60 },
  // Wallet signature verification attempts, per member.
  "wallet-verify": { limit: 10, windowSec: 10 * 60 },
  // Proof of Pizza code API (server to server, one shared key): every call per IP before the key is checked,
  // wrong-key attempts per IP, and a global backstop on lookups.
  "pop-lookup": { limit: 60, windowSec: 60 },
  "pop-auth-fail": { limit: 10, windowSec: 10 * 60 },
  "pop-lookup-global": { limit: 300, windowSec: 60 },
} as const satisfies Record<string, RateLimitRule>;

export type RateLimitName = keyof typeof RATE_LIMITS;

export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  /** Epoch ms when the current window resets. */
  reset: number;
}

/**
 * Client IP from the proxy headers. On Vercel, x-forwarded-for is set by the
 * platform (client-supplied values are overwritten), so its first value is the
 * real client IP.
 */
export function getClientIp(headers: Headers): string {
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  return "unknown";
}

/**
 * Rate-limit identity of a client: IPv4 as is, IPv6 reduced to its /64 (one
 * subscriber typically owns a whole /64, so per-address keys are free to rotate).
 */
export function rateLimitIp(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip; // IPv4, "unknown", IPv4-mapped
  const bare = ip.split("%")[0]!.toLowerCase();
  const [head, tail] = bare.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = bare.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  if (groups.length !== 8) return ip;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** Hash the IP so raw addresses never land in Redis keys. */
function ipKey(ip: string): string {
  // RATE_LIMIT_IP_SALT (a server secret) keeps the hash from being reversed by trying every address; it matters most for
  // the secret vote endpoint, whose throttle keys must not let anyone with a Redis dump recover who voted from where.
  return createHash("sha256").update(`rl:${process.env.RATE_LIMIT_IP_SALT ?? ""}:${ip}`).digest("hex").slice(0, 32);
}

export function isUpstashConfigured(): boolean {
  return !!(process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN);
}

// ---------------------------------------------------------------------------
// In-memory fallback (best effort, per instance)
// ---------------------------------------------------------------------------

const memoryStore = new Map<string, { count: number; resetAt: number }>();
const MEMORY_MAX_KEYS = 10_000;

function pruneMemoryStore(now: number) {
  for (const [k, v] of memoryStore) {
    if (v.resetAt <= now) memoryStore.delete(k);
  }
  // Still too big (e.g. under a spray of unique IPs): drop oldest entries.
  if (memoryStore.size > MEMORY_MAX_KEYS) {
    const excess = memoryStore.size - MEMORY_MAX_KEYS;
    let i = 0;
    for (const k of memoryStore.keys()) {
      if (i++ >= excess) break;
      memoryStore.delete(k);
    }
  }
}

export function memoryLimit(key: string, rule: RateLimitRule, now = Date.now()): RateLimitResult {
  if (memoryStore.size > MEMORY_MAX_KEYS) pruneMemoryStore(now);

  let entry = memoryStore.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + rule.windowSec * 1000 };
    memoryStore.set(key, entry);
  }
  entry.count += 1;
  return {
    success: entry.count <= rule.limit,
    limit: rule.limit,
    remaining: Math.max(0, rule.limit - entry.count),
    reset: entry.resetAt,
  };
}

/** Test helper: clear the in-memory counters. */
export function __resetMemoryRateLimits() {
  memoryStore.clear();
  upstashLimiters.clear();
}

// ---------------------------------------------------------------------------
// Upstash backend
// ---------------------------------------------------------------------------

const upstashLimiters = new Map<string, Ratelimit>();

function getUpstashLimiter(name: string, rule: RateLimitRule): Ratelimit {
  const cacheKey = `${name}:${rule.limit}:${rule.windowSec}`;
  let limiter = upstashLimiters.get(cacheKey);
  if (!limiter) {
    limiter = new Ratelimit({
      redis: new Redis({
        url: process.env.KV_REST_API_URL!,
        token: process.env.KV_REST_API_TOKEN!,
      }),
      limiter: Ratelimit.slidingWindow(rule.limit, `${rule.windowSec} s`),
      prefix: `ratelimit:${name}`,
      analytics: false,
    });
    upstashLimiters.set(cacheKey, limiter);
  }
  return limiter;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Check (and consume) one request against the named limit for this client IP. */
export async function checkRateLimit(
  req: Request,
  name: RateLimitName,
  rule: RateLimitRule = RATE_LIMITS[name],
): Promise<RateLimitResult> {
  const id = ipKey(rateLimitIp(getClientIp(req.headers)));

  if (isUpstashConfigured()) {
    try {
      const r = await getUpstashLimiter(name, rule).limit(id);
      return { success: r.success, limit: r.limit, remaining: r.remaining, reset: r.reset };
    } catch (e) {
      // Fail open: never block real users because Redis is unavailable.
      console.error(`[rate-limit] Upstash error for ${name}, allowing request:`, e);
      return { success: true, limit: rule.limit, remaining: rule.limit, reset: Date.now() };
    }
  }

  return memoryLimit(`${name}:${id}`, rule);
}

/**
 * Check (and consume) one request against the named limit for an arbitrary
 * key, e.g. a Discord id for per-member limits. The key is hashed like IPs.
 * `failClosed` denies the request when Redis errors (cost caps), instead of
 * the default fail-open.
 */
export async function checkKeyedRateLimit(
  name: RateLimitName,
  key: string,
  rule: RateLimitRule = RATE_LIMITS[name],
  opts: { failClosed?: boolean } = {},
): Promise<RateLimitResult> {
  const id = ipKey(`key:${key}`);
  if (isUpstashConfigured()) {
    try {
      const r = await getUpstashLimiter(name, rule).limit(id);
      return { success: r.success, limit: r.limit, remaining: r.remaining, reset: r.reset };
    } catch (e) {
      if (opts.failClosed) {
        console.error(`[rate-limit] Upstash error for ${name}, denying request:`, e);
        return { success: false, limit: rule.limit, remaining: 0, reset: Date.now() + 60_000 };
      }
      console.error(`[rate-limit] Upstash error for ${name}, allowing request:`, e);
      return { success: true, limit: rule.limit, remaining: rule.limit, reset: Date.now() };
    }
  }
  return memoryLimit(`${name}:${id}`, rule);
}

/** Build the standard 429 response with Retry-After. */
export function rateLimitResponse(result: RateLimitResult, now = Date.now()): NextResponse {
  const retryAfter = Math.max(1, Math.ceil((result.reset - now) / 1000));
  return NextResponse.json(
    {
      error: "Too many requests. Please slow down and try again shortly.",
      code: "RATE_LIMITED",
      status: "rate_limited", // MagicLoginFlow keys its error copy off `status`
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfter),
        "X-RateLimit-Limit": String(result.limit),
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String(Math.ceil(result.reset / 1000)),
      },
    },
  );
}

/**
 * Returns a 429 NextResponse if the client is over the limit, otherwise null.
 */
export async function enforceRateLimit(
  req: Request,
  name: RateLimitName,
  rule?: RateLimitRule,
): Promise<NextResponse | null> {
  const result = await checkRateLimit(req, name, rule);
  return result.success ? null : rateLimitResponse(result);
}
