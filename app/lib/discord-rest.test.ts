import { describe, it, expect, vi, beforeEach } from "vitest";
import { postDiscordMessage, DiscordPostError, parseRateLimit, listGuildScheduledEvents, clearScheduledEventsCache, discordScheduledEventRequest } from "./discord-rest";

const BOT = { kind: "bot" as const, channelId: "123", botToken: "test-bot-token" };
const HOOK = { kind: "webhook" as const, url: "https://discord.test/api/webhooks/1/abc" };

function res(status: number, body: string, headers: Record<string, string> = {}) {
  return new Response(body, { status, headers });
}

describe("postDiscordMessage", () => {
  it("posts to the channel with the bot token and returns the message id", async () => {
    const fetchImpl = vi.fn(async () => res(200, JSON.stringify({ id: "m1" })));
    const out = await postDiscordMessage(BOT, { content: "hi" }, { fetchImpl: fetchImpl as typeof fetch });
    expect(out).toEqual({ id: "m1" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://discord.com/api/v10/channels/123/messages");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bot test-bot-token");
    expect(JSON.parse(String(init.body))).toEqual({ content: "hi" });
  });

  it("adds wait=true to webhook posts", async () => {
    const fetchImpl = vi.fn(async () => res(200, JSON.stringify({ id: "m2" })));
    await postDiscordMessage(HOOK, { content: "hi" }, { fetchImpl: fetchImpl as typeof fetch });
    const [url] = fetchImpl.mock.calls[0] as unknown as [string];
    expect(new URL(url).searchParams.get("wait")).toBe("true");
  });

  it("waits out a JSON 429 retry_after and retries", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        res(429, JSON.stringify({ message: "You are being rate limited.", retry_after: 1.5, global: false }), {
          "content-type": "application/json",
        }),
      )
      .mockResolvedValueOnce(res(200, JSON.stringify({ id: "m3" })));
    const sleep = vi.fn(async () => {});
    const out = await postDiscordMessage(BOT, { content: "hi" }, { fetchImpl, sleep });
    expect(out.id).toBe("m3");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1750);
  });

  it("gives up when the rate-limit wait is too long", async () => {
    const fetchImpl = vi.fn(async () => res(429, JSON.stringify({ retry_after: 120 })));
    const sleep = vi.fn(async () => {});
    await expect(postDiscordMessage(BOT, { content: "hi" }, { fetchImpl, sleep })).rejects.toMatchObject({
      status: 429,
      retryAfterMs: 120000,
    });
    expect(sleep).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("stops after maxAttempts", async () => {
    const fetchImpl = vi.fn(async () => res(429, JSON.stringify({ retry_after: 0.1 })));
    const sleep = vi.fn(async () => {});
    await expect(
      postDiscordMessage(BOT, { content: "hi" }, { fetchImpl, sleep, maxAttempts: 3 }),
    ).rejects.toBeInstanceOf(DiscordPostError);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("does not retry a Cloudflare 1015 block", async () => {
    const fetchImpl = vi.fn(async () =>
      res(429, "<html>error code: 1015</html>", { "content-type": "text/html", "retry-after": "1200" }),
    );
    const sleep = vi.fn(async () => {});
    const err = await postDiscordMessage(BOT, { content: "hi" }, { fetchImpl, sleep }).catch((e) => e);
    expect(err).toBeInstanceOf(DiscordPostError);
    expect(err.cloudflare).toBe(true);
    expect(err.message).toMatch(/Cloudflare/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("surfaces Discord API errors without retrying", async () => {
    const fetchImpl = vi.fn(async () => res(403, JSON.stringify({ message: "Missing Permissions", code: 50013 })));
    await expect(postDiscordMessage(BOT, { content: "hi" }, { fetchImpl })).rejects.toThrow(
      /403.*Missing Permissions \(code 50013\)/,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("rejects messages over 2000 characters before calling Discord", async () => {
    const fetchImpl = vi.fn();
    await expect(postDiscordMessage(BOT, { content: "x".repeat(2001) }, { fetchImpl })).rejects.toThrow(/2000/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("parseRateLimit reads the Retry-After header when there is no JSON", () => {
    expect(parseRateLimit(new Headers({ "retry-after": "3" }), "")).toEqual({ retryAfterMs: 3000, cloudflare: false });
  });
});

describe("listGuildScheduledEvents", () => {
  const base = { guildId: "1", botToken: "tok" };
  const list = [{ id: "e1", name: "Call" }];
  const ok = () => res(200, JSON.stringify(list));
  const limited = (retryAfter: number) =>
    res(429, JSON.stringify({ message: "You are being rate limited.", retry_after: retryAfter, global: false }), { "content-type": "application/json" });

  beforeEach(() => clearScheduledEventsCache());

  it("memoizes the list per guild and dedupes concurrent calls", async () => {
    const fetchImpl = vi.fn(async () => ok());
    const [a, b] = await Promise.all([
      listGuildScheduledEvents({ ...base, fetchImpl: fetchImpl as typeof fetch }),
      listGuildScheduledEvents({ ...base, fetchImpl: fetchImpl as typeof fetch }),
    ]);
    const c = await listGuildScheduledEvents({ ...base, fetchImpl: fetchImpl as typeof fetch });
    expect(a).toEqual(list);
    expect(b).toEqual(list);
    expect(c).toEqual(list);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await listGuildScheduledEvents({ ...base, guildId: "2", fetchImpl: fetchImpl as typeof fetch });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("refetches after the TTL and does not cache failures", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn().mockResolvedValueOnce(res(500, "no")).mockImplementation(async () => ok());
      await expect(listGuildScheduledEvents({ ...base, fetchImpl })).rejects.toThrow("Discord scheduled events HTTP 500");
      await listGuildScheduledEvents({ ...base, fetchImpl });
      await listGuildScheduledEvents({ ...base, fetchImpl });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(31_000);
      await listGuildScheduledEvents({ ...base, fetchImpl });
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits out a 429 with retry_after 2 and retries once", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(limited(2)).mockResolvedValueOnce(ok());
    const sleep = vi.fn(async () => {});
    expect(await listGuildScheduledEvents({ ...base, fetchImpl, sleep })).toEqual(list);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(2250);
  });

  it("reads the x-ratelimit-reset-after header when there is no body", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(res(429, "", { "x-ratelimit-reset-after": "3.2" })).mockResolvedValueOnce(ok());
    const sleep = vi.fn(async () => {});
    await listGuildScheduledEvents({ ...base, fetchImpl, sleep });
    expect(sleep).toHaveBeenCalledWith(3450);
  });

  it("throws without waiting when retry_after is 60, or over the caller's budget", async () => {
    const sleep = vi.fn(async () => {});
    const f1 = vi.fn(async () => limited(60));
    await expect(listGuildScheduledEvents({ ...base, fetchImpl: f1 as typeof fetch, sleep })).rejects.toThrow("Discord scheduled events HTTP 429");
    expect(f1).toHaveBeenCalledTimes(1);
    const f2 = vi.fn(async () => limited(5));
    await expect(listGuildScheduledEvents({ ...base, guildId: "2", fetchImpl: f2 as typeof fetch, sleep, maxWaitMs: 2000 })).rejects.toThrow("HTTP 429");
    expect(sleep).not.toHaveBeenCalled();
  });

  it("retries only once", async () => {
    const fetchImpl = vi.fn(async () => limited(1));
    const sleep = vi.fn(async () => {});
    await expect(listGuildScheduledEvents({ ...base, fetchImpl: fetchImpl as typeof fetch, sleep })).rejects.toThrow("HTTP 429");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("listGuildScheduledEvents failure handling", () => {
  const base = { guildId: "1", botToken: "tok" };
  const list = [{ id: "e1" }];
  const limited = (retryAfter: number) => res(429, JSON.stringify({ retry_after: retryAfter }), { "content-type": "application/json" });
  beforeEach(() => clearScheduledEventsCache());

  it("remembers a 429 so later callers fail fast without waiting or refetching, until the reset", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn().mockResolvedValueOnce(limited(60)).mockImplementation(async () => res(200, JSON.stringify(list)));
      const sleep = vi.fn(async () => {});
      await expect(listGuildScheduledEvents({ ...base, fetchImpl, sleep })).rejects.toThrow("HTTP 429");
      await expect(listGuildScheduledEvents({ ...base, fetchImpl, sleep })).rejects.toThrow("HTTP 429");
      await expect(listGuildScheduledEvents({ ...base, fetchImpl, sleep })).rejects.toThrow("HTTP 429");
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
      vi.advanceTimersByTime(10_500);
      expect(await listGuildScheduledEvents({ ...base, fetchImpl, sleep })).toEqual(list);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("maxWaitMs 0 never sleeps", async () => {
    const fetchImpl = vi.fn(async () => limited(1));
    const sleep = vi.fn(async () => {});
    await expect(listGuildScheduledEvents({ ...base, fetchImpl: fetchImpl as typeof fetch, sleep, maxWaitMs: 0 })).rejects.toThrow("HTTP 429");
    expect(sleep).not.toHaveBeenCalled();
  });

  it("a caller joining a slow in-flight fetch gives up at its own deadline", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn(() => new Promise<Response>(() => undefined));
      void listGuildScheduledEvents({ ...base, fetchImpl: fetchImpl as unknown as typeof fetch, timeoutMs: 60_000 }).catch(() => undefined);
      const joined = listGuildScheduledEvents({ ...base, fetchImpl: fetchImpl as unknown as typeof fetch, timeoutMs: 3000, maxWaitMs: 0 });
      const assertion = expect(joined).rejects.toThrow("HTTP 504");
      await vi.advanceTimersByTimeAsync(3100);
      await assertion;
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("discordScheduledEventRequest list form", () => {
  const req = { method: "GET" as const, guildId: "12345", botToken: "tok" };
  beforeEach(() => clearScheduledEventsCache());

  it("honors maxAttempts and waits 1 s when a 429 names no retry_after", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res(429, "{}", { "content-type": "application/json" }));
    const sleep = vi.fn(async () => {});
    await expect(discordScheduledEventRequest(req, { fetchImpl, sleep, maxAttempts: 3 })).rejects.toBeInstanceOf(DiscordPostError);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenNthCalledWith(1, 1250);
  });

  it("finishes three attempts across two 10 s waits without a deadline error", async () => {
    vi.useFakeTimers();
    try {
      const limited = () => res(429, JSON.stringify({ retry_after: 10 }), { "content-type": "application/json" });
      const fetchImpl = vi.fn().mockResolvedValueOnce(limited()).mockResolvedValueOnce(limited()).mockResolvedValueOnce(res(200, JSON.stringify([{ id: "e1" }])));
      const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
      const p = discordScheduledEventRequest(req, { fetchImpl, sleep, maxAttempts: 3 });
      await vi.advanceTimersByTimeAsync(21_000);
      expect(await p).toEqual([{ id: "e1" }]);
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the memo after a successful PATCH so the next list refetches", async () => {
    const fetchImpl = vi.fn(async (_u: unknown, init?: RequestInit) =>
      init?.method === "PATCH" ? res(200, JSON.stringify({ id: "e1" })) : res(200, JSON.stringify([{ id: "e1" }])),
    );
    const opts = { fetchImpl: fetchImpl as unknown as typeof fetch };
    await discordScheduledEventRequest(req, opts);
    await discordScheduledEventRequest(req, opts);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await discordScheduledEventRequest({ ...req, method: "PATCH", eventId: "67890", body: { name: "x" } }, opts);
    await discordScheduledEventRequest(req, opts);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
});
