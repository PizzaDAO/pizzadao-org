# sausage-31207: Community Call host checklist cleanup and call automation

Source: the 2026-11-29 Community Call host-checklist walkthrough (action items A1 to A16, E2, E3).
Code base: pizzadao-org at origin/main `a7e4bdbb`. RSVPizza: `rsv-pizza` origin/master.

## Goal

1. Rewrite the `calls.hostChecklist` setting so it reflects every change Snax made on the call (A2 to A15).
2. Automate the steps Metalhead or the site should own:
   - A1: post the call on X.
   - A6: the hosts-chat reminder waits for the tweet and links it.
   - A7: ping city Telegram chats where people are awake.
   - A10: point the missions segment at the kitchen.
   - A11: Global Pizza Party progress comes from RSVPizza.
   - A13: Metalhead posts the calendar reminder.
   - E3 (later phase): post new PFPs to the X thread.
3. Every new behaviour ships **off by default** behind a setting, and each switch has an env kill
   switch in `app/lib/settings/toggles.ts`. Previews never post (the `VERCEL_ENV === 'production'`
   gate, as in `live-announce.ts`).

Out of scope:
- A12 (the updates button) is already built in PR #481.
- A16 and B2 (better action-item extraction) are separate work.
- T1 (the treasury page) is separate work.
- A14 (Metalhead runs the announcements and brainstorming segments) was a low-confidence "maybe".
  The step stays on the checklist; see decision D9.

## What exists today (findings)

**Checklist**
- `app/lib/calls/host-checklist.ts` parses one step per line: `time | step | note`. A `#` starts a
  comment line, and the list is capped at 60 steps.
- `LiveCallClient.tsx` (`HostChecklist`) renders the steps with tick boxes stored in localStorage.
- The closing-song button attaches to the first step whose step or note contains the song name
  (`calls.closingSongCrew`, default "Amore"). Otherwise it goes on the last step.
- PR #481 (open) puts "Play Metalhead's updates" on the **first** step whose `step + note` matches
  `/metalhead|updates|announcement/i`. Any earlier line that contains one of those words steals the
  button. The proposed text below avoids those words before the crew-updates step.
- The registry default (`registry.ts:1729`) holds only the first 8 steps. Production has the full
  run of show . I could not read the production value. The steps
  below are reconstructed from the call notes, so check the times.

**Announcements**
- `live-announce.ts` handles the "we're live" post. It is idempotent per call through a
  `CallLiveAnnounce` row.
- It posts once to Discord and queues Telegram posts through the city mirror outbox
  (`telegram/city-posts.ts`, kinds `live` and `liverem`). Sends go through the rsv.pizza proxy
  (`telegram/rsv-client.ts`).
- The Telegram targets are `calls.liveTelegramCityKeys` (which already includes the hosts chat),
  plus **one random city** from `calls.liveRandomCityKeys`, with no repeats across recent calls.
- For X, it only **returns the text for the host to copy**. Nothing is posted to X.
- It runs on the recorder heartbeat: `/api/calls/recorder/live-state`, then `liveTickForSession`,
  then `liveAnnounceTick`.

**Hosts chat (A6)**
- The pizza.party hosts chat gets the same `live` post at announce time. That is usually before any
  stream link exists, which is why it had no tweet link on the call.

**Metalhead and the X account**
- Metalhead is the `DISCORD_BOT_TOKEN` bot, so the app can post in the voice channel's text chat
  through `postDiscordMessage` (channel id = the voice channel id). The recorder does not need to
  change.
- The call welcome (`welcome.ts`) already shows the "wait for the stream link, then post" pattern.
- `app/lib/x-oauth.ts` plus `/api/x/callback` is member account linking only (OAuth 2 PKCE, read
  scopes). Nothing in the app posts to X.

**Data sources**
- Upcoming Discord events: `app/lib/newsletter/sources/events.ts` (`gatherEvents` and
  `selectEvents`) already lists the guild's scheduled events. Reuse it for the calendar reminder.
- RSVPizza GPP data: `GET https://api.rsv.pizza/api/gpp/events?limit=2000` is **public** (no key)
  and cached for 300 s. It returns `{ events, total }`.
  - Each event has `name` ("Global Pizza Party <City>"), `city`, `country`, `region`, `timezone`
    (IANA), `date`, `guestCount`, `approved` and `underbossStatus`. Rejected, hidden, cancelled and
    test parties are already filtered out for public callers.
  - Read today: 662 events in total, 550 dated 2026 and 112 dated 2027, all 112 still `pending`.
- Telegram city directory: `cityGroups()` gives `cityKey`, `title`, `country`, `region` and
  `hasChat`, but **no time zone**.
  - In rsv-pizza, `cityKey` is `lower(trim(<city part of "Global Pizza Party X">))`
    (`helpers/underbossScope.ts:cityKeyFromPartyName`).
  - So the public GPP events give `cityKey` to IANA time zone with no change to rsv-pizza.
- Migrations: `prisma/migrations/<ts>_<name>/migration.sql`, applied to Neon prod by hand before
  merge (`npx prisma migrate deploy` with `DATABASE_URL_UNPOOLED`).

## X API cost (E2): research, 2026-11-29

Source: X's own pricing page (docs.x.com/x-api/getting-started/pricing), checked against third-party
summaries.

- **Pay-per-use only.** You buy credits up front and each request deducts from the balance. The old
  Basic plan was retired (third-party sources say subscribers were moved to pay-per-use after
  2026-06-01). There is no general free tier.
- **Post create: $0.015** per request.
- **Post create with a URL: $0.20** per request. This price was raised on 2026-04-20.
- "User Interaction: Create" (likely reposts and likes): $0.015. X does not say explicitly that it
  covers reposts.
- Post read: $0.005. User read: $0.010.
- Free credits: $20 after saving a card and making a first purchase, and the first auto-recharge can
  be matched up to $50. X calls the pricing provisional ("subject to change").

**Cost for this task:**
- One amplification post per weekly call: $0.015 for a plain post or quote, $0.20 if the stream URL
  is in the text. That is at most about $0.87 a month.
- E3 (PFP replies) costs about $0.015 per reply. Image upload pricing is not listed; check the
  Developer Console before building that phase.

**Recommendation:**
- Buy the minimum credit pack (about $5 to $10) for the crew account's developer app, with
  auto-recharge **off**. The app also enforces a hard monthly post cap.
- Prefer a **quote post** of the stream tweet when the stream link is a `/status/<id>` URL. That is
  plain text plus `quote_tweet_id`, so it should cost $0.015. Verify on the first post that X does
  not bill it as a URL post.
- Fall back to a plain post containing the URL ($0.20) only for `/i/broadcasts/<id>` links, which
  cannot be quoted by id.
- **Ship the free fallback first** (Phase 1): an X "intent" link that opens a prefilled post or
  repost for the host in one click. It costs nothing and needs no API keys.

---

## 1. Proposed `calls.hostChecklist` text

Format: `time | step | note`. The times are my reconstruction; keep Snax's real times if they differ.

Changes from the list Snax read on the call:

| Item | Change |
|---|---|
| A2 | "Play the pizza collection" removed |
| A3 | "Announce in Discord, Telegram and X" removed (folded into the first step's note) |
| A4 | The livestream check moved to the top, right after starting the stream (it can't be checked before the stream exists) |
| A5 | "Reply to the announcement tweet" removed |
| A8 | "Announce the call date and that it is recorded" removed |
| A9 | "Welcome new attendees" removed |
| A10 | Missions now points to the kitchen |
| A11 | Pizza party progress now comes from RSVPizza |
| A15 | POAP and the POAP raffle removed |

The amplification step (A1), the hosts chat (A6) and the city chats (A7) stay, with notes that say
what is automatic.

**Updates button check:** no line above the crew-updates step contains "metalhead", "updates" or
"announcement". So the PR #481 button lands on the crew-updates step. The closing-song button lands
on the "Amore" step.

### 1a. Paste now (Phase 0, true today, no code needed)

```
0 min | Start the X stream and paste its link on this page (or with /live) | Discord, Telegram and the pizza collection start by themselves
0 min | Check that the livestream looks good
1 min | Amplify the stream on X from the crew account | /live gives the text to copy
3 min | Pizza party hosts chat reminder | Goes out by itself when the call starts (no X link yet)
4 min | Ping a few city Telegram chats where it is daytime | Some city chats already get the live post
5 min | Start the main section
6 min | Missions: send people to #the-kitchen and pizzadao.org/missions
8 min | Global Pizza Party progress: read the count from RSVPizza (rsv.pizza/gpp)
10 min | Play the crew updates from Metalhead | Use the button below, or /metalhead updates in Discord
14 min | Calendar reminder: this week's calls at pizzadao.org/calls
15 min | Treasury update
17 min | Proposals
19 min | Announcements and brainstorming topics
25 min | Close the call and play Amore | Then the back room (not recorded)
```

### 1b. Final text, once all phases are on (update the notes as each phase ships)

```
0 min | Start the X stream and paste its link on this page (or with /live) | Discord, Telegram and the pizza collection start by themselves
0 min | Check that the livestream looks good
1 min | Amplify the stream on X | Posts by itself once the stream link is set; else use the Post on X button
3 min | Pizza party hosts chat reminder | Waits for the X post and links it
4 min | City Telegram chats | Chats where it is daytime get a ping by themselves
5 min | Start the main section
6 min | Missions: go to the kitchen | Post the kitchen link to the call chat with the button
8 min | Global Pizza Party progress (RSVPizza) | The count shows here; post it to the call chat with the button
10 min | Play the crew updates from Metalhead | Use the button below
14 min | Calendar reminder | Post this week's calls to the call chat with the button
15 min | Treasury update
17 min | Proposals
19 min | Announcements and brainstorming topics
25 min | Close the call and play Amore | Then the back room (not recorded)
```

Also change the **registry default** (`registry.ts`, `calls.hostChecklist`) to text 1a, and update
the `registry.test.ts` expectation (`stringContaining('0 min | Start the X stream')`).

**Optional hardening for PR #481** (still open). Match `/crew updates/i` on the step text first, then
fall back to the existing regex. That stops a future note containing "Metalhead" from stealing the
button. This is a one-line change plus a test, in PR #481 or in Phase 0.

---

## 2. Phases (each phase is a small PR; all new behaviour is off by default)

Shared rules for every phase:
- Each switch gets a `boolSetting` with `confirmOn` and an env kill switch in `toggles.ts`, named
  `CALL_<NAME>_ENABLED`.
- Only a production deploy posts (`liveAnnounceMayPost`).
- Discord posts use `allowed_mentions: { parse: [] }`.
- Every external call has a timeout and never throws into the heartbeat.
- New strings go in `messages/en.json`, `es.json` and `fr.json`.

### Phase 0: checklist text (setting change plus a tiny PR)

1. Snax pastes text 1a into Admin > Settings > `calls.hostChecklist` in production. I am not doing
   this; it is his call.
2. PR: set the registry default to 1a and update `registry.test.ts`. Optionally include the PR #481
   matcher hardening.

### Phase 1: "Post on X" intent links (A1 fallback, free, no keys)

New pure module `app/lib/calls/x-intent.ts`:
- `xIntentLinks(streamLink, text)` returns `{ post?: string; repost?: string; quote?: string }`.
  - `post`: `https://x.com/intent/post?text=<enc text>&url=<enc stream>`.
  - When `normalizeStreamLink` gives a `/status/<id>` URL, also return
    `repost: https://x.com/intent/retweet?tweet_id=<id>`.
  - Use only `normalizeStreamLink` output. Never pass arbitrary URLs.

Live view and checklist:
- `live-view.ts`: for hosts with a checklist, add `xAmplify: { text, post, repost } | null`. Build it
  from `calls.liveAnnounceXTemplate` (rendered with `renderTemplate` and `buildVars`) and the
  session's stream link (`streamLinkFor`). It is null with no stream link.
- `LiveCallClient.tsx` `HostChecklist`: show "Post on X" and "Repost" buttons (`<a target=_blank
  rel=noopener>`) on the first step matching `/amplif|on x/i` (step text only). Show nothing when
  `xAmplify` is null.
- New setting `calls.xIntentButtonsEnabled` (bool, off).

Optional: in `live-announce.ts`, append the intent link to `calls.liveStreamAskTemplate` through a
new `{xIntent}` placeholder when a stream link exists.

Tests: `x-intent.test.ts` (status vs broadcast vs bad links, encoding) and a live-view field test.

### Phase 2: Global Pizza Party progress from RSVPizza (A11)

New module `app/lib/rsv/gpp-progress.ts`:
- `fetchGppProgress({ year, fetchImpl, env })` calls `GET {RSV_PIZZA_API_URL ||
  https://api.rsv.pizza}/api/gpp/events?limit=2000`, with `next: { revalidate: 300 }` and a 6 s
  timeout.
- Validate with zod (only `name`, `country`, `date`, `approved`, `underbossStatus`, `guestCount`).
  Page with `offset` while `events.length < total`.
- Count the events whose `date` falls in `year`, in the event's `timezone` or UTC. Return
  `{ year, parties, countries, approved, guests, lastYearParties }`. Any failure returns null.
- Pure `formatGppProgress(p, template)` uses the template setting `calls.gppProgressTemplate`. The
  default is
  `🍕 Global Pizza Party {year}: {parties} parties in {countries} countries so far (last year: {lastYear}). Host one: {link}`.

Settings:
- `calls.gppProgressEnabled` (bool, off).
- `calls.gppProgressYear` (int; 0 = this year if before the party date, else next year).
- `calls.gppProgressLink` (default `https://rsv.pizza/gpp`; confirm the URL, decision D6).
- `calls.gppProgressCountStatuses` (`all` | `approved`; decision D6).

Live view: for hosts, add `gppProgress: string | null` and render it on the step matching
`/pizza party/i`.

Alternative considered: a dedicated `GET /api/gpp/stats?year=` in rsv-pizza. It is cleaner and
smaller on the wire, but it is a cross-repo PR. Revisit if the events list grows past about
2,000 rows.

Tests: parsing, year filtering (UTC boundary), paging, failure returns null, template.

### Phase 3: Metalhead posts to the call chat from the checklist (A10 kitchen, A13 calendar, A11 progress)

One generic mechanism instead of three one-off features.

New setting `calls.hostChecklistPosts` (multiline text, default empty, so off):
- One line per post: `match | message`. A checklist step whose step text contains `match` (any
  case) gets a "Post in call chat" button.
- Placeholders:
  - `{kitchen}`: `<#calls.kitchenChannelId>`.
  - `{missions}`: `https://pizzadao.org/missions`.
  - `{calendar}`: this week's calls, from `gatherEvents(now, 7)` in `newsletter/sources/events.ts`,
    rendered as `• <name>: <t:unix:F>` lines (Discord time tags, so each reader sees local time),
    capped at 10, plus the pizzadao.org/calls link.
  - `{gpp}`: the Phase 2 line.
  - `[[ ]]` marks an optional part, as in `renderTemplate`.
- Suggested value:
  ```
  kitchen | 🔥 New missions and work are in the kitchen: {kitchen}. Check yours at {missions}
  pizza party | {gpp}
  calendar | 📅 Coming up this week:\n{calendar}
  ```

Other new settings: `calls.kitchenChannelId` (channelSetting) and `calls.hostChecklistPostsEnabled`
(bool, off).

New module `app/lib/calls/chat-posts.ts`:
- `parseChecklistPosts(raw)`.
- `postsForSteps(steps, posts)`, which returns the step index and post index for each match.
- `renderChecklistPost(post, ctx)`.
- `sendChecklistPost({ sessionId, channelId, postIndex })`, with a one-minute cooldown per session
  and post (copy the cooldown in `closing-song.ts`) and a production-only gate.

New route `app/api/calls/live/post/route.ts`:
- POST `{ sessionId, postIndex }`, with the same auth as `/api/calls/live/song` (signed in, safe
  write, live host).
- The server re-reads the message from settings by index; it never takes text from the client.
- It posts with `postDiscordMessage({ kind: 'bot', channelId: live.channelId, botToken })` and
  `allowed_mentions: { parse: [] }`.

UI: `live-view.ts` exposes `checklistPosts: Array<{ stepIndex, postIndex, label }>` for hosts, and
`LiveCallClient.tsx` renders the button under the matching step (the same pattern as `songButton`).

Option for "Metalhead should post" without a click (decision D5): add an optional third field,
`match | message | auto@<minutes>`. The heartbeat tick then posts it once at N minutes after
start, claimed in a small `CallChecklistPost` table. Defer this until the buttons have been used on
one call.

Tests: parsing, matching, rendering (an empty calendar drops the `[[ ]]` part), route auth and
cooldown, preview returns `not-configured`.

### Phase 4: time-zone-aware city Telegram pings (A7)

This replaces the "one random city" with "N cities where it is daytime".

New module `app/lib/calls/awake-cities.ts`:
- `cityTimezones(env)` fetches the GPP events list (shared with Phase 2's fetch and cache) and
  builds a map from `cityKeyFromPartyName(name)` to `timezone`. The function is ported in 6 lines
  and must match rsv-pizza exactly. Setting overrides in `calls.liveCityTimezones` (lines
  `city key = Area/City`, validated with `isValidTimezoneId` from `city-timezone.ts`) win.
- `pickAwakeCities(pool, tzByKey, now, { fromHour, toHour, count, recent, fixed, random })` is pure.
  - Keep the cities whose local hour is in `[fromHour, toHour)`. Leave out the fixed groups and the
    groups with no known time zone.
  - Then pick `count` of them with the existing no-repeat logic, by calling `pickRandomCity`
    repeatedly.
- The pool is `calls.liveRandomCityKeys`. When that is empty and `calls.liveAwakeUseDirectory` is
  on, use every directory group with `hasChat` from `cityGroups()`.

Settings:
- `calls.liveAwakeCitiesEnabled` (bool, off).
- `calls.liveAwakeFromHour` (default 9) and `calls.liveAwakeToHour` (default 22).
- `calls.liveAwakeCityCount` (default 3, max 10).
- `calls.liveAwakeUseDirectory` (bool, off).
- `calls.liveCityTimezones` (text, empty).

Change `live-announce.ts` `runLiveAnnounce`:
- When `liveAwakeCitiesEnabled` is on, pick with `pickAwakeCities` instead of `pickRandomCity`.
- Store the picks on the claim row and pass them as `extraCityKeys`.
- Keep `randomCityKey` (first pick) for compatibility.

Migration `<ts>_live_awake_cities`: add `CallLiveAnnounce.extraCityKeys String[] @default([])`.
- `recentRandomCities` reads both columns.
- `enqueueMirror` already accepts `extraCityKeys` for the `live` kind.

Tests:
- Hour-window edges.
- DST: a Sunday 13:00 ET call gives Europe and the Americas, but not Asia.
- No-repeat.
- Unknown time zone is skipped.
- Override wins.
- An empty result falls back to no extra city (never to the old random city in a sleeping zone).

### Phase 5: hosts-chat reminder waits for the tweet and links it (A6)

Settings:
- `calls.liveHostsChatWaitEnabled` (bool, off).
- `calls.liveHostsChatCityKey` (the hosts chat's city key).
- `calls.liveHostsChatTemplate`. Default: `🍕 Community Call is live. Please repost and reply: {tweetLink}[[ Join: {eventLink}]]`.
- `calls.liveHostsChatWaitMinutes` (default 15).
- `calls.liveHostsChatWithoutTweet` (bool, default true: after the wait, post without the link).

When the switch is on:
1. `targetCityKeys('live')` leaves out the hosts chat key, so the immediate post skips it.
2. On each `liveAnnounceTick`, if the row has no `hostsChatQueuedAt`, look for the tweet link: the
   Phase 6 `xPostUrl` first (Metalhead's post), else a `/status/` stream link (decision D3).
3. When there is a link, or the wait has passed, claim with a conditional `updateMany` on
   `hostsChatQueuedAt: null`. Then call `enqueueMirror({ kind: 'livehost', extraCityKeys: [hostsKey], ... })`
   and kick the outbox.

`city-posts.ts`:
- Add the kind `livehost` (it fits `VarChar(16)`), mapped to the `telegram.cityPostsEnabled` toggle.
- Its target is only the hosts key.

Migration `<ts>_live_hosts_chat`: `CallLiveAnnounce.hostsChatQueuedAt DateTime?`.

Tests:
- The link arriving later.
- The wait expiring with and without the without-tweet option.
- Never posting twice (concurrent ticks).
- Previews post nothing.
- When the switch is off, today's behaviour is unchanged.

### Phase 6: Metalhead posts on X (A1, paid; after Snax buys credits and supplies keys)

New module `app/lib/x/post.ts`:
- `createXPost({ text, quoteTweetId? }, { env, fetchImpl })` calls `POST https://api.x.com/2/tweets`
  with **OAuth 1.0a user context** (HMAC-SHA1 signing in about 40 lines with `crypto`, no new
  dependency).
- Env vars, all Production only: `X_POST_API_KEY`, `X_POST_API_SECRET`, `X_POST_ACCESS_TOKEN`,
  `X_POST_ACCESS_SECRET` for the posting account. Never log them.
- Returns `{ ok, id, url } | { ok: false, code: 'not-configured' | 'rejected' | 'payment' | 'rate-limited' | 'uncertain' }`.
  A 402 or credit error maps to `payment`. Never auto-retry `uncertain`.
- Alternative considered: OAuth 2 user tokens with `tweet.write` and `offline.access`. They expire
  every 2 hours and rotate their refresh token, so they would need encrypted token storage in the
  database and a refresh race guard. OAuth 1.0a access tokens for one bot account do not expire, so
  they are simpler and safer here.

New module `app/lib/calls/live-x-post.ts`:
- `runLiveXPost(row)` runs from `liveAnnounceTick`.
- Conditions: the switch is on, the row has a stream link, there is no `xPostClaimedAt`, the session
  is under 60 minutes old, and the monthly cap has not been reached.
- Claim with a conditional update, then post:
  - a quote post (`calls.liveXPostTemplate` text plus `quote_tweet_id`) when the stream link is
    `/status/<id>`;
  - otherwise text with the URL (only if `calls.liveXPostAllowUrl` is on, because it costs $0.20).
- Store `xPostId` and `xPostUrl`. On a definite failure, release the claim; on `uncertain`, keep it.
- Post a one-line result to `calls.liveStreamAskChannelId`. On failure that line includes the
  Phase 1 intent link.

Settings:
- `calls.liveXPostEnabled` (bool, off, env `CALL_LIVE_X_POST_ENABLED`).
- `calls.liveXPostTemplate`. Default: `🍕🤙 PizzaDAO Community Call is live now. Come hang out!`
- `calls.liveXPostAllowUrl` (bool, off).
- `x.maxPostsPerMonth` (int, default 10). It is counted from the new `XPost` log table, which
  Phase 7 also uses.

Migration `<ts>_live_x_post`:
- `CallLiveAnnounce.xPostClaimedAt`, `xPostId` and `xPostUrl`.
- New table `XPost(id, kind, sourceId @unique per kind, tweetId, costClass, createdAt)` for the cap
  and an audit trail.

Tests: signature against X's published OAuth 1.0a example vector, error mapping, claim and cap, the
quote vs URL choice, previews never call X.

### Phase 7 (optional, later): bots post new PFPs to the X thread (E3)

Only start this once the generator is dialled in (D2, D4 and D6 in the call notes are still open).

- When a member's new PFP is approved or set (hook into the PFP finalize path in
  `app/lib/default-pfp/` or the image-review approval), and the member has a linked X handle (from
  the existing X OAuth link) and opted in, Metalhead replies to `pfp.xThreadTweetId` with the image
  and `@handle`.
- It uses `createXPost` with `reply.in_reply_to_tweet_id` and `media.media_ids` (upload through
  `POST /2/media/upload`; check its pricing in the Developer Console first).
- Settings: `pfp.xThreadPostEnabled` (off), `pfp.xThreadTweetId`, `pfp.xThreadTemplate`, and an
  opt-in checkbox on the PFP page. It is never on by default, because it tags a person on a public
  network.
- Shares the `XPost` cap and log.

## Files to change (summary)

| Phase | Files |
|---|---|
| 0 | `app/lib/settings/registry.ts`, `registry.test.ts` (and the PR #481 matcher in `LiveCallClient.tsx`) |
| 1 | new `app/lib/calls/x-intent.ts` (+test); `live-view.ts`; `LiveCallClient.tsx`; `registry.ts`; `messages/*.json` |
| 2 | new `app/lib/rsv/gpp-progress.ts` (+test); `live-view.ts`; `LiveCallClient.tsx`; `registry.ts`; `messages/*.json` |
| 3 | new `app/lib/calls/chat-posts.ts` (+test); new `app/api/calls/live/post/route.ts` (+test); `live-view.ts`; `LiveCallClient.tsx`; `registry.ts`; `toggles.ts`; `messages/*.json` |
| 4 | new `app/lib/calls/awake-cities.ts` (+test); `live-announce.ts` (+test); `registry.ts`; `toggles.ts`; `prisma/schema.prisma`; migration |
| 5 | `live-announce.ts`; `telegram/city-posts.ts` (+tests); `registry.ts`; `toggles.ts`; schema; migration |
| 6 | new `app/lib/x/post.ts`, `app/lib/calls/live-x-post.ts` (+tests); `live-announce.ts`; `registry.ts`; `toggles.ts`; schema; migration |
| 7 | new `app/lib/pfp/x-thread.ts`; PFP finalize hook; PFP page opt-in; settings; uses the `XPost` table |

## Risks

- **Double posts.** Each automated post has a database claim: the existing `CallLiveAnnounce` row
  plus conditional updates on new timestamp columns, and the outbox's `(kind, sourceId, cityKey)`
  uniqueness. Tests cover concurrent ticks.
- **Previews share the prod database and bot tokens.** Every new path checks `VERCEL_ENV ===
  'production'` before claiming or posting.
- **X cost or billing surprises.** Pricing is "provisional". The URL tier costs $0.20. Controls:
  auto-recharge off, the `x.maxPostsPerMonth` cap, a quote post by default, and the URL post off by
  default. A `payment` error falls back to the intent link and tells the hosts.
- **X key leak.** Keys are Production-only env vars, never logged, and never sent to the client.
- **Waking people at night or spamming city chats.** Hour window, count cap, no-repeat, and the
  proxy's per-city floor. Fail closed: an unknown time zone means no ping.
- **cityKey derivation drifts from rsv-pizza.** The override setting covers mismatches. Add a test
  that uses rsv-pizza's examples.
- **The RSVPizza public API changes or grows.** Zod validation, paging, and null meaning "no
  number" rather than a wrong number. The progress line is just hidden.
- **Hosts chat delayed too long.** The wait cap (15 min) and the without-tweet fallback.
- **Checklist button collisions.** Matching on the step text only, and the PR #481 hardening.
- **The prod checklist differs from my reconstruction.** Snax checks the times before pasting.

## How to verify

Per phase:
- Run the tests: `npx vitest run --changed origin/main --maxWorkers=3` while working, then the full
  `npx vitest run --maxWorkers=3` and `npx tsc --noEmit` once before merge.
- Run `npx prisma validate`.
- For migration phases, apply the migration to a Neon branch first, then to prod by hand before
  merge.

Vercel preview checks (with `vercel-deploy`; previews never post):
- **Admin > Settings:** every new setting is shown, defaults off or empty, `confirmOn` text appears
  when toggling, and a bad `calls.liveCityTimezones` line is rejected.
- **/calls/live** with a live Community Call session (or the existing live-view fixtures): the
  checklist renders text 1a.
  - The updates button sits on "Play the crew updates from Metalhead" and the song button on
    "Amore".
  - Phase 1: the intent links open a prefilled X composer.
  - Phase 2: the progress line shows a real count (about 112 for 2027 today).
  - Phase 3: the post buttons appear and return "not configured" on the preview.
- Mobile check of the checklist card (`/mobile-check`), because the buttons add width.

Production rollout, one switch per call:
- Turn on one switch before a Sunday call and watch the outbox (`TelegramGroupPost` rows),
  Discord, and the X account.
- Phase 4: dry-run first by logging the picks for one call with the switch still feeding nothing.
  A `calls.liveAwakeDryRun` bool is suggested.
- Phase 6: one manual test post from a hidden test session, then check the X Developer Console
  charge ($0.015 vs $0.20) before leaving it on.

## Decisions Snax must make

- **D1 (X account and spend):** Which X account amplifies: @PizzaDAO itself (a quote of its own
  stream tweet) or the crew/bot account? OK to buy about $5 to $10 of X API credits with
  auto-recharge off and a cap of 10 posts a month? Without this, Phase 6 is skipped and the free
  Phase 1 intent link covers A1.
- **D2 (amplification form):** A quote post ($0.015) or a plain post with the stream URL ($0.20)?
  Should Metalhead also repost?
- **D3 (which tweet the hosts chat links):** Metalhead's amplification post, or the PizzaDAO stream
  tweet? How long to wait (15 min?), and post without a link after that, or skip?
- **D4 (awake cities):** The hour window (09:00 to 22:00 local?) and how many chats per call (3?).
  The pool: the curated `calls.liveRandomCityKeys`, or every city group in the directory?
- **D5 (post buttons vs automatic):** Should the kitchen, calendar and pizza-party posts be host
  buttons (recommended to start), or should Metalhead post them on its own at fixed minutes?
- **D6 (GPP progress):** The year to count (2027), which statuses count (all non-rejected parties,
  currently all 112 "pending", or only approved), whether to compare with last year (550), and the
  public link (rsv.pizza/gpp or globalpizza.party).
- **D7 (calendar reminder content):** Is it "this week's Discord events" (with local times) plus
  pizzadao.org/calls, or something else (for example "add the Community Call to your calendar")?
- **D8 (checklist):** Confirm the times and wording of text 1a, and paste it into production
  settings. Should the livestream check go before "Start the stream", or right after it as proposed?
- **D9 (A14):** Leave "Announcements and brainstorming topics" with the host for now (proposed), or
  scope a Metalhead segment?
- **D10 (E3):** Defer the PFP X-thread replies until the generator is fixed (proposed)? Members must
  opt in before being tagged.
- **D11 (build order):** Proposed order: 0, 1, 2, 3, 4, 5, then 6 when credits exist, then 7 later.

## Decisions (2026-11-29)
- Checklist text: applied to prod directly. Do NOT change the registry default.
- X: intent "Post on X" button only; no X API, no credits for now (Phase 6 and 7 are not built).
- Global Pizza Party count: OFF until early spring (no parties yet). Phase 2 is not built.

## What this PR builds
- Phase 1: "Post on X" and "Repost" buttons (`calls.xIntentButtonsEnabled`), on the checklist step about X.
- Kitchen link button on the missions step (`calls.kitchenButtonEnabled`, `calls.kitchenChannelId`, `calls.kitchenPostTemplate`),
  following the calendar button pattern of PR #482. This is a small fixed-purpose version of Phase 3; the generic
  `hostChecklistPosts` mechanism, and its calendar and progress posts, are not built.
- Phase 4: daytime city pings (`calls.liveAwake*`, `calls.liveCityTimezones`). Time zones come from the public
  Global Pizza Party event list (not the count) with the override setting winning; unknown zones are skipped.
- Phase 5: hosts-chat reminder that waits for the call tweet (`calls.liveHostsChat*`). Only a `/status/` stream link counts as the
  tweet (there is no X post of our own without the API). The kind `livehost` is new.
- Migration `20270109090000_call_automation`: `CallLiveAnnounce.extraCityKeys` and `hostsChatQueuedAt` (additive; apply to prod by hand before merge).
