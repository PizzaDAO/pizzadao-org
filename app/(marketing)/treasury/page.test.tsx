// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cfg: { publicEnabled: false, navLinkEnabled: false, introText: "intro", config: { wallets: [{ label: "A" }], extraTokens: [], minUsd: 1, cacheMinutes: 30 } },
  loadTreasuryConfig: vi.fn(),
  getTreasurySnapshot: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/app/lib/treasury/snapshot", () => ({
  loadTreasuryConfig: mocks.loadTreasuryConfig,
  getTreasurySnapshot: mocks.getTreasurySnapshot,
}));
vi.mock("./TreasuryView", () => ({ default: () => null }));

import Page from "./page";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cfg.publicEnabled = false;
  mocks.cfg.config.wallets = [{ label: "A" }];
  mocks.loadTreasuryConfig.mockImplementation(async () => mocks.cfg);
});

describe("/treasury", () => {
  it("is a 404 while the switch is off, and reads no balances", async () => {
    await expect(Page()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.getTreasurySnapshot).not.toHaveBeenCalled();
  });

  it("is a 404 when the settings cannot be read, or the wallet list is empty", async () => {
    mocks.loadTreasuryConfig.mockRejectedValue(new Error("db down"));
    await expect(Page()).rejects.toThrow("NEXT_NOT_FOUND");
    mocks.loadTreasuryConfig.mockImplementation(async () => mocks.cfg);
    mocks.cfg.publicEnabled = true;
    mocks.cfg.config.wallets = [];
    await expect(Page()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("renders the snapshot once the switch is on", async () => {
    mocks.cfg.publicEnabled = true;
    mocks.getTreasurySnapshot.mockResolvedValue({ totalUsd: 1 });
    const el = (await Page()) as { props: { snapshot: unknown; intro: string } };
    expect(el.props.snapshot).toEqual({ totalUsd: 1 });
    expect(el.props.intro).toBe("intro");
  });

  it("still renders (as unavailable) when the balances cannot be read", async () => {
    mocks.cfg.publicEnabled = true;
    mocks.getTreasurySnapshot.mockRejectedValue(new Error("rpc"));
    const el = (await Page()) as { props: { snapshot: unknown } };
    expect(el.props.snapshot).toBeNull();
  });
});
