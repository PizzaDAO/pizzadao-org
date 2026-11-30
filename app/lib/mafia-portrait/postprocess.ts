// app/lib/mafia-portrait/postprocess.ts
// Deterministic clean-up of a drawn portrait: no transparency (flattened onto the tan paper color) and a
// subject that fills the round avatar (trim-and-reframe when the model left a wide margin).
import sharp from "sharp";
import { PORTRAIT_BG_HEX } from "./prompt";

const SIZE = 1024;
/** Reframe only when the subject is shorter than this share of the canvas. */
const MIN_SUBJECT_SHARE = 0.75;
const PAD_SHARE = 0.06;
const MAX_PIXELS = 4096 * 4096;

/** Flatten onto tan, reframe a small subject, encode as 1024x1024 webp (q90). Never throws on a reframe failure. */
export async function normalizePortrait(bytes: Uint8Array | Buffer): Promise<Buffer> {
  const input = Buffer.from(bytes);
  const flat = await sharp(input, { limitInputPixels: MAX_PIXELS })
    .resize(SIZE, SIZE, { fit: "cover" })
    .flatten({ background: PORTRAIT_BG_HEX })
    .png()
    .toBuffer();

  let framed = flat;
  try {
    const { info } = await sharp(flat).trim({ background: PORTRAIT_BG_HEX, threshold: 30 }).toBuffer({ resolveWithObject: true });
    // trimOffsetLeft / trimOffsetTop are negative offsets of the box inside the source.
    const box = {
      left: -(info.trimOffsetLeft ?? 0),
      top: -(info.trimOffsetTop ?? 0),
      width: info.width,
      height: info.height,
    };
    const degenerate = box.width < 64 || box.height < 64 || box.left < 0 || box.top < 0;
    if (!degenerate && box.height / SIZE < MIN_SUBJECT_SHARE && box.width / SIZE < MIN_SUBJECT_SHARE + 0.2) {
      const pad = Math.round(Math.max(box.width, box.height) * PAD_SHARE);
      const side = Math.min(SIZE, Math.max(box.width, box.height) + pad * 2);
      // Centered on the subject horizontally, top-anchored with the padding so the hat stays.
      const cx = box.left + box.width / 2;
      const left = Math.max(0, Math.min(SIZE - side, Math.round(cx - side / 2)));
      const top = Math.max(0, Math.min(SIZE - side, box.top - pad));
      framed = await sharp(flat)
        .extract({ left, top, width: side, height: side })
        .resize(SIZE, SIZE)
        .png()
        .toBuffer();
    }
  } catch {
    framed = flat;
  }
  return sharp(framed).webp({ quality: 90 }).toBuffer();
}
