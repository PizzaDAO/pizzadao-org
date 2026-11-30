// app/lib/mafia-portrait/prompt.ts
// Prompt builder for the finale portrait (plans/mafia-name-port.md, Phase 1).
//
// The template is Snax's character-generator guide, used essentially verbatim.
// The member's chosen mafia name is the only free text that reaches it, and
// only after sanitizeCharacterName. Turtle colors and the crew prop come from
// fixed server-side maps keyed by validated ids, never from request text.
import { createHash } from "crypto";
import { normalizeCrewId } from "@/app/lib/crew-id";

/** Strip anything that could break out of the quoted name slot. Apostrophes
 * stay (O'Malley) as a plain ' since the slot is double-quoted. */
export function sanitizeCharacterName(input: unknown): string {
  return String(input ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/[\u2018\u2019\u201b]/g, "'")
    .replace(/["`\u201a\u201c\u201d\u201e\u201f\u00ab\u00bb*#<>{}\\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60)
    .trim();
}

// Canonical order; also decides which colors win when a member has many turtles.
export const TURTLE_COLORS: Record<string, string> = {
  Leonardo: "blue",
  Raphael: "red",
  Donatello: "purple",
  Michelangelo: "orange",
  April: "yellow",
  Splinter: "brown",
};

/** Known turtles only (case-insensitive), deduped, in canonical order. */
export function canonicalTurtles(input: unknown): string[] {
  const wanted = new Set(
    (Array.isArray(input) ? input : []).map((x) => String(x ?? "").trim().toLowerCase()),
  );
  return Object.keys(TURTLE_COLORS).filter((t) => wanted.has(t.toLowerCase()));
}

/** [hatband, tie, pocket square] colors, or null with no turtles. */
export function accentColors(turtles: string[]): [string, string, string] | null {
  const c = turtles.map((t) => TURTLE_COLORS[t]).filter(Boolean);
  if (c.length === 0) return null;
  if (c.length === 1) return [c[0], c[0], c[0]];
  if (c.length === 2) return [c[0], c[1], c[0]];
  return [c[0], c[1], c[2]];
}

// Crew id (crew-mappings slug) -> the one prop the character carries.
// Crews not listed here (e.g. regional ones) get no prop.
export const CREW_PROPS: Record<string, string> = {
  ops: "a clipboard",
  tech: "a chunky vintage keyboard",
  comms: "a vintage microphone",
  events: "a fan of golden party tickets held like a winning poker hand",
  design: "a paint brush",
  design_art: "a paint brush",
  creative: "a paint brush",
  biz_dev: "a briefcase stuffed with contracts",
  education: "a stack of old books",
  music: "a battered trumpet",
  governance: "a judge's gavel",
  real_estate: "a ring of keys",
  community: "a tall stack of pizza delivery boxes",
};

/** Known crews only, deduped, sorted (so the prop and cache key are order-independent). */
export function canonicalCrews(input: unknown): string[] {
  const ids = (Array.isArray(input) ? input : [])
    .map((x) => normalizeCrewId(x))
    .filter((id) => id in CREW_PROPS);
  return [...new Set(ids)].sort();
}

export function propForCrews(crews: string[]): string | null {
  return crews.length ? CREW_PROPS[crews[0]] : null;
}

/** Warm tan paper, sampled from the hand-made crew PFPs and the X PFP thread. */
export const PORTRAIT_BG_HEX = "#E8C48E";

export type PortraitInput = { name: string; turtles?: unknown; crews?: unknown };

/** Throws on an empty name: callers must have validated already. */
export function buildPortraitPrompt(input: PortraitInput): string {
  const name = sanitizeCharacterName(input.name);
  if (!name) throw new Error("empty character name");
  const colors = accentColors(canonicalTurtles(input.turtles));
  const prop = propForCrews(canonicalCrews(input.crews));

  const accentLine = colors
    ? `\n- Accent colors: hatband ${colors[0]}, tie ${colors[1]}, pocket square ${colors[2]}.`
    : "";
  const propLine = prop ? `\n- The character carries ${prop} as its one prop.` : "";

  return `Create an original cartoon mafia character named **"${name}"**.

**Character concept**
Interpret the name creatively to design a memorable, visually distinctive mobster. Use the name's meaning, wordplay, cultural associations, personality, and imagery to inspire the character's appearance. If the name suggests an animal, food, object, profession, or recognizable archetype, incorporate that concept directly into the character's anatomy, costume, or accessories.

**Visual style**
- Flat 2D vintage cartoon in the style of a 1940s to 1950s screen-printed poster: thick, even dark-brown outlines; flat solid color fills with at most one simple cel shadow tone; limited warm palette; subtle paper grain.
- NOT 3D, NOT a render, no glossy or specular highlights, no gradients, no airbrushing, no drop shadow, no photorealism.
- Expressive facial features, exaggerated proportions, and a strong, instantly recognizable silhouette.
- Playful and charismatic, balancing organized-crime style with cartoon humor.
- Professional character-design quality, not generic AI fantasy artwork.

**Background**
- Solid warm tan paper background, color ${PORTRAIT_BG_HEX}, with a faint paper texture, filling the whole square edge to edge. Never transparent, never white, never a scene.

**Mafia aesthetic**
- Draw inspiration from classic American and Italian gangster imagery.
- Incorporate appropriate mobster clothing such as tailored suits, pinstripe jackets, fedoras with contrasting hatbands, ties, dress shirts, waistcoats, or overcoats.
- Choose a distinctive color palette and accent colors appropriate to the character concept.${accentLine}
- Add personality through facial expressions, posture, and one carefully chosen accessory.${propLine}
- The character should look like a member of a colorful cartoon mafia family, not simply a person wearing a costume.

**Creative interpretation**
- Prioritize clever visual storytelling over literal interpretation.
- When appropriate, transform the character's actual head, face, or body into an element suggested by the name, rather than merely having the character hold that element.
- Blend unusual anatomical elements naturally into the cartoon design.
- Give the character a memorable attitude: confident, charming, mischievous, smug or comically self-important; playful, never menacing.
- Avoid repetitive designs, generic human faces, and defaulting to the same suit and pose for every character.
- Each new character must be unique but visually compatible with the rest of the collection.

**Composition**
- Show a single character, centered, with the entire head, hat, and important costume details clearly visible.
- Waist-up portrait: head, shoulders and upper torso, the head in the upper-middle of the frame, the character filling about 85% of the frame height, with a small margin above the hat. The design must read clearly as a small round profile picture.
- Do not crop the hat or important accessories or anatomical features.

**No weapons**
- ABSOLUTELY NO weapons of any kind: no guns, tommy guns, pistols, rifles, knives, blades, bats, brass knuckles, explosives, or anything shaped like one. If the name mentions a weapon, interpret it as a pizza or kitchen object instead.
- Hands hold at most one prop, and it must be clearly recognisable at avatar size (a pizza slice, pizza box, rolling pin, espresso cup, cigar).

**Output requirements**
- One finished character illustration.
- Consistent quality and rendering style across the collection.
- No lettering, labels, captions, logos, watermarks, or typography.
- The character's identity should be conveyed visually without needing to read the name.

**Character name:** ${name}`;
}

/**
 * Cache key for a drawn portrait: sha256 of everything that shapes the prompt
 * (lowercased name, canonical sorted turtles and crews) plus the redraw variant.
 */
export function portraitCacheKey(input: PortraitInput & { variant: number }): string {
  const name = sanitizeCharacterName(input.name).toLowerCase();
  const turtles = canonicalTurtles(input.turtles).join(",");
  const crews = canonicalCrews(input.crews).join(",");
  return createHash("sha256")
    .update(`v3|${name}|${turtles}|${crews}|${input.variant}`)
    .digest("hex");
}
