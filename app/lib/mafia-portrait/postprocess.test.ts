import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { normalizePortrait } from "./postprocess";

async function synthetic(blockSize: number, opts: { transparent: boolean }) {
  const block = await sharp({ create: { width: blockSize, height: blockSize, channels: 4, background: { r: 120, g: 30, b: 30, alpha: 1 } } }).png().toBuffer();
  const base = opts.transparent
    ? { r: 0, g: 0, b: 0, alpha: 0 }
    : { r: 0xe8, g: 0xc4, b: 0x8e, alpha: 1 };
  return sharp({ create: { width: 1024, height: 1024, channels: 4, background: base } })
    .composite([{ input: block, left: Math.round((1024 - blockSize) / 2), top: Math.round((1024 - blockSize) / 2) }])
    .png()
    .toBuffer();
}

/** Share of the canvas height covered by non-tan pixels. */
async function subjectHeightShare(buf: Buffer) {
  const { info } = await sharp(buf).flatten({ background: "#E8C48E" }).trim({ background: "#E8C48E", threshold: 30 }).toBuffer({ resolveWithObject: true });
  return info.height / 1024;
}

describe("normalizePortrait", () => {
  it("removes transparency and paints the tan paper color", async () => {
    const out = await normalizePortrait(await synthetic(900, { transparent: true }));
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([1024, 1024]);
    const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    expect(info.channels === 3 || data[3] === 255).toBe(true);
    const [r, g, b] = [data[0], data[1], data[2]];
    expect(Math.abs(r - 0xe8)).toBeLessThan(6);
    expect(Math.abs(g - 0xc4)).toBeLessThan(6);
    expect(Math.abs(b - 0x8e)).toBeLessThan(6);
  });

  it("makes a small subject larger", async () => {
    const src = await synthetic(400, { transparent: true });
    const before = await subjectHeightShare(await sharp(src).flatten({ background: "#E8C48E" }).png().toBuffer());
    const out = await normalizePortrait(src);
    const after = await subjectHeightShare(out);
    expect(after).toBeGreaterThan(before + 0.2);
  });

  it("leaves a subject that already fills the frame alone", async () => {
    const src = await synthetic(900, { transparent: false });
    const out = await normalizePortrait(src);
    const share = await subjectHeightShare(out);
    expect(Math.abs(share - 900 / 1024)).toBeLessThan(0.03);
  });

  it("survives a blank image", async () => {
    const blank = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const out = await normalizePortrait(blank);
    expect((await sharp(out).metadata()).width).toBe(1024);
  });
});
