import { describe, it, expect, vi, beforeEach } from "vitest";

const generateImage = vi.fn();
const upload = vi.fn();
vi.mock("ai", () => ({ generateImage: (...a: unknown[]) => generateImage(...a) }));
vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: () => ({ image: (id: string) => ({ id }) }),
}));
const models = vi.fn();
const flags = { refs: false, weapon: false };
vi.mock("@/app/lib/settings", () => ({ getSetting: (...a: unknown[]) => models(...a) }));
vi.mock("@/app/lib/settings/toggles", () => ({
  toggleEnabled: async (key: string) => (key === "portrait.styleRefsEnabled" ? flags.refs : key === "portrait.weaponCheckEnabled" ? flags.weapon : false),
}));
const normalize = vi.fn(async (b: Uint8Array) => Buffer.from(b));
vi.mock("./postprocess", () => ({ normalizePortrait: (b: Uint8Array) => normalize(b) }));
const containsWeapon = vi.fn();
vi.mock("./weapon-check", () => ({ containsWeapon: (b: Uint8Array, ms?: number) => containsWeapon(b, ms) }));
vi.mock("@/app/lib/blob-image-upload", () => ({ uploadImageToBlob: (...a: unknown[]) => upload(...a) }));

import { PortraitUnavailable, generatePortrait, pickRefNumbers } from "./generate";

describe("generatePortrait", () => {
  beforeEach(() => {
    generateImage.mockReset();
    upload.mockReset();
    models.mockReset();
    normalize.mockClear();
    containsWeapon.mockReset();
    flags.refs = false;
    flags.weapon = false;
    models.mockResolvedValue(["gpt-image-1.5", "gpt-image-1"]);
    delete process.env.MAFIA_PORTRAIT_MODEL;
  });

  it("draws, uploads under mafia-portraits and returns the url", async () => {
    generateImage.mockResolvedValue({ image: { uint8Array: new Uint8Array([1, 2, 3]), mediaType: "image/webp" } });
    upload.mockResolvedValue({ url: "https://blob/x.webp" });
    const r = await generatePortrait({ name: "Tony", turtles: ["Leonardo"], crews: ["comms"] });
    expect(r).toMatchObject({ url: "https://blob/x.webp", model: "gpt-image-1.5" });
    const args = generateImage.mock.calls[0][0];
    expect(args.model).toEqual({ id: "gpt-image-1.5" });
    expect(args.size).toBe("1024x1024");
    expect(args.providerOptions.openai).toEqual({ quality: "medium", outputFormat: "webp", background: "opaque" });
    expect(args.prompt).toContain('named **"Tony"**');
    expect(args.prompt).toContain("hatband blue");
    expect(args.prompt).toContain("vintage microphone");
    expect(upload.mock.calls[0][1]).toBe("mafia-portraits");
    // the uploaded bytes went through the post-processor
    expect(normalize).toHaveBeenCalledTimes(1);
    expect(args.prompt).toContain("#E8C48E");
  });

  it("uploads the post-processed bytes, not the raw draw", async () => {
    generateImage.mockResolvedValue({ image: { uint8Array: new Uint8Array([1, 2, 3]), mediaType: "image/png" } });
    normalize.mockResolvedValueOnce(Buffer.from([9, 9, 9, 9]));
    upload.mockResolvedValue({ url: "u" });
    await generatePortrait({ name: "A" });
    const file = upload.mock.calls[0][0] as File;
    expect(file.name).toBe("portrait.webp");
    expect(file.size).toBe(4);
  });

  it("sends three style references through the edits path when the setting is on", async () => {
    flags.refs = true;
    generateImage.mockResolvedValue({ image: { uint8Array: new Uint8Array([1]), mediaType: "image/webp" } });
    upload.mockResolvedValue({ url: "u" });
    await generatePortrait({ name: "A" }, { rnd: () => 0 });
    const args = generateImage.mock.calls[0][0];
    expect(args.prompt.images).toHaveLength(3);
    expect(args.prompt.text).toContain("STYLE REFERENCES ONLY");
    expect(args.providerOptions.openai.inputFidelity).toBe("low");
  });

  it("retries once without references on a plain 400, but not on a policy refusal", async () => {
    flags.refs = true;
    upload.mockResolvedValue({ url: "u" });
    generateImage
      .mockRejectedValueOnce(Object.assign(new Error("Invalid image"), { statusCode: 400 }))
      .mockResolvedValueOnce({ image: { uint8Array: new Uint8Array([1]), mediaType: "image/webp" } });
    await generatePortrait({ name: "A" });
    expect(generateImage).toHaveBeenCalledTimes(2);
    expect(typeof generateImage.mock.calls[1][0].prompt).toBe("string");
    expect(generateImage.mock.calls[1][0].providerOptions.openai.inputFidelity).toBeUndefined();
    generateImage.mockReset();
    generateImage.mockRejectedValue(Object.assign(new Error("blocked by the safety system"), { statusCode: 400 }));
    await expect(generatePortrait({ name: "A" })).rejects.toBeInstanceOf(PortraitUnavailable);
    expect(generateImage).toHaveBeenCalledTimes(1);
  });

  it("picks distinct reference numbers", () => {
    const n = pickRefNumbers(() => 0.5);
    expect(new Set(n).size).toBe(3);
    expect(n.every((x) => x >= 1 && x <= 8)).toBe(true);
  });

  it("redraws exactly once when the weapon check hits, then serves the clean one", async () => {
    flags.weapon = true;
    generateImage.mockResolvedValue({ image: { uint8Array: new Uint8Array([1]), mediaType: "image/webp" } });
    upload.mockResolvedValue({ url: "u" });
    containsWeapon.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await generatePortrait({ name: "A" });
    expect(generateImage).toHaveBeenCalledTimes(2);
    expect(generateImage.mock.calls[1][0].prompt).toContain("previous attempt showed a weapon");
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("throws PortraitUnavailable('weapon') after two weapon hits and never uploads", async () => {
    flags.weapon = true;
    generateImage.mockResolvedValue({ image: { uint8Array: new Uint8Array([1]), mediaType: "image/webp" } });
    containsWeapon.mockResolvedValue(true);
    const err = await generatePortrait({ name: "A" }).catch((e) => e);
    expect(err).toBeInstanceOf(PortraitUnavailable);
    expect(err.message).toBe("weapon");
    expect(generateImage).toHaveBeenCalledTimes(2);
    expect(upload).not.toHaveBeenCalled();
  });

  it("gives up on the redraw after 60s, and gives the second check only the time left", async () => {
    flags.weapon = true;
    generateImage.mockResolvedValue({ image: { uint8Array: new Uint8Array([1]), mediaType: "image/webp" } });
    upload.mockResolvedValue({ url: "u" });
    let now = 1_000_000;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => now);
    containsWeapon.mockImplementationOnce(async () => { now += 61_000; return true; });
    const err = await generatePortrait({ name: "A" }).catch((e) => e);
    expect(err.message).toBe("weapon");
    expect(generateImage).toHaveBeenCalledTimes(1);

    generateImage.mockClear();
    containsWeapon.mockReset();
    now = 1_000_000;
    containsWeapon.mockImplementationOnce(async () => { now += 25_000; return true; });
    containsWeapon.mockImplementationOnce(async () => false);
    generateImage.mockImplementation(async () => { now += 30_000; return { image: { uint8Array: new Uint8Array([1]), mediaType: "image/webp" } }; });
    await generatePortrait({ name: "A" });
    expect(containsWeapon.mock.calls[1][1]).toBeGreaterThan(0);
    expect(containsWeapon.mock.calls[1][1]).toBeLessThanOrEqual(30_000);
    expect(generateImage).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });

  it("fails open: a null weapon check serves the portrait with no redraw", async () => {
    flags.weapon = true;
    generateImage.mockResolvedValue({ image: { uint8Array: new Uint8Array([1]), mediaType: "image/webp" } });
    upload.mockResolvedValue({ url: "u" });
    containsWeapon.mockResolvedValue(null);
    await generatePortrait({ name: "A" });
    expect(generateImage).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("honours MAFIA_PORTRAIT_MODEL", async () => {
    process.env.MAFIA_PORTRAIT_MODEL = "gpt-image-x";
    generateImage.mockResolvedValue({ image: { uint8Array: new Uint8Array([1]), mediaType: "image/webp" } });
    upload.mockResolvedValue({ url: "u" });
    const r = await generatePortrait({ name: "A" });
    expect(r.model).toBe("gpt-image-x");
  });

  it("tries gpt-image-1.5 first and falls back to gpt-image-1 only when the model does not exist", async () => {
    generateImage
      .mockRejectedValueOnce(new Error("The model 'gpt-image-1.5' does not exist"))
      .mockResolvedValueOnce({ image: { uint8Array: new Uint8Array([1]), mediaType: "image/webp" } });
    upload.mockResolvedValue({ url: "u" });
    const r = await generatePortrait({ name: "A" });
    expect(generateImage.mock.calls.map((c) => c[0].model.id)).toEqual(["gpt-image-1.5", "gpt-image-1"]);
    expect(r.model).toBe("gpt-image-1");
  });

  it("does not fall back on other errors, and the env override pins one model", async () => {
    generateImage.mockRejectedValue(new Error("rate limited"));
    await expect(generatePortrait({ name: "A" })).rejects.toBeInstanceOf(PortraitUnavailable);
    expect(generateImage).toHaveBeenCalledTimes(1);
    generateImage.mockReset();
    process.env.MAFIA_PORTRAIT_MODEL = "gpt-image-x";
    generateImage.mockRejectedValue(new Error("The model 'gpt-image-x' does not exist"));
    await expect(generatePortrait({ name: "A" })).rejects.toBeInstanceOf(PortraitUnavailable);
    expect(generateImage).toHaveBeenCalledTimes(1);
  });

  it("uses the configured model order", async () => {
    models.mockResolvedValue(["gpt-image-2", "gpt-image-1.5"]);
    generateImage.mockResolvedValue({ image: { uint8Array: new Uint8Array([1]), mediaType: "image/webp" } });
    upload.mockResolvedValue({ url: "u" });
    expect((await generatePortrait({ name: "A" })).model).toBe("gpt-image-2");
  });

  it("throws PortraitUnavailable on provider failure or timeout", async () => {
    generateImage.mockRejectedValue(new Error("boom"));
    await expect(generatePortrait({ name: "A" })).rejects.toBeInstanceOf(PortraitUnavailable);
    generateImage.mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    await expect(generatePortrait({ name: "A" })).rejects.toBeInstanceOf(PortraitUnavailable);
  });

  it("throws PortraitUnavailable on an empty image or failed upload", async () => {
    generateImage.mockResolvedValue({ image: { uint8Array: new Uint8Array(), mediaType: "image/webp" } });
    await expect(generatePortrait({ name: "A" })).rejects.toBeInstanceOf(PortraitUnavailable);
    generateImage.mockResolvedValue({ image: { uint8Array: new Uint8Array([1]), mediaType: "image/webp" } });
    upload.mockRejectedValue(new Error("blob down"));
    await expect(generatePortrait({ name: "A" })).rejects.toBeInstanceOf(PortraitUnavailable);
  });
});
