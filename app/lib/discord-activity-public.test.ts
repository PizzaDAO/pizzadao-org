// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./db", () => ({ prisma: {} }))
vi.mock("./settings", () => ({ getSetting: vi.fn(async () => "900000000000000002") }))
vi.mock("./settings/toggles", () => ({ toggleEnabled: vi.fn(async () => true) }))

import { channelKey } from "./discord-activity"
import { channelNamesKey, parsePublicRoleIds, countKeyMatches, clearPublicChannelCache, getPublicChannelNames, getPublicDiscordActivity, publicChannelNames, toPublicActivity } from "./discord-activity-public"

const GUILD = "900000000000000001"
const VIEW = String(1 << 10)
const ch = (name: string, ow?: { allow?: string; deny?: string }, type = 0) => ({
  name,
  type,
  permission_overwrites: ow ? [{ id: GUILD, type: 0, allow: ow.allow ?? "0", deny: ow.deny ?? "0" }] : [],
})

const ROLE = "900000000000000002"
const roleCh = (name: string, ows: Array<{ id: string; allow?: string; deny?: string }>) => ({
  name,
  type: 0,
  permission_overwrites: ows.map((o) => ({ id: o.id, type: 0, allow: o.allow ?? "0", deny: o.deny ?? "0" })),
})

describe("publicChannelNames with roles", () => {
  const roles = [{ id: ROLE, permissions: "0" }]
  it("a channel opened to the role (everyone denied) is public only with the role configured", () => {
    const chs = [roleCh("members", [{ id: GUILD, deny: VIEW }, { id: ROLE, allow: VIEW }]), roleCh("staff", [{ id: GUILD, deny: VIEW }])]
    expect(publicChannelNames(GUILD, "0", chs).size).toBe(0)
    expect([...publicChannelNames(GUILD, "0", chs, roles).values()]).toEqual(["members"])
  })
  it("role base permission grants view, and a role deny overwrites it", () => {
    const r = [{ id: ROLE, permissions: VIEW }]
    const chs = [roleCh("open", []), roleCh("blocked", [{ id: ROLE, deny: VIEW }])]
    expect([...publicChannelNames(GUILD, "0", chs, r).values()]).toEqual(["open"])
  })
  it("the role's allow beats the @everyone deny; administrator sees everything", () => {
    const chs = [roleCh("x", [{ id: GUILD, deny: VIEW }, { id: ROLE, allow: VIEW }])]
    expect(publicChannelNames(GUILD, VIEW, chs, roles).size).toBe(1)
    const admin = [{ id: ROLE, permissions: String(1 << 3) }]
    expect(publicChannelNames(GUILD, "0", [roleCh("y", [{ id: GUILD, deny: VIEW }])], admin).size).toBe(1)
  })
  it("a key shared with a channel nobody configured can see stays hidden", () => {
    const chs = [roleCh("ops", [{ id: ROLE, allow: VIEW }]), roleCh("ops", [])]
    expect(publicChannelNames(GUILD, "0", chs, roles).size).toBe(0)
  })
})

describe("publicChannelNames", () => {
  it("keeps channels @everyone can see, drops the ones it cannot", () => {
    const names = publicChannelNames(GUILD, VIEW, [ch("general"), ch("staff", { deny: VIEW }), ch("announcements", { allow: VIEW })])
    expect([...names.values()].sort()).toEqual(["announcements", "general"])
  })
  it("an overwrite can grant what the base role lacks, and a base without view hides by default", () => {
    expect([...publicChannelNames(GUILD, "0", [ch("open", { allow: VIEW }), ch("closed")]).values()]).toEqual(["open"])
  })
  it("drops a name shared with a hidden channel, and ignores categories", () => {
    const names = publicChannelNames(GUILD, VIEW, [ch("ops"), ch("ops", { deny: VIEW }), ch("a category", undefined, 4)])
    expect(names.size).toBe(0)
  })
})

describe("channel keys", () => {
  it("reproduces the old crawl sanitizer: each UTF-16 unit and each space becomes one underscore", () => {
    expect(channelKey("general")).toBe("general")
    expect(channelKey("pizza talk")).toBe("pizza_talk")
    expect(channelKey("\u{1F355}-pizza")).toBe("__-pizza") // an emoji is two UTF-16 units
    expect(channelKey("a_b-c")).toBe("a_b-c")
  })
  it("shows the live name for a sanitized stored key, hides thread-named keys and ambiguous keys", () => {
    const names = publicChannelNames(GUILD, VIEW, [ch("\u{1F355}-pizza"), ch("a b"), ch("a_b", { deny: VIEW })])
    expect(names.get("__-pizza")).toBe("\u{1F355}-pizza")
    expect(names.has("a_b")).toBe(false) // one live channel with this key is hidden
    const out = toPublicActivity(
      { totalMessages: 5, firstSeen: new Date(0), lastSeen: new Date(0), activeMonths: 1, topChannels: [{ name: "__-pizza", count: 9 }, { name: "some_thread_title", count: 8 }, { name: "a_b", count: 7 }] },
      names,
    )
    expect(out.topChannels).toEqual(["\u{1F355}-pizza"])
  })
  it("counts how many live channels each stored key maps to", () => {
    expect(countKeyMatches(["general", "x_y", "gone"], ["general", "x y", "x_y", "other"])).toEqual({ one: 1, many: 1, none: 1 })
  })
})

describe("toPublicActivity", () => {
  const row = { totalMessages: 757, firstSeen: new Date("2021-03-17T14:22:09Z"), lastSeen: new Date("2026-05-09T23:59:59Z"), activeMonths: 31, topChannels: [{ name: "staff", count: 900 }, { name: "general", count: 400 }, { name: "pizza", count: 100 }, { name: "memes", count: 50 }, { name: "art", count: 5 }] }
  it("month precision, public channels only, top three", () => {
    const out = toPublicActivity(row, new Map([["general", "general"], ["pizza", "pizza"], ["memes", "memes"], ["art", "art"]]))
    expect(out).toEqual({ messages: 757, since: "2021-03-01T00:00:00.000Z", lastActive: "2026-05-01T00:00:00.000Z", activeMonths: 31, topChannels: ["general", "pizza", "memes"] })
  })
  it("shows no channel names when the public set is unknown", () => {
    expect(toPublicActivity(row, null).topChannels).toEqual([])
  })
})

describe("getPublicDiscordActivity", () => {
  const row = { totalMessages: 10, firstSeen: new Date("2025-01-02T00:00:00Z"), lastSeen: new Date("2025-02-03T00:00:00Z"), activeMonths: 2, topChannels: [{ name: "general", count: 10 }] }
  it("is null with no id, no row, the switch off, or a failure", async () => {
    const channelNames = async () => new Map([["general", "general"]])
    expect(await getPublicDiscordActivity(null, { findRow: async () => row })).toBeNull()
    expect(await getPublicDiscordActivity("1", { findRow: async () => null, show: async () => true, channelNames })).toBeNull()
    expect(await getPublicDiscordActivity("1", { findRow: async () => ({ ...row, totalMessages: 0 }), show: async () => true, channelNames })).toBeNull()
    const find = vi.fn(async () => row)
    expect(await getPublicDiscordActivity("1", { findRow: find, show: async () => false, channelNames })).toBeNull()
    expect(find).not.toHaveBeenCalled()
    expect(
      await getPublicDiscordActivity("1", {
        findRow: async () => {
          throw new Error("db")
        },
        show: async () => true,
        channelNames,
      }),
    ).toBeNull()
  })
  it("lastActive is the latest of messages, last call and last login, month rounded", async () => {
    const channelNames = async () => new Map([["general", "general"]])
    const base = { findRow: async () => row, show: async () => true, channelNames }
    const withOther = (d: Array<Date | null>) => getPublicDiscordActivity("1", { ...base, otherActivity: async () => d })
    expect((await withOther([new Date("2025-09-14T10:00:00Z"), null]))?.lastActive).toBe("2025-09-01T00:00:00.000Z")
    expect((await withOther([new Date("2025-04-02T00:00:00Z"), new Date("2025-11-30T23:00:00Z")]))?.lastActive).toBe("2025-11-01T00:00:00.000Z")
    // Older other activity never moves it back; none keeps the message date.
    expect((await withOther([new Date("2024-01-01T00:00:00Z")]))?.lastActive).toBe("2025-02-01T00:00:00.000Z")
    expect((await withOther([]))?.lastActive).toBe("2025-02-01T00:00:00.000Z")
    // A failing lookup falls back to the message date and still shows the block.
    const failing = await getPublicDiscordActivity("1", {
      ...base,
      otherActivity: async () => {
        throw new Error("db")
      },
    })
    expect(failing?.lastActive).toBe("2025-02-01T00:00:00.000Z")
  })
  it("does not look up other activity when the switch is off or there is no row", async () => {
    const other = vi.fn(async () => [new Date()])
    await getPublicDiscordActivity("1", { findRow: async () => row, show: async () => false, otherActivity: other })
    await getPublicDiscordActivity("1", { findRow: async () => null, show: async () => true, otherActivity: other })
    expect(other).not.toHaveBeenCalled()
  })
  it("returns the public view when on", async () => {
    expect(await getPublicDiscordActivity("1", { findRow: async () => row, show: async () => true, channelNames: async () => new Map([["general", "general"]]) })).toMatchObject({ messages: 10, topChannels: ["general"] })
  })
})

describe("getPublicChannelNames", () => {
  beforeEach(() => {
    clearPublicChannelCache()
    process.env.DISCORD_GUILD_ID = GUILD
    process.env.DISCORD_BOT_TOKEN = "t"
  })
  const json = (b: unknown, ok = true) => ({ ok, json: async () => b }) as unknown as Response
  it("reads roles and channels once (cached) and fails closed", async () => {
    const f = vi.fn(async (url: string) => (url.endsWith("/roles") ? json([{ id: GUILD, permissions: VIEW }]) : json([ch("general"), ch("staff", { deny: VIEW })])))
    expect([...(await getPublicChannelNames(f as unknown as typeof fetch))!.values()]).toEqual(["general"])
    await getPublicChannelNames(f as unknown as typeof fetch)
    expect(f).toHaveBeenCalledTimes(2)
    clearPublicChannelCache()
    const bad = vi.fn(async () => json({}, false))
    expect(await getPublicChannelNames(bad as unknown as typeof fetch)).toBeNull()
  })
})

describe("getPublicChannelNames with the role setting", () => {
  it("uses the configured role and parses the list", async () => {
    clearPublicChannelCache()
    process.env.DISCORD_GUILD_ID = GUILD
    process.env.DISCORD_BOT_TOKEN = "t"
    const json = (b: unknown) => ({ ok: true, json: async () => b }) as unknown as Response
    const f = vi.fn(async (url: string) =>
      url.endsWith("/roles")
        ? json([{ id: GUILD, permissions: "0" }, { id: ROLE, permissions: "0" }])
        : json([roleCh("members", [{ id: GUILD, deny: VIEW }, { id: ROLE, allow: VIEW }])]),
    )
    expect([...(await getPublicChannelNames(f as unknown as typeof fetch))!.values()]).toEqual(["members"])
    expect(parsePublicRoleIds(` ${ROLE}\nabc\n\n${ROLE}`)).toEqual([ROLE])
  })
})

describe("getPublicChannelNames timeouts and single flight", () => {
  beforeEach(() => {
    clearPublicChannelCache()
    process.env.DISCORD_GUILD_ID = GUILD
    process.env.DISCORD_BOT_TOKEN = "secret-token"
  })
  const json = (b: unknown) => ({ ok: true, json: async () => b }) as unknown as Response

  it("gives both Discord calls a timeout signal and logs only the duration", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    const seen: Array<AbortSignal | undefined> = []
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push(init?.signal ?? undefined)
      return url.endsWith("/roles") ? json([{ id: GUILD, permissions: VIEW }]) : json([ch("general")])
    })
    await getPublicChannelNames(f as unknown as typeof fetch)
    expect(seen).toHaveLength(2)
    expect(seen.every((s) => s instanceof AbortSignal)).toBe(true)
    expect(info).toHaveBeenCalledTimes(1)
    expect(info.mock.calls[0][0]).toBe("[discord-activity] channel names")
    expect(info.mock.calls[0][1]).toMatchObject({ ok: true })
    expect(JSON.stringify(info.mock.calls)).not.toContain("secret-token")
    info.mockRestore()
  })

  it("a Discord call that times out gives null names (no channel names shown)", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const f = vi.fn(async () => {
      throw new DOMException("timed out", "TimeoutError")
    })
    expect(await getPublicChannelNames(f as unknown as typeof fetch)).toBeNull()
  })

  it("concurrent cold requests share one Discord lookup", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const f = vi.fn(async (url: string) => (url.endsWith("/roles") ? json([{ id: GUILD, permissions: VIEW }]) : json([ch("general")])))
    const [a, b] = await Promise.all([getPublicChannelNames(f as unknown as typeof fetch), getPublicChannelNames(f as unknown as typeof fetch)])
    expect(a).toBe(b)
    expect(f).toHaveBeenCalledTimes(2)
  })
})

describe("shared (KV) channel-name cache", () => {
  const json = (b: unknown) => ({ ok: true, json: async () => b }) as unknown as Response
  beforeEach(() => {
    clearPublicChannelCache()
    process.env.DISCORD_GUILD_ID = GUILD
    process.env.DISCORD_BOT_TOKEN = "t"
  })
  const ok = () =>
    vi.fn(async (url: string) => (url.endsWith("/roles") ? json([{ id: GUILD, permissions: VIEW }]) : json([ch("general"), ch("staff", { deny: VIEW })])))

  it("stores only the filtered names, under a key derived from the role ids", async () => {
    const { cacheGet } = await import("@/app/api/lib/cache")
    await getPublicChannelNames(ok() as unknown as typeof fetch)
    const stored = (await cacheGet<{ value: Array<[string, string]> }>(channelNamesKey([ROLE])))!
    expect(stored.value).toEqual([[channelKey("general"), "general"]])
    expect(JSON.stringify(stored)).not.toContain("staff")
    expect(channelNamesKey([ROLE])).not.toBe(channelNamesKey([]))
    expect(channelNamesKey(["b", "a"])).toBe(channelNamesKey(["a", "b"]))
  })

  it("a changed role setting never reads the old allow-list's entry", async () => {
    const { getSetting } = await import("./settings")
    const { clearGuildChannelsCache, clearGuildRolesCache } = await import("./discord-channels")
    await getPublicChannelNames(ok() as unknown as typeof fetch)
    clearGuildChannelsCache()
    clearGuildRolesCache()
    vi.mocked(getSetting).mockResolvedValueOnce("" as never)
    const f = ok()
    await getPublicChannelNames(f as unknown as typeof fetch)
    expect(f).toHaveBeenCalledTimes(2) // loaded again: different key
  })

  it("another instance (empty memory) is served from the shared cache without calling Discord", async () => {
    const { clearGuildChannelsCache, clearGuildRolesCache } = await import("./discord-channels")
    await getPublicChannelNames(ok() as unknown as typeof fetch)
    clearGuildChannelsCache()
    clearGuildRolesCache()
    const f = vi.fn(async () => {
      throw new Error("must not be called")
    })
    const names = await getPublicChannelNames(f as unknown as typeof fetch)
    expect([...names!.values()]).toEqual(["general"])
    expect(f).not.toHaveBeenCalled()
  })

  it("serves a stale entry at once and refreshes it in the background", async () => {
    const { cacheSet, cacheGet } = await import("@/app/api/lib/cache")
    await cacheSet(channelNamesKey([ROLE]), { value: [[channelKey("old"), "old"]], fetchedAt: Date.now() - 2 * 3600_000 }, 3600)
    const f = ok()
    const names = await getPublicChannelNames(f as unknown as typeof fetch)
    expect([...names!.values()]).toEqual(["old"])
    await new Promise((r) => setTimeout(r, 30))
    expect(f).toHaveBeenCalled()
    expect((await cacheGet<{ value: Array<[string, string]> }>(channelNamesKey([ROLE])))!.value.map((e) => e[1])).toEqual(["general"])
  })

  it("fails closed (null) when nothing is stored and Discord cannot be read", async () => {
    const bad = vi.fn(async () => ({ ok: false, json: async () => ({}) }) as unknown as Response)
    expect(await getPublicChannelNames(bad as unknown as typeof fetch)).toBeNull()
  })
})
