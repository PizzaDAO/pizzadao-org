/**
 * Post a Discord message (bot channel message or webhook) with rate-limit
 * handling.
 *
 * - 429 with a JSON `retry_after` (or a Retry-After header) is waited out and
 *   retried, as long as the wait is short (a 429 means nothing was posted, so a
 *   retry cannot double-post).
 * - A Cloudflare edge block (HTML 429 / "error code: 1015") is NOT retried:
 *   retrying only extends the block.
 * - Other non-2xx responses are not retried (a 5xx may still have posted).
 *
 * Server-side only.
 */

export type DiscordTarget =
  | { kind: "bot"; channelId: string; botToken: string }
  | { kind: "webhook"; url: string };

export interface DiscordMessageBody {
  content: string;
  /** Rich embeds (e.g. the Pepperoni Bot style from discord-interactions/embeds.ts). */
  embeds?: unknown[];
  /** Message components (button rows), e.g. the mission review card's Approve / Reject. */
  components?: unknown[];
  allowed_mentions?: { parse?: Array<"everyone" | "roles" | "users">; users?: string[]; roles?: string[] };
  flags?: number;
  /** Send as a reply to this message (the trivia winner post). */
  message_reference?: { message_id: string; fail_if_not_exists?: boolean };
}

export interface DiscordPostOptions {
  /** Total attempts including the first (default 3). */
  maxAttempts?: number;
  /** Longest single rate-limit wait we are willing to sleep (default 15s). */
  maxWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
}

export class DiscordPostError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs: number | null = null,
    readonly cloudflare = false,
  ) {
    super(message);
    this.name = "DiscordPostError";
  }
}

export const DISCORD_MESSAGE_LIMIT = 2000;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function describeTarget(target: DiscordTarget): string {
  return target.kind === "bot" ? `channel ${target.channelId}` : "webhook";
}

function buildRequest(target: DiscordTarget, body: DiscordMessageBody): { url: string; init: RequestInit } {
  if (target.kind === "bot") {
    return {
      url: `https://discord.com/api/v10/channels/${target.channelId}/messages`,
      init: {
        method: "POST",
        headers: { Authorization: `Bot ${target.botToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      },
    };
  }
  const u = new URL(target.url);
  u.searchParams.set("wait", "true");
  return {
    url: u.toString(),
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    },
  };
}

/** Parse the wait (ms) from a Discord 429. Null when it is a Cloudflare block. */
export function parseRateLimit(
  headers: Headers,
  bodyText: string,
): { retryAfterMs: number | null; cloudflare: boolean } {
  let json: { retry_after?: number } | null = null;
  try {
    json = JSON.parse(bodyText);
  } catch {
    json = null;
  }
  if (json && typeof json.retry_after === "number") {
    return { retryAfterMs: Math.ceil(json.retry_after * 1000), cloudflare: false };
  }
  const header = headers.get("retry-after");
  const looksCloudflare =
    /error code:\s*1015/i.test(bodyText) ||
    /cloudflare/i.test(bodyText) ||
    (headers.get("content-type") || "").includes("text/html");
  if (looksCloudflare) {
    const secs = header ? Number(header) : NaN;
    return { retryAfterMs: Number.isFinite(secs) ? secs * 1000 : null, cloudflare: true };
  }
  if (header && Number.isFinite(Number(header))) {
    return { retryAfterMs: Number(header) * 1000, cloudflare: false };
  }
  return { retryAfterMs: null, cloudflare: false };
}

/** Post a message. Resolves with the created message id (when Discord returns one). */
export async function postDiscordMessage(
  target: DiscordTarget,
  body: DiscordMessageBody,
  opts: DiscordPostOptions = {},
): Promise<{ id: string | null }> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const maxWaitMs = opts.maxWaitMs ?? 15_000;
  const sleep = opts.sleep ?? defaultSleep;
  const doFetch = opts.fetchImpl ?? fetch;

  if (body.content.length > DISCORD_MESSAGE_LIMIT) {
    throw new DiscordPostError(
      `Message is ${body.content.length} characters; Discord's limit is ${DISCORD_MESSAGE_LIMIT}.`,
      400,
    );
  }

  const { url, init } = buildRequest(target, body);
  const where = describeTarget(target);

  for (let attempt = 1; ; attempt++) {
    const res = await doFetch(url, init);
    const text = await res.text();

    if (res.ok) {
      try {
        const json = JSON.parse(text) as { id?: string };
        return { id: json.id ?? null };
      } catch {
        return { id: null };
      }
    }

    if (res.status === 429) {
      const { retryAfterMs, cloudflare } = parseRateLimit(res.headers, text);
      if (cloudflare) {
        throw new DiscordPostError(
          `Discord's Cloudflare edge is rate-limiting this server (429/1015) posting to ${where}. Wait a few minutes before retrying.`,
          429,
          retryAfterMs,
          true,
        );
      }
      const wait = retryAfterMs ?? 1000;
      if (attempt < maxAttempts && wait <= maxWaitMs) {
        await sleep(wait + 250);
        continue;
      }
      throw new DiscordPostError(
        `Discord rate limit posting to ${where}: retry after ${Math.ceil(wait / 1000)}s.`,
        429,
        wait,
      );
    }

    let detail = text.slice(0, 300);
    try {
      const json = JSON.parse(text) as { message?: string; code?: number };
      if (json.message) detail = `${json.message}${json.code ? ` (code ${json.code})` : ""}`;
    } catch {
      /* keep raw text */
    }
    throw new DiscordPostError(`Discord API error ${res.status} posting to ${where}: ${detail}`, res.status);
  }
}

/**
 * Edit a bot message in place (PATCH /channels/{c}/messages/{m}), e.g. the
 * mission review card after a decision. A short JSON 429 is waited out and
 * retried (a 429 changed nothing); a Cloudflare block or any other error throws.
 */
const EDIT_TIMEOUT_MS = 10_000;

export async function editDiscordMessage(
  target: { channelId: string; messageId: string; botToken: string },
  body: Partial<DiscordMessageBody>,
  opts: DiscordPostOptions = {},
): Promise<void> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const maxWaitMs = opts.maxWaitMs ?? 15_000;
  const sleep = opts.sleep ?? defaultSleep;
  const doFetch = opts.fetchImpl ?? fetch;
  const id = /^\d{5,25}$/;
  if (!id.test(target.channelId) || !id.test(target.messageId)) {
    throw new DiscordPostError("Bad channel or message id", 400);
  }
  const where = `message ${target.messageId} in channel ${target.channelId}`;
  const init: RequestInit = {
    method: "PATCH",
    headers: { Authorization: `Bot ${target.botToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  };
  for (let attempt = 1; ; attempt++) {
    // Each attempt has its own timeout, so a hung Discord call cannot hold the caller (or a lease) for ever.
    const res = await doFetch(`https://discord.com/api/v10/channels/${target.channelId}/messages/${target.messageId}`, { ...init, signal: AbortSignal.timeout(EDIT_TIMEOUT_MS) });
    const text = await res.text();
    if (res.ok) return;
    if (res.status === 429) {
      const { retryAfterMs, cloudflare } = parseRateLimit(res.headers, text);
      const wait = retryAfterMs ?? 1000;
      if (!cloudflare && attempt < maxAttempts && wait <= maxWaitMs) {
        await sleep(wait + 250);
        continue;
      }
      throw new DiscordPostError(`Discord rate limit editing ${where}`, 429, wait, cloudflare);
    }
    throw new DiscordPostError(`Discord API error ${res.status} editing ${where}: ${text.slice(0, 300)}`, res.status);
  }
}

export interface DiscordScheduledEventRaw {
  id: string;
  name?: string;
  channel_id?: string | null;
  status?: number;
  scheduled_start_time?: string;
  scheduled_end_time?: string | null;
  recurrence_rule?: Record<string, unknown> | null;
}


/** A failed GET /guilds/{guild}/scheduled-events (list). */
export class ScheduledEventsListError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs: number | null = null,
    readonly cloudflare = false,
  ) {
    super(`Discord scheduled events HTTP ${status}`);
    this.name = "ScheduledEventsListError";
  }
}

export interface ListScheduledEventsOptions {
  guildId: string;
  botToken: string;
  fetchImpl?: typeof fetch;
  /** Per-request timeout (default 8s). */
  timeoutMs?: number;
  /** Longest 429 wait this caller can afford (default and cap 12s; 0 = never wait); a longer one throws at once. */
  maxWaitMs?: number;
  /** Total attempts including the first (default 2: one retry after a short 429). */
  maxAttempts?: number;
  /** Wait to assume when a 429 names none (default: none, so it throws). */
  defaultWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** How long a parsed list is reused (default 30s). */
  ttlMs?: number;
}

const LIST_TTL_MS = 30_000;
const LIST_MAX_WAIT_MS = 12_000;
/** A 429 is remembered this long at most (Discord's bucket resets every 10 s). */
const LIST_FAIL_MAX_MS = 10_000;

interface ListCacheEntry {
  fetchImpl: typeof fetch;
  at: number;
  value?: DiscordScheduledEventRaw[];
  pending?: Promise<DiscordScheduledEventRaw[]>;
  /** A recent 429: later callers fail fast until `until` instead of waiting or refetching. */
  failure?: { error: ScheduledEventsListError; until: number };
}
// Discord's list route is a 1 request / 10 s bucket per bot, and the crons list it back to back,
// so one fetch per guild is shared in-process: memoized for a short TTL, concurrent calls share a promise.
// An entry only serves the same fetchImpl (the global fetch in production), so test doubles never leak.
const listCache = new Map<string, ListCacheEntry>();

/** Drop the memoized list (after a write, and in tests). */
export function clearScheduledEventsCache(guildId?: string): void {
  if (guildId) listCache.delete(guildId);
  else listCache.clear();
}

async function fetchScheduledEventList(o: ListScheduledEventsOptions, doFetch: typeof fetch): Promise<DiscordScheduledEventRaw[]> {
  const sleep = o.sleep ?? defaultSleep;
  const budget = Math.min(o.maxWaitMs ?? LIST_MAX_WAIT_MS, LIST_MAX_WAIT_MS);
  const maxAttempts = o.maxAttempts ?? 2;
  for (let attempt = 1; ; attempt++) {
    const res = await doFetch(`https://discord.com/api/v10/guilds/${o.guildId}/scheduled-events`, {
      headers: { Authorization: `Bot ${o.botToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(o.timeoutMs ?? 8000),
    });
    if (res.ok) return (await res.json()) as DiscordScheduledEventRaw[];
    if (res.status !== 429) throw new ScheduledEventsListError(res.status);
    const text = await res.text().catch(() => "");
    const rl = parseRateLimit(res.headers, text);
    let wait = rl.retryAfterMs;
    const resetAfter = res.headers.get("x-ratelimit-reset-after");
    if (wait === null && resetAfter && Number.isFinite(Number(resetAfter))) wait = Math.ceil(Number(resetAfter) * 1000);
    if (wait === null && !rl.cloudflare) wait = o.defaultWaitMs ?? null;
    if (attempt < maxAttempts && !rl.cloudflare && wait !== null && wait <= budget) {
      await sleep(wait + 250);
      continue;
    }
    throw new ScheduledEventsListError(429, wait, rl.cloudflare);
  }
}

/**
 * List a guild's scheduled events (bot token): memoized per guild for `ttlMs`, concurrent calls
 * share one request, and a short 429 (`retry_after` / `x-ratelimit-reset-after` within the caller's
 * budget) is waited out and retried. A 429 that still fails is remembered for up to 10 s so later
 * callers fail fast. Anything else throws ScheduledEventsListError. Callers filter. A caller never
 * waits longer than its own timeout + wait budget, even when it joins someone else's request.
 */
export async function listGuildScheduledEvents(o: ListScheduledEventsOptions): Promise<DiscordScheduledEventRaw[]> {
  const doFetch = o.fetchImpl ?? fetch;
  const hit = listCache.get(o.guildId);
  let pending: Promise<DiscordScheduledEventRaw[]>;
  if (hit && hit.fetchImpl === doFetch && hit.pending) {
    pending = hit.pending;
  } else if (hit && hit.fetchImpl === doFetch && hit.value && Date.now() - hit.at < (o.ttlMs ?? LIST_TTL_MS)) {
    return hit.value;
  } else if (hit && hit.fetchImpl === doFetch && hit.failure && Date.now() < hit.failure.until) {
    throw hit.failure.error;
  } else {
    const entry: ListCacheEntry = { fetchImpl: doFetch, at: 0 };
    entry.pending = fetchScheduledEventList(o, doFetch).then(
      (value) => {
        entry.value = value;
        entry.at = Date.now();
        entry.pending = undefined;
        return value;
      },
      (err) => {
        entry.pending = undefined;
        if (err instanceof ScheduledEventsListError && err.status === 429) {
          entry.failure = { error: err, until: Date.now() + Math.min(err.retryAfterMs ?? LIST_FAIL_MAX_MS, LIST_FAIL_MAX_MS) };
        } else if (listCache.get(o.guildId) === entry) {
          listCache.delete(o.guildId); // other failures are not cached
        }
        throw err;
      },
    );
    listCache.set(o.guildId, entry);
    pending = entry.pending;
  }
  // Every attempt may take the timeout, and every retry may first wait out its 429.
  const attempts = (o.maxWaitMs ?? LIST_MAX_WAIT_MS) > 0 ? (o.maxAttempts ?? 2) : 1; // never waiting means no retry
  const waitMs = Math.min(o.maxWaitMs ?? LIST_MAX_WAIT_MS, LIST_MAX_WAIT_MS);
  const budgetMs = attempts * (o.timeoutMs ?? 8000) + (waitMs > 0 ? (attempts - 1) * (waitMs + 250) : 0);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ScheduledEventsListError(504)), budgetMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * GET/PATCH a guild scheduled event (bot token). A short JSON 429 is waited out and retried (a 429
 * changed nothing); a Cloudflare block or any other error throws DiscordPostError. PATCH sends
 * `reason` as X-Audit-Log-Reason so Discord's audit log shows why.
 */
export async function discordScheduledEventRequest(
  req: { method: "GET" | "PATCH" | "POST"; guildId: string; eventId?: string; botToken: string; body?: Record<string, unknown>; reason?: string },
  opts: DiscordPostOptions = {},
): Promise<DiscordScheduledEventRaw | DiscordScheduledEventRaw[]> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const maxWaitMs = opts.maxWaitMs ?? 10_000;
  const sleep = opts.sleep ?? defaultSleep;
  const doFetch = opts.fetchImpl ?? fetch;
  const id = /^[0-9]{5,25}$/;
  if (!id.test(req.guildId) || (req.eventId !== undefined && !id.test(req.eventId))) {
    throw new DiscordPostError("Bad guild or event id", 400);
  }
  if (req.method === "GET" && !req.eventId) {
    try {
      return await listGuildScheduledEvents({ guildId: req.guildId, botToken: req.botToken, fetchImpl: opts.fetchImpl, maxWaitMs, maxAttempts, defaultWaitMs: 1000, sleep });
    } catch (err) {
      if (err instanceof ScheduledEventsListError) {
        throw new DiscordPostError(
          err.status === 429 ? "Discord rate limit on scheduled events" : `Discord API error ${err.status} on scheduled events`,
          err.status,
          err.retryAfterMs,
          err.cloudflare,
        );
      }
      throw err;
    }
  }
  // A write may change the list: never serve a stale one after it.
  if (req.method !== "GET") clearScheduledEventsCache(req.guildId);
  const url = `https://discord.com/api/v10/guilds/${req.guildId}/scheduled-events${req.eventId ? `/${req.eventId}` : ""}`;
  const headers: Record<string, string> = { Authorization: `Bot ${req.botToken}` };
  if (req.method === "PATCH" || req.method === "POST") headers["Content-Type"] = "application/json";
  // Header values must be ASCII; Discord limits the reason to 512 characters.
  if (req.reason) headers["X-Audit-Log-Reason"] = encodeURIComponent(req.reason).slice(0, 512);
  const init: RequestInit = {
    method: req.method,
    headers,
    body: req.body ? JSON.stringify(req.body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  };
  const where = `scheduled events${req.eventId ? ` ${req.eventId}` : ""}`;
  for (let attempt = 1; ; attempt++) {
    const res = await doFetch(url, init);
    const text = await res.text();
    if (res.ok) {
      if (req.method !== "GET") clearScheduledEventsCache(req.guildId); // the write is in: the next list must see it
      return JSON.parse(text) as DiscordScheduledEventRaw | DiscordScheduledEventRaw[];
    }
    if (res.status === 429) {
      const { retryAfterMs, cloudflare } = parseRateLimit(res.headers, text);
      const wait = retryAfterMs ?? 1000;
      if (!cloudflare && attempt < maxAttempts && wait <= maxWaitMs) {
        await sleep(wait + 250);
        continue;
      }
      throw new DiscordPostError(`Discord rate limit on ${where}`, 429, wait, cloudflare);
    }
    throw new DiscordPostError(`Discord API error ${res.status} on ${where}: ${text.slice(0, 300)}`, res.status);
  }
}

/** A reaction as the REST path wants it: a unicode emoji as is, a custom one as `name:id`. */
export function reactionPath(emoji: string): string {
  return encodeURIComponent(emoji);
}

async function reactionRequest(
  method: "PUT" | "DELETE",
  target: { channelId: string; messageId: string; emoji: string; botToken: string; userId?: string },
  opts: DiscordPostOptions = {},
): Promise<void> {
  const doFetch = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const who = target.userId ?? "@me";
  const url = `https://discord.com/api/v10/channels/${target.channelId}/messages/${target.messageId}/reactions/${reactionPath(target.emoji)}/${who}`;
  for (let attempt = 1; ; attempt++) {
    const res = await doFetch(url, { method, headers: { Authorization: `Bot ${target.botToken}` }, cache: "no-store" });
    if (res.ok) return;
    const text = await res.text().catch(() => "");
    if (res.status === 429 && attempt < (opts.maxAttempts ?? 3)) {
      const { retryAfterMs, cloudflare } = parseRateLimit(res.headers, text);
      if (!cloudflare && (retryAfterMs ?? 1000) <= (opts.maxWaitMs ?? 5000)) {
        await sleep((retryAfterMs ?? 1000) + 250);
        continue;
      }
    }
    throw new DiscordPostError(`Discord API error ${res.status} on a reaction (${method}): ${text.slice(0, 160)}`, res.status);
  }
}

/** Add the bot's own reaction to a message (needs Add Reactions and Read Message History). */
export function addDiscordReaction(target: { channelId: string; messageId: string; emoji: string; botToken: string }, opts?: DiscordPostOptions): Promise<void> {
  return reactionRequest("PUT", target, opts);
}

/** Remove another member's reaction from a message (needs Manage Messages). */
export function removeDiscordReaction(
  target: { channelId: string; messageId: string; emoji: string; userId: string; botToken: string },
  opts?: DiscordPostOptions,
): Promise<void> {
  return reactionRequest("DELETE", target, opts);
}
