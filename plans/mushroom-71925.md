# mushroom-71925: PFP generator and member card fixes (call 11/29, items D1 to D8)

Repo: pizzadao-org (Next.js, Prisma 7). Code was read at origin/main (detached checkout in the
session scratchpad, `org/`). Source items: `call-1129/action-items.md` D1 to D8, plus
`recording.json` (transcript times below come from the raw file; they run about 2 minutes later
than the action-item table).

## Goal

1. The member hover card (Who is here on `/calls/live`, and everywhere else it is used) is large
   enough and wraps text instead of truncating it (D1).
2. The mafia portrait generator makes flat, 2D, vintage-cartoon characters (D6). They are on the
   same tan paper background as the hand-made crew PFPs (D3), framed so the character fills a round
   avatar (D4), never carry guns or other weapons (D2), and use the X PFP thread as style
   reference (D7b).
3. An admin can import the X PFP thread and set each image as that member's app PFP, confirming
   each match first (D7a).
4. An admin can generate a portrait for a member, and set it as their PFP, on the member's behalf.
   This covers regenerating Bacon Coppola Jr. (D5) and giving PFPs to attendees who have none (D8).

## What I found (evidence)

### The generator

- The "Mafia generator" is `POST /api/mafia-portrait` (`app/api/mafia-portrait/route.ts`), which
  calls `generatePortrait` (`app/lib/mafia-portrait/generate.ts`). The prompt comes from
  `buildPortraitPrompt` (`app/lib/mafia-portrait/prompt.ts`). Three callers use it:
  - the onboarding finale (`app/ui/onboarding/FinaleScene.tsx`);
  - the public `/get-your-mafia-name` page (same component);
  - the PFP composer button "Generate your mafia portrait"
    (`app/profile/[id]/pfp/PfpComposer.tsx`, around line 97). It always sends `variant: 0`.
- Models: setting `ai.imageModels` (`app/lib/ai-image-models.ts`, registry entry at
  `app/lib/settings/registry.ts:2341`). The default is `['gpt-image-1.5', 'gpt-image-1']`.
  `MAFIA_PORTRAIT_MODEL` overrides it.
- In the member PFP flow, the portrait is the PFP base. `allowedBaseKinds` defaults to
  `["mafia", "restyle"]` in the composer, and `availableBases` takes the member's latest
  `MafiaPortrait` by discordId (`app/lib/pfp-assets/compose.ts:121`). A bad portrait therefore
  becomes a bad PFP.

### Bacon's image

I downloaded the portrait Bacon posted in chat at 31:58 (`bacon/bacon2.png` in the scratchpad). It
is the app's own blob file (`<ts>-<rand>-portrait.png`) and it explains D2, D3, D4 and D6:

- It is a 1024x1024 **RGBA PNG and 55% of its pixels are fully transparent**. The prompt only asks
  for "a simple, unobtrusive background", and with `background` left at its default (`auto`),
  gpt-image returned a cutout. In the app it shows on whatever is behind it, never on tan. **This
  is D3.**
- The character is **full-body**: the prompt asks for "a three-quarter or full-body composition".
  With the transparent margin, the character covers about 80% of the canvas and the head is a
  small fraction of it. In a 32px Who is here avatar or the 44px hover-card avatar it reads as
  "very small", and you "cannot tell what's in your hand". **This is D4.** It is a framing
  problem, not a pixel problem: the image is 1024px.
- It holds a **tommy gun**. The prompt invites one: "classic American and Italian gangster
  imagery", "slightly intimidating", attitude "threatening". **This is D2.**
- It looks glossy and **3D-rendered** (specular highlights, a soft drop shadow), with a busted
  cigar. **This is D6.** The prompt never says "flat" or "no 3D".

### The tan background everyone else has

- The hand-made crew PFPs (the 22 files in `public/pfp/*.jpg`, 341x512) and the X thread images
  (1024x1536) share one style: flat vintage poster cartoon, thick dark-brown outlines, flat fills,
  and a tan or parchment paper background. Each one also has the mafia name lettered at the top
  or bottom.
- Sampled background colors: thread images `#EAC79D`, `#E8C488` and `#D3AF7D`; static files range
  from `#E6BF94` to `#EBB65A`. A good target is **`#E8C48E`** ("warm tan paper").
- The dough-ball defaults (`scripts/image-review/dough-ball-prompts.ts`) ask for a "simple flat
  warm cream background", and the default image is `#FEE9C8`. They are close, but lighter.

### Who is here hover card (D1)

- `app/calls/live/LiveCallClient.tsx:456` `PresentSection` renders `PersonLink`, which wraps the
  name in `MemberHoverCard` (`app/ui/profile/MemberHoverCard.tsx`).
- The card is `w-64` (256px). It shows a 44px avatar, and the name, meta line and Discord channels
  line all use `truncate` (`CardBody`, plus `DiscordActivityLine` in
  `app/ui/profile/DiscordActivityBlock.tsx:93`). Long names like "Don Heebie Jeebies 🎺", rank
  plus level, and channel lists get cut.

### X PFP thread (D7)

I pulled it read-only through the public fxtwitter mirror (no X login, nothing posted). The thread
is `x.com/PizzaDAOCrew/status/1965145109126881406`: 23 posts by @PizzaDAOCrew, one image each,
`1024x1536` (one is `853x1280`). Smokey Brasco's post is separate:
`x.com/Smoke_theArtist/status/1965537483812491692`. The local index is in the scratchpad at
`xthread/thread.json` and `xthread/thread-index.txt`.

| # | Mafia name | X handle | Tweet id | Image (append `?name=orig`) |
|---|---|---|---|---|
| 1 | Enforcer Sardines Bufalino | @LoBo_301 | 1965145109126881406 | https://pbs.twimg.com/media/G0WY56ZWMAAJK_m.jpg |
| 2 | Don Malbec | @DonMalbecc | 1965145220850614544 | https://pbs.twimg.com/media/G0WZIwiWUAAsUO8.jpg |
| 3 | Don Snausages | @ShaunoftheSmith | 1965145407337742587 | https://pbs.twimg.com/media/G0WZSpBXsAAX8FH.jpg |
| 4 | Don Diablo | @WilliamTong | 1965145521187905540 | https://pbs.twimg.com/media/G0WZaHbWwAEinpm.jpg |
| 5 | Saucy Saucier | @RothmanSandy | 1965145807424020684 | https://pbs.twimg.com/media/G0WZeFRXoAEinEa.jpg |
| 6 | Oscar Frog | @dark0eth | 1965145940614140026 | https://pbs.twimg.com/media/G0WZxroWYAA3U8i.jpg |
| 7 | Basil Corleone | @RyanCoordinator | 1965146012605141063 | https://pbs.twimg.com/media/G0WZ1keWEAArnW5.jpg |
| 8 | Spicy Pineapple Sorvino | @Lizmej12 | 1965146101079830539 | https://pbs.twimg.com/media/G0WZ62GXYAAO5Rt.jpg |
| 9 | Don Limone | @VincentSkele | 1965146186727473530 | https://pbs.twimg.com/media/G0WZ_MwXIAA2HG8.jpg |
| 10 | Don Volare | @AddressXception | 1965146275529326707 | https://pbs.twimg.com/media/G0WaGOcXEAAqMNv.jpg |
| 11 | Meats Butler | @MetaM00 | 1965146577833787652 | https://pbs.twimg.com/media/G0WaYNJW0AA1Z8l.jpg |
| 12 | Don Pizza Czech | @113kw | 1965146785636331625 | https://pbs.twimg.com/media/G0WajChXMAAj9Wd.jpg |
| 13 | Enzo Pepperoni | @snack_man | 1965146900170240322 | https://pbs.twimg.com/media/G0WaqwIXIAAQ-PO.jpg |
| 14 | Don Scrimmy John | @YoungScrimmage | 1965147398940098833 | https://pbs.twimg.com/media/G0WbGu1XQAAS2hc.jpg |
| 15 | Suya Corleone | @thedrekal | 1965147507010535765 | https://pbs.twimg.com/media/G0WbOXHWAAALYET.jpg |
| 16 | Pineapple Ford Coppola | @BuildwithMc | 1965147678935044145 | https://pbs.twimg.com/media/G0WbYLgWQAA6AUI.jpg |
| 17 | Margherita Ford Coppola | @BTCXsweden | 1965149146421313643 | https://pbs.twimg.com/media/G0Wb0BUW0AAqBay.jpg |
| 18 | Meatballs De Niro | @OscarsVista | 1965151263924125987 | https://pbs.twimg.com/media/G0WeipCWQAAko-_.jpg |
| 19 | Don Menta-Jengibre | @MentaJengibre2 | 1965152637550285071 | https://pbs.twimg.com/media/G0Wfv5gXoAAFnY3.jpg |
| 20 | Queso De Palma | @CheddarQueso3D | 1965165738714693882 | https://pbs.twimg.com/media/G0WrzNHXwAAMTpG.jpg |
| 21 | Anchovies Montana | @pnsibanda | 1965524930076070120 | https://pbs.twimg.com/media/G0byb-tXoAAPmLh.jpg |
| 22 | Jalapeño Pesci | @C_R_X_S_S | 1975648495395578228 | https://pbs.twimg.com/media/G2rpm8cWEAAj3fT.jpg |
| 23 | Pineapple Liotta Jr. | @RussLive215 | 1987614691850608846 | https://pbs.twimg.com/media/G5Vs8NSW8AA0Swo.jpg |
| 24 | Smoky Brasco | @Smoke_theArtist | 1965537483812491692 | https://pbs.twimg.com/media/G0b97O7XQAA3JrE.jpg |

Notes:

- The name lettering sits at the **top** on some images (Anchovies Montana, Smoky Brasco) and at
  the **bottom** on others (static Spicy Pineapple Sorvino, Pineapple Ford Coppola). A fixed crop
  will not work for every image.
- Enzo, at 30:36: "He does have a gun. We later moved away." Some thread images contain guns
  (at least #1). Those must not be used as style references.
- Heebie Jeebies is not in the thread (Enzo, 31:19).
- Many thread members probably already show their art through `public/pfp/<memberId>.jpg`
  (e.g. 12.jpg = Spicy Pineapple Sorvino, 90.jpg = Pineapple Ford Coppola). Those are 341x512
  with lettering, and the round avatar crops through the middle.

### Matching X handles to members

- Possible sources: `XAccount.xUsername` (keyed by discordId, set by X OAuth linking),
  `SocialAccount` rows with `platform = TWITTER` (`handle`, keyed by memberId), and `Member.name`
  (the mafia name, e.g. "Saucy Saucier 🥫").
- Thread posts carry the mafia name, so a normalized name match should catch most rows even with
  no linked X account.

### How a PFP gets set

- Resolution order (`app/lib/pfp.ts` `resolvePfpUrlsAsync`): `MemberPfp.composedUrl`, then the
  static `public/pfp` file, then the assigned dough ball, then the shared default.
- `composeMemberPfp` (`app/lib/pfp-assets/compose.ts`) accepts base `{kind:'upload', url}` when the
  URL is an own blob under `pfp-base/<memberId>/` and the file is not named `restyle-*`. It writes
  `pfp-composed/<memberId>-<hash>.webp`, upserts `MemberPfp` and invalidates the profile summary.
  The importer can reuse it with `layers: []`. The default-pfp job then releases that member's
  dough ball on its next run (`obsoleteAssignments`).

## Approach (phases)

Each phase is its own commit. Phases 1 and 2 are independent of the rest and can ship first.

### Phase 1: hover card (D1)

File: `app/ui/profile/MemberHoverCard.tsx`

- Width: change `w-64 max-w-[80vw]` to `w-80 max-w-[calc(100vw-16px)]` (320px).
- Avatar: 44px to **72px** (`width={72} height={72}`, `h-[72px] w-[72px]`). Add a tan backdrop
  (`bg-[#E8C48E]`) so older transparent portraits still read.
- Name: drop `truncate`. Use `break-words [overflow-wrap:anywhere] font-semibold leading-tight`
  and allow two lines (`line-clamp-2`), with `title={card.name}` for the rare longer case.
- Meta line (level and rank): drop `truncate` and let it wrap.
- Crews: show up to 6 chips (was 4).
- `app/ui/profile/DiscordActivityBlock.tsx:93`: change the channels line from `truncate` to
  `line-clamp-2 break-words`. It is shared with the profile page, which only gains wrapping, and
  that is fine there.
- Placement already re-measures through ResizeObserver, so a taller card flips above correctly.
- Optional, same commit: Who is here avatar 32px to 40px (`LiveCallClient.tsx:452`,
  `h-10 w-10`).
- Tests: add `app/ui/profile/__tests__/MemberHoverCard.test.tsx`. Mock `fetch` with a card that
  has a 60-character name, a rank and 6 crews. Assert the name element has no `truncate` class,
  all 6 crews render, and the avatar is 72px. Keep the existing `UserLink.test.tsx` and
  `AttendeeChips.default-pfp.test.tsx` passing.

### Phase 2: prompt, background, framing, weapons (D2, D3, D4, D6)

**2a. Prompt.** File: `app/lib/mafia-portrait/prompt.ts` (`buildPortraitPrompt`).

Keep the name, accent-color and crew-prop logic. Rewrite the style, composition and attitude
sections:

- **Visual style (D6):** "Flat 2D vintage cartoon in the style of a 1940s to 1950s screen-printed
  poster: thick, even dark-brown outlines; flat solid color fills with at most one simple cel
  shadow tone; limited warm palette; subtle paper grain. NOT 3D, NOT a render, no glossy or
  specular highlights, no gradients, no airbrushing, no drop shadow, no photorealism."
- **Background (D3):** "Solid warm tan paper background, color #E8C48E, with a faint paper
  texture, filling the whole square edge to edge. Never transparent, never white, never a scene."
- **Composition (D4):** replace "three-quarter or full-body" with "Waist-up portrait: head,
  shoulders and upper torso, the head in the upper-middle of the frame, the character filling
  about 85% of the frame height, with a small margin above the hat. The design must read clearly
  as a small round profile picture." Keep "do not crop the hat".
- **Attitude:** remove "slightly intimidating" and "threatening". Use "confident, charming,
  mischievous, smug or comically self-important; playful, never menacing".
- **No weapons (D2):** add a hard rule block modelled on the dough-ball `ROUND_RULES`
  (`app/lib/default-pfp/rules.ts`): "ABSOLUTELY NO weapons of any kind: no guns, tommy guns,
  pistols, rifles, knives, blades, bats, brass knuckles, explosives, or anything shaped like one.
  If the name mentions a weapon, interpret it as a pizza or kitchen object instead. Hands hold at
  most one prop, and it must be clearly recognisable at avatar size (a pizza slice, pizza box,
  rolling pin, espresso cup, cigar)." The crew prop, when there is one, replaces the free prop.
- Keep "no lettering, labels, captions" (decision 3).
- Bump `portraitCacheKey` from `v2|` to **`v3|`**. Every name then draws fresh; old cached
  portraits are never served again for new requests. Existing `MafiaPortrait` rows and saved PFPs
  are untouched.
- Export a `PORTRAIT_BG_HEX = '#E8C48E'` constant and reuse it in phases 1, 2b and 4.

**2b. Generation parameters and post-processing.** File: `app/lib/mafia-portrait/generate.ts`.

- `providerOptions.openai`: add `background: 'opaque'`. Keep `outputFormat: 'webp'` and
  `quality: 'medium'` (decision 6). The AI SDK 7 provider maps `background` and `outputFormat`
  straight onto the API body (`node_modules/@ai-sdk/openai/dist/index.js:2408-2465`).
- New pure helper `app/lib/mafia-portrait/postprocess.ts`, `normalizePortrait(bytes): Promise<Buffer>`,
  using sharp:
  1. `flatten({ background: PORTRAIT_BG_HEX })`. This is the guarantee for D3: even a model that
     ignores `opaque` cannot leave transparency.
  2. Reframe (D4): `trim({ background: PORTRAIT_BG_HEX, threshold: 30 })` to find the character's
     bounding box. If it covers less than about 75% of the canvas height, crop a square around it
     (top-anchored so the hat stays, about 6% padding) and resize back to 1024. Skip the reframe
     if trim fails or the box is degenerate.
  3. Encode webp q90, 1024x1024.
  Upload the normalized buffer, not the raw one.
- Tests: `postprocess.test.ts`. Build a synthetic 1024 RGBA PNG with sharp (transparent margin
  and a small opaque block). Assert the output has no alpha channel (`metadata().hasAlpha` false
  or a fully opaque alpha), the corner pixel is about `#E8C48E`, and the block is larger after
  reframing. No paid calls.

**2c. Weapon check (D2 filtering; decision 4).** New file `app/lib/mafia-portrait/weapon-check.ts`.

- `containsWeapon(bytes): Promise<boolean | null>` makes one cheap vision call through the existing
  gateway-then-OpenAI pattern (`app/lib/ai/structured.ts` / `app/lib/payments/ai-check.ts`; it
  needs an image message part, so extend `generateStructured` with an optional `images` array or
  call `generateText` directly). Model: setting `portrait.weaponCheckModel`, default
  `openai/gpt-4.1-mini`. Schema: `{ weapon: boolean, what: string | null }`. Timeout 15s. Returns
  null on any failure (fail open, see Risks).
- In `generatePortrait`: when the check says weapon, discard the image and redraw once with an
  extra sentence ("The previous attempt showed a weapon. Draw the character with empty hands or a
  pizza slice."). If the second draw also has a weapon, throw `PortraitUnavailable('weapon')`; the
  route already turns that into the 503 fallback. Log `reason: 'weapon'` and record activation
  `portrait_failed` with code `weapon`.
- New settings in `app/lib/settings/registry.ts`, beside `portrait.enabled`:
  `portrait.weaponCheckEnabled` (bool, default on) and `portrait.weaponCheckModel` (string). Add
  them to the registry test.
- Route timing: `app/api/mafia-portrait/route.ts` `maxDuration` 60 to **150**. In
  `generate.ts`, keep `PORTRAIT_TIMEOUT_MS` at 45s per draw, and give up on the retry when more
  than 90s have passed. Client: `FinaleScene.tsx:59` `PORTRAIT_CLIENT_TIMEOUT_MS` 50s to
  **140s**. The composer `fetch` has no timeout, which is fine. The finale already shows a loading
  state; check its copy still makes sense when the wait is longer.

**2d. Tests to update.**

- `app/lib/mafia-portrait/prompt.test.ts`: the cache-key format test, plus new asserts for
  "#E8C48E", "NOT 3D", "Waist-up", "NO weapons", and that "threatening" is absent.
- `app/lib/mafia-portrait/generate.test.ts`: mock `ai.generateImage`. Assert `background:'opaque'`
  is passed, the uploaded bytes went through the post-processor, a weapon result triggers exactly
  one retry, and two weapon results throw `PortraitUnavailable`.
- `app/api/mafia-portrait/route.test.ts`: add the weapon reason path.

### Phase 3: style references from the X thread (D7b; decision 2)

- Add 6 to 8 reference images under `public/pfp-style/ref-<n>.jpg`. They come from the thread
  table above (PizzaDAO's own art), downloaded once by the implementer from `pbs.twimg.com` (a
  free GET).
  - **Use only gun-free ones.** Look at each image; #1 (Sardines Bufalino) has a gun.
  - Crop to a square that excludes the lettering (top or bottom per image), resize to 768, save as
    JPEG q85, about 60 KB each.
  - Record which tweet each came from in `public/pfp-style/README.md`.
- `generate.ts`: when the setting `portrait.styleRefsEnabled` is on (new bool, default on once
  approved), pick 3 refs at random. The `rnd` is injectable for tests. Read them with
  `fs.readFile` (the same pattern as the `static` base in `compose.ts`) and call
  `generateImage({ prompt: { text, images: [ref1, ref2, ref3] }, ... })`. The AI SDK sends that to
  `/v1/images/edits` (verified in `@ai-sdk/openai` 4.0.103: `files != null` takes the edits
  branch, which forwards `background`, `quality`, `outputFormat` and `input_fidelity`).
- Prompt prefix for the ref mode: "The attached images are STYLE REFERENCES ONLY: match their
  flat vintage cartoon rendering, outline weight, palette and tan paper background. Do NOT copy
  their characters, faces, poses, props, or any lettering." Use `inputFidelity: 'low'` (style, not
  likeness).
- Fallback: if the edits call errors with a 400 that is not a refusal, retry once without refs on
  `/images/generations`, so the prompt-only path still works.
- Cost note: each reference adds image input tokens, a few cents per draw at most. Keep the
  existing caps as they are.
- Vercel bundle: confirm `public/pfp-style` is readable through `process.cwd()/public` at runtime,
  as `public/pfp` already is via `hasStaticPfp`. Add `outputFileTracingIncludes` for the route if
  the preview shows ENOENT.
- Tests: in `generate.test.ts`, assert the refs path passes `prompt.images` of length 3 and the
  fallback path passes a string prompt.

### Phase 4: admin import of the X thread (D7a)

**Manifest.** New file `app/lib/pfp-thread/manifest.ts` is a typed constant array of the 24 rows
in the table above: `{ name, handle, tweetId, imageUrl, crop?: 'top'|'center'|'bottom' }`.

- The app never calls X, so there is no API cost and no auth. `pbs.twimg.com` images are fetched
  server-side, and only from that host (an exact host check plus `fetchImageBytes`-style size and
  sniff limits).
- The manifest can also be handed to Metalhead as its "memory" of the thread (the Metalhead side
  is out of scope here).

**Matcher.** New file `app/lib/pfp-thread/match.ts`, `matchThreadEntries(entries)`. For each entry
it returns candidates, best first:

1. `XAccount` where `lower(xUsername) = lower(handle)`, then from its discordId or memberId to the
   member;
2. `SocialAccount` with `platform = TWITTER` and `lower(handle) = lower(handle)` (strip `@`);
3. `Member` whose normalized name equals the normalized mafia name. Normalize by stripping
   emoji/symbols, NFKD, dropping accents (Jalapeño), lowercasing, collapsing spaces, and dropping
   "jr", "jr." and "aka" noise. Skip merged rows (`mergedInto` null).
4. If none of those hit: the top 3 fuzzy name matches (token overlap) as suggestions only, never
   auto-selected.

Each candidate carries `{ memberId, name, discordId, how: 'x'|'social'|'name'|'fuzzy', currentPfp:
{ kind: 'composed'|'static'|'dough'|'default', url } }`. These are pure functions plus one batched
query per source, unit tested with fixtures.

**Admin page.** `app/admin/pfp-thread/page.tsx` plus a client component, gated to Dread Pizza
Roberts only (the same pattern as `app/admin/default-pfp/page.tsx`). One row per manifest entry:

- the thread image;
- three square crop previews (top, center, bottom), rendered client-side with CSS
  `object-position` (no server work), defaulting to the side opposite the lettering;
- the matched member (dropdown of candidates plus a member-id input);
- the member's current PFP;
- a status, and a **"Set as PFP"** button.

Rows whose member already has `MemberPfp.composedUrl` show "Has own PFP" and need an explicit
"Replace" checkbox (decision 7). Nothing is bulk-applied: every row is one admin click
(confirmation). A "Set all confirmed exact matches" button is optional and only covers
`how = x|social|name` rows with no existing composed PFP.

**API.** `app/api/admin/pfp-thread/route.ts`, using the `pfpAdminRoute` wrapper (DPR plus CSRF):

- `GET` returns the manifest with match candidates.
- `POST { tweetId, memberId, crop, replace }`:
  1. look up the manifest row by `tweetId` (the client never sends a URL);
  2. fetch the image (host allowlist, 10 MB cap, sniff);
  3. sharp: square crop at the chosen anchor, then `flatten(PORTRAIT_BG_HEX)`, resize to 1024,
     PNG;
  4. `put('pfp-base/<memberId>/xthread-<tweetId>.png', { allowOverwrite: true })`, which is
     idempotent;
  5. `composeMemberPfp({ memberId, discordId: member.discordId ?? '', base: { kind: 'upload', url
     }, layers: [] })`. If the member has no discordId, pass an empty `ctx` (`UnlockContext` with
     level 0 and no roles) so `loadUnlockContext` is not called with ''. Check that
     `validateLayers([])` passes.
  6. Write one admin audit log line (reuse the existing admin action log if there is one, e.g. the
     one the members-merge admin uses; otherwise `console.info` with tweetId, memberId and the
     admin's discordId).
- No Prisma migration is needed: state is derived from `MemberPfp.baseUrl` containing
  `xthread-<tweetId>`.
- Link the page from the admin index next to "Default PFPs" and "PFP assets".
- Tests: `match.test.ts` (normalization, priority order, merged members skipped). Route test:
  non-DPR gets 403, an unknown tweetId gets 400, an existing composed PFP without `replace` gets
  409, and the happy path calls `put` and `composeMemberPfp` (mocked).

### Phase 5: admin "draw portrait for member" (D5, D8) and a member redraw button

**Admin page.** `app/admin/pfp-members/page.tsx`, DPR only. A list of members who **have no PFP of
their own** (no `composedUrl`, no static file; they show a dough ball or the default), with
filters:

- "attended call X", from a dropdown of recent call recordings via `loadCallAttendees`
  (`app/lib/calls/attendees.ts`), defaulting to the most recent call;
- "attended in the last N days";
- a member search, so a specific member (e.g. Bacon, who *has* a PFP) can be loaded too.

Row actions:

- **Draw portrait** calls `POST /api/admin/pfp-members/portrait { memberId }`. Server side:
  - load the member (name, discordId, turtles, crews from the member cells; check `turtles` /
    `crews` in `app/lib/sheets/member-repository.ts:106`);
  - call `generatePortrait` with the next free variant: count this member's `MafiaPortrait` rows
    under the v3 key (0 to 4) and use that count;
  - store a `MafiaPortrait` row with `discordId` set;
  - limits: the existing global cap `mafia-portrait-global` plus a new admin sub-cap
    `mafia-portrait-admin` (default 40/day in `app/lib/rate-limit.ts`). It is not charged to the
    member's own 5/day.
- **Set as PFP** calls `POST /api/admin/pfp-members/set { memberId, portraitId }`, which runs
  `composeMemberPfp` with base `{kind:'mafia'}` when the member has a discordId (the latest
  portrait is the one just drawn). Without a discordId it copies the portrait to
  `pfp-base/<memberId>/portrait-<id>.webp` and uses `{kind:'upload'}`.
- The admin sees the drawn image before setting it, and can draw again up to the variant limit.

**Member side.** In `PfpComposer.tsx`, add a **"Redraw portrait"** button when `bases.mafia`
exists. It sends `variant` as a local counter 1 to 4, counts against the member's 5/day, and shows
the remaining count. This lets Bacon, or anyone with an old 3D or gun portrait, redraw it
themselves.

**Tests.** Route tests for both admin endpoints (403 for non-DPR, the cap reached, the happy path
with `generatePortrait` and `composeMemberPfp` mocked), and a composer test that the redraw button
sends variant 1.

### Phase 6: ops after merge (needs Snax's OK because it spends OpenAI credit and changes members' PFPs)

1. Snax (or Enzo) checks 3 to 5 sample portraits from `/admin/pfp-members` for style, background,
   framing and weapons, and tunes the prompt text if needed (a prompt-only follow-up).
2. **D7:** open `/admin/pfp-thread`, confirm each of the 24 rows, and set them.
3. **D5:** Bacon Coppola Jr. (discordId `645038423412965406`): in `/admin/pfp-members`, search
   Bacon, use Draw portrait (v3 prompt, so a new image), then Set as PFP. Optionally tell him in
   Discord that he can use Redraw himself.
4. **D8:** filter `/admin/pfp-members` to the 11/29 call. Speakers on that call were Enzo, Heebie
   Jeebies, Scrimmy, Saucy Saucier, Don Diablo, Anchovies Montana, Supreme Nero and Bacon; the
   full attendee list comes from the recording. Draw and set for everyone still on a dough ball or
   the default. Heebie first (he agreed at 29:13), unless Snax would rather use the image Heebie
   says he made himself (decision 8).

## Alternatives considered

- **Background in the prompt only.** Rejected as the only fix: the model returned a cutout even
  with "simple background". `background:'opaque'` plus a sharp `flatten` is deterministic.
- **Fix "tiny" by raising `quality` or `size`.** Rejected as the main fix: the pixels are already
  1024. The problem is framing (full body plus a transparent margin). Prompt framing plus a
  trim-and-reframe step fixes it at no extra cost. `quality: 'high'` remains an option
  (decision 6).
- **Keep the 2:3 poster format with lettered names, like the thread.** It matches the thread
  exactly, but PFPs are round avatars, and lettering gets cut and costs legibility. Rejected for
  the generator (decision 3). The importer crops lettering out.
- **Weapon filtering by keyword only.** It is not possible: the image, not the name, carries the
  gun. A vision check is the only real filter. The OpenAI moderation endpoint does not flag
  cartoon weapons reliably.
- **Commit thread images as `public/pfp/<memberId>.jpg`.** Rejected: it needs a deploy for every
  change, the files are low-res (341x512), and `MemberPfp` already outranks static files. The blob
  plus composer path is the live mechanism.
- **Scrape the thread at runtime through the X API.** Rejected: posting and reading are paid
  (E2), and the thread is frozen. A committed manifest is enough, and a new row can be added in
  code.
- **Style refs from Blob, managed in the admin.** Possible later. Committed files are simpler and
  reviewable.

## Risks

- **Fail-open weapon check.** If the vision call fails, the image is served unchecked. The
  alternative, failing closed, means a gateway hiccup blocks all portraits. Recommend fail open
  plus a log line; Snax can choose fail closed (decision 4).
- **Latency.** Refs, a possible weapon retry and the check can push a draw to 60 to 100s. The
  finale timeout and `maxDuration` are raised. Hobby with Fluid allows up to 300s; confirm the
  project's plan limit on the preview. The finale UX copy may need a "this can take a minute"
  line.
- **Cost.** Refs add input tokens, the weapon check adds about $0.001, and a weapon retry doubles
  one draw. All of it stays under the existing global cap (300/day) and the new admin cap.
  `portrait.dailyCap` can lower that further.
- **Cache-key bump.** New visitors redraw names that were cached before (one-time spend). This is
  intended.
- **Wrong member match in the import.** Mitigated: there are no auto-applies, every row is
  confirmed by an admin, there is a replace guard, and the file naming makes it idempotent and
  reversible (the member can Remove in the composer; the admin can re-set).
- **Reframe heuristic mis-crops** an unusual character (a tall hat, a wide prop). Mitigated by the
  thresholds (it only reframes when the subject covers less than 75% of the canvas) and the
  top-anchored crop. Unit tests cover the geometry, and the phase 6 sample review catches the
  rest.
- **Existing transparent portraits and PFPs** made before the fix stay transparent until redrawn.
  The hover-card tan backdrop softens this. A backfill (flatten every `pfp-composed` image whose
  base is a pre-v3 portrait) is a possible follow-up, not part of this plan.
- **Prompt-injection surface** is unchanged: still only the sanitized name, plus fixed maps.
- **Rights.** The thread art is PizzaDAO's own and was posted publicly by @PizzaDAOCrew. Smokey's
  image came from her own post; she said "Love my Pizza Mafia PFP", which is fine.

## Verification

Local, with no paid calls:

- `npx vitest run --changed origin/main --maxWorkers=3` while working. Before merge, run
  `npx vitest run --maxWorkers=3` once, plus `npx tsc --noEmit` and `npm run lint`.
- Unit tests as listed per phase. Every OpenAI, gateway and Blob call is mocked.
- A post-processor sanity script (no API): run `normalizePortrait` on the scratchpad copy of
  Bacon's image (`bacon/bacon2.png`) and check the output has a tan background, is a 1024 square,
  and that the character is bigger than in the source.

Vercel preview (via `/ship`; deploys only through `vercel-deploy`):

- `/calls/live` while a call is live (or the storybook-like fixture page if there is one). Hover a
  long-named member: the card is 320px, the name wraps, and nothing is cut. Check at a 375px-wide
  viewport (the card stays inside the viewport and flips above near the bottom). Run
  `/mobile-check`.
- `/admin/pfp-thread` loads as DPR, shows 24 rows with match candidates, and returns 403 for
  others. **Do not click Set on the preview** if the preview shares the prod DB; check the env
  first. If it does, Snax does the sets on prod after merge.
- Portrait generation on the preview **only with Snax's OK** (it spends OpenAI credit). If he
  approves, draw 2 or 3 test names (including one weapon-ish name such as "Tommy Gunn Tortellini")
  from `/admin/pfp-members` and look at the results: flat, tan, waist-up, no gun.
- Check the function logs (`VERCEL_TOKEN="$(vercel-token)" vercel inspect <url> --logs`) for
  ENOENT on `public/pfp-style` and for duration.

## Decisions for Snax

1. **Tan color:** `#E8C48E` warm tan paper, sampled from the thread, with a faint paper texture.
   OK, or match the lighter dough-ball cream `#FEE9C8`?
2. **Thread images as style references** (edits endpoint, 3 random gun-free refs per draw): a few
   cents and about 10 to 20s more per draw, but much closer to the hand-made look. Recommend yes,
   behind the `portrait.styleRefsEnabled` toggle.
3. **Name lettering on generated portraits:** recommend no lettering (round avatars), even though
   the thread images have names.
4. **Weapon check:** a vision check after each draw, one redraw on a hit, then fall back. Recommend
   yes, and fail open when the check itself errors. Fail closed instead?
5. **Framing:** waist-up, like the thread (recommended), or keep three-quarter/full-body?
6. **Quality:** keep `medium` (recommended; the "tiny" issue is framing), or `high` (about 4x the
   cost)?
7. **Thread import vs existing PFPs:** skip members who already saved their own composed PFP unless
   the admin ticks Replace (recommended)? Members whose art is only a static `public/pfp` file get
   the higher-res thread image without asking.
8. **Heebie Jeebies:** draw a new one, or use the one he says he made himself (ask him for the
   file)?
9. **D8 scope:** only the 11/29 attendees, or everyone who attended in the last 30 days and still
   has a dough ball or the default? The admin cap is 40/day either way.
10. **Who presses the buttons:** Snax as DPR does the phase 6 imports and draws, or grant Enzo
    access (the pages are DPR-only as planned)?

## Snax's decisions (2026-11-29)
- Do NOT draw new PFPs for the thread members. The thread images guide the generator's style (phase 3) AND each thread member's app PFP is set to their thread image (phase 4 import, admin confirms each match).
