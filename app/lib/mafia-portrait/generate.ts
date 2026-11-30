// app/lib/mafia-portrait/generate.ts
// Draws one finale portrait with OpenAI and stores it in Vercel Blob.
import { generateImage } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { uploadImageToBlob } from "@/app/lib/blob-image-upload";
import { isModelMissing, loadImageModels } from "@/app/lib/ai-image-models";
import { promises as fs } from "fs";
import path from "path";
import { toggleEnabled } from "@/app/lib/settings/toggles";
import { buildPortraitPrompt, type PortraitInput } from "./prompt";
import { normalizePortrait } from "./postprocess";
import { containsWeapon } from "./weapon-check";

export const PORTRAIT_TIMEOUT_MS = 45_000;
/**
 * No weapon redraw once this much time has passed. Worst case: 60s + a 45s redraw + a check still fits in the
 * route's 150s maxDuration; the second check only gets the time left under WEAPON_TOTAL_MS.
 */
export const WEAPON_RETRY_DEADLINE_MS = 60_000;
export const WEAPON_TOTAL_MS = 140_000;
/** Style references: committed under public/pfp-style (see its README), three random ones per draw. */
export const STYLE_REF_POOL = 8;
export const STYLE_REF_COUNT = 3;

const REF_PREFIX =
  "The attached images are STYLE REFERENCES ONLY: match their flat vintage cartoon rendering, outline weight, palette and tan paper background. " +
  "Do NOT copy their characters, faces, poses, props, or any lettering.\n\n";
const WEAPON_RETRY_NOTE =
  "\n\nThe previous attempt showed a weapon. Draw the character with empty hands or a pizza slice.";

/** The provider could not give us an image (timeout, 4xx/5xx, empty result). */
export class PortraitUnavailable extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PortraitUnavailable";
  }
}

/** MAFIA_PORTRAIT_MODEL pins one model (no fallback); otherwise the ai.imageModels setting, in order. */
export function portraitModelOverride(): string | undefined {
  return process.env.MAFIA_PORTRAIT_MODEL?.trim() || undefined;
}

function errorText(e: unknown): string {
  const x = e as { message?: string; responseBody?: string; data?: { error?: { message?: string } } } | undefined;
  return [x?.message, x?.data?.error?.message, x?.responseBody].filter(Boolean).join(" ");
}

/** Pick `count` distinct ids from 1..pool with an injectable rnd (tests). */
export function pickRefNumbers(rnd: () => number = Math.random, pool = STYLE_REF_POOL, count = STYLE_REF_COUNT): number[] {
  const ids = Array.from({ length: pool }, (_, i) => i + 1);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids.slice(0, count);
}

async function loadStyleRefs(rnd: () => number): Promise<Buffer[]> {
  try {
    return await Promise.all(
      pickRefNumbers(rnd).map((n) => fs.readFile(path.join(process.cwd(), "public", "pfp-style", `ref-${n}.jpg`))),
    );
  } catch (e) {
    console.warn("[mafia-portrait] style references unavailable, drawing without them:", String((e as Error)?.message ?? e).slice(0, 120));
    return [];
  }
}

/** A 400 that is not a content-policy refusal: worth one retry without references. */
function isPlainBadRequest(e: unknown): boolean {
  const x = e as { statusCode?: number; status?: number } | undefined;
  const status = x?.statusCode ?? x?.status;
  if (status !== 400) return false;
  return !/safety|moderation|content[_ ]policy|policy/i.test(errorText(e));
}

export async function generatePortrait(
  input: PortraitInput,
  opts: { rnd?: () => number } = {},
): Promise<{ url: string; model: string }> {
  const override = portraitModelOverride();
  const models = override ? [override] : await loadImageModels();
  const prompt = buildPortraitPrompt(input);
  const started = Date.now();

  const [refsOn, weaponCheckOn] = await Promise.all([
    toggleEnabled("portrait.styleRefsEnabled").catch(() => false),
    toggleEnabled("portrait.weaponCheckEnabled").catch(() => false),
  ]);
  const refs = refsOn ? await loadStyleRefs(opts.rnd ?? Math.random) : [];

  let model = models[0];
  const openai = createOpenAI({ apiKey: process.env.OPENAI_API_KEY });

  /** One draw: models in order (only "no such model" moves on), refs first and a plain call if the edit call 400s. */
  const draw = async (text: string): Promise<{ bytes: Uint8Array }> => {
    for (let i = 0; i < models.length; i++) {
      model = models[i];
      const call = (withRefs: boolean) =>
        generateImage({
          model: openai.image(model),
          prompt: withRefs ? { text: REF_PREFIX + text, images: refs } : text,
          size: "1024x1024",
          providerOptions: {
            openai: {
              quality: "medium",
              outputFormat: "webp",
              background: "opaque",
              ...(withRefs ? { inputFidelity: "low" } : {}),
            },
          },
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(PORTRAIT_TIMEOUT_MS),
        });
      try {
        let result;
        try {
          result = await call(refs.length > 0);
        } catch (e) {
          if (refs.length > 0 && isPlainBadRequest(e)) result = await call(false);
          else throw e;
        }
        if (!result.image?.uint8Array?.length) throw new Error("empty image");
        return { bytes: result.image.uint8Array };
      } catch (e) {
        if (i + 1 < models.length && isModelMissing(errorText(e))) continue;
        throw e;
      }
    }
    throw new Error("no image");
  };

  let bytes: Buffer;
  try {
    bytes = await normalizePortrait((await draw(prompt)).bytes);
    if (weaponCheckOn) {
      let weapon = await containsWeapon(bytes);
      if (weapon === true) {
        console.warn("[mafia-portrait] weapon spotted, redrawing once", { reason: "weapon" });
        if (Date.now() - started > WEAPON_RETRY_DEADLINE_MS) throw new PortraitUnavailable("weapon");
        bytes = await normalizePortrait((await draw(prompt + WEAPON_RETRY_NOTE)).bytes);
        weapon = await containsWeapon(bytes, Math.min(30_000, WEAPON_TOTAL_MS - (Date.now() - started)));
        if (weapon === true) {
          console.warn("[mafia-portrait] weapon spotted again, giving up", { reason: "weapon" });
          throw new PortraitUnavailable("weapon");
        }
      }
    }
  } catch (cause) {
    if (cause instanceof PortraitUnavailable) throw cause;
    throw new PortraitUnavailable("Portrait generation failed", { cause });
  }

  try {
    const file = new File([new Uint8Array(bytes)], "portrait.webp", { type: "image/webp" });
    const { url } = await uploadImageToBlob(file, "mafia-portraits");
    return { url, model };
  } catch (cause) {
    throw new PortraitUnavailable("Portrait upload failed", { cause });
  }
}
