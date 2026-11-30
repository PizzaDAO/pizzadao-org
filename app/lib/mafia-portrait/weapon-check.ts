// app/lib/mafia-portrait/weapon-check.ts
// One cheap vision call: does the drawn portrait show a weapon? Fails OPEN (null) on any error so a gateway
// hiccup never blocks portraits; the caller logs it.
import { z } from "zod";
import { generateStructured } from "@/app/lib/ai/structured";
import { getSetting } from "@/app/lib/settings";

export const DEFAULT_WEAPON_CHECK_MODEL = "openai/gpt-4.1-mini";
const schema = z.object({ weapon: z.boolean(), what: z.string().nullable() });

const SYSTEM =
  "You check cartoon avatar images for a family-friendly community. Answer only about what the image shows. " +
  "A weapon is any gun, tommy gun, pistol, rifle, rocket or missile launcher, knife, blade, sword, bat, club, brass knuckles, " +
  "bomb or explosive, or an object clearly shaped like one. Pizza cutters, rolling pins, cigars, kitchen tools and food are NOT weapons.";

/** true: a weapon is visible; false: none; null: the check could not run. */
export async function containsWeapon(bytes: Uint8Array, budgetMs = 30_000): Promise<boolean | null> {
  try {
    const configured = (await getSetting("portrait.weaponCheckModel")).trim();
    const out = await generateStructured({
      schema,
      system: SYSTEM,
      prompt: "Does this image show any weapon? Set weapon true or false, and say in a few words what it is if true.",
      model: configured || DEFAULT_WEAPON_CHECK_MODEL,
      label: "portrait-weapon-check",
      budgetMs,
      images: [bytes],
    });
    return out.weapon;
  } catch (e) {
    console.warn("[mafia-portrait] weapon check failed, serving unchecked:", String((e as Error)?.message ?? e).slice(0, 150));
    return null;
  }
}
