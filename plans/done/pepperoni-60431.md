# pepperoni-60431: Hackathon tracker (Metalhead + pizzadao.org)

Source: the community call of 2026-11-29 (action items C1a to C1e and C2). A member raised the need for someone
to track the hackathons that get posted in Discord and mentioned on calls; the proposal was that Metalhead and
pizzadao.org track them, research them online, post upcoming ones, tag the right roles, list them as missions and
give teams a space on Discord. C2 adds: monitor a public crypto-grants Telegram channel (t.me/cryptograntwire).

Snax asked for all of it. This plan covers all of C1 and C2 in 5 phases. Every phase ships dark.
Every part that posts or pings is off by default, and nothing reaches Discord until a reviewer approves it.

## 1. Goal

1. **Collect** hackathons from four places:
   - Discord messages in channels we choose.
   - Recorded calls (summary, action items, chat links).
   - The CryptoGrantWire Telegram channel.
   - Online listings (Devpost API, plus a link-domain list).
2. **Queue** each new hackathon as a *candidate* in `/admin/hackathons`. An admin approves, edits, merges or rejects
   it. Nothing is posted before that.
3. **Publish** approved hackathons:
   - on a public `/hackathons` page and a detail page `/hackathons/[slug]`;
   - as one Discord post each (with buttons), pinging the roles the approver chose;
   - with timed reminders before registration and submission close.
4. **Teams.** Members say "I'm in" or "looking for a team", start a team, or join one, on the site or from the
   Discord buttons. Each team gets a private Discord thread that the bot keeps in sync with the roster.
5. **Submissions.** A team records its project (repo, demo, submission link). Metalhead posts a deadline countdown
   and a checklist in the team thread. When a submission is confirmed, it completes the "Hack with PizzaDAO"
   mission on pizzadao.org.

Out of scope: running our own hackathon (that is the lane mission "Run a hackathon" in `app/lib/lanes/seed-data.ts`),
C3 (ETHGlobal partnership), C5 (a member's Base team). Grants from CryptoGrantWire are captured but not posted (see D3).

## 2. What exists today (findings)

| Area | Finding | Use it for |
|---|---|---|
| Missions | `Mission` is `level`/`index` based. Each member has one `MissionCompletion` per mission. Level 0 = "Anytime" bonus missions (`ANYTIME_LEVEL`, `REQUIRED_MISSION_WHERE` ignores them). `createAnytimeMission()` in `app/lib/admin-missions.ts` creates one inactive, with reward 0 and `verifierKey: 'manual'`. Verifiers are registered in `app/lib/mission-verify/verifiers.ts` (`VERIFIERS`). Event hooks use `emitMissionEvent(discordId, '<event>')` in `app/lib/mission-verify/events.ts` (example: `crew-task-event.ts`). Approvals, holds (new account, previously rejected), PEP payout and the audit trail all exist already. | One "Hack with PizzaDAO" Anytime bonus mission with an auto verifier `hackathon_submitted` (D4). |
| Buddy system | `app/lib/buddy/thread.ts` `createPrivateThread()` makes a private thread (type 12, invitable false), adds the members, and posts an intro. It is careful about errors (`uncertain` = never repost blindly). It uses the `discord.buddyChannelId` setting. | Team threads. Generalize it into `app/lib/discord-threads.ts`, or call it as is and add `addThreadMember` / `removeThreadMember`. |
| Approval cards | Two card systems exist with claim, render hash and edit: `CallReviewCard` and `CrewTaskProposalCard` (`app/lib/call-tasks/cards.ts`). The mission review cards use `mr:` custom ids, routed in `app/lib/discord-interactions/handle.ts`. | Optional admin review card in a private channel (Phase 2). The public post buttons use an `hk:` prefix. |
| Settings / toggles | `app/lib/settings/*`: `SettingDef` with `confirm` on turn-on. `toggles.ts` gives env kill switch > read failure OFF > saved > env default. **Preview deploys ignore saved rows** (they share the prod DB). Channel ids are `discord.<x>ChannelId` settings, resolved through `app/lib/settings/channels.ts`. | `app/lib/settings/hackathon-settings.ts`, every switch default off. |
| Discord REST | `app/lib/discord-rest.ts` `postDiscordMessage` / `editDiscordMessage` (handles rate limits). The bot has the **MessageContent** privileged intent enabled (the recorder uses it for voice chat capture and trivia). So REST `GET /channels/{id}/messages` returns message content to the same bot token. | Polling the channels we watch from a Vercel cron. The recorder needs no change. |
| Recorder (Railway) | A gateway bot. `trivia-forward.ts` is the forwarder pattern (channel allowlist from remote config). | Alternative to polling; not chosen (section 4.1). |
| Calls | `CallRecording.summary`, `actionItems`, chat lines. The per-call hook pattern is `proposeTasksForRecording` (`app/lib/call-tasks/run.ts`), called from the ingest route and swept by `/api/cron/followups`. It is idempotent through `sourceKey`, with a max of 3 attempts. AI goes through `generateStructured()` (`app/lib/ai/structured.ts`, AI Gateway with OpenAI fallback). | `extractHackathonsForRecording()` with the same shape. |
| Telegram | Only *outbound* posting (the rsv.pizza send proxy, `TelegramGroupPost`) and the login bot. Nothing reads Telegram. | The public web preview scrape (section 4.3). |
| Announce | The weekly community call announcement already has a "👨‍💻 Hackathons" agenda slot (`app/lib/announce/message.ts`). | Phase 2 (optional): list the approved upcoming hackathons in that slot. |
| Admin pages | Client page + `/api/admin/<x>` route, guarded by `app/lib/admin-guard.ts`. Example: `app/admin/buddies/page.tsx`. | `/admin/hackathons`. |
| Migrations | `prisma/migrations/<yyyymmddhhmmss>_name`. The latest is `20270107090000_redemption_codes`. | `20270108090000_hackathons` (or whatever is next at implementation time). |
| Known issue | `GET /guilds/{id}/channels` times out in prod (TASKS.md `discord-guild-channels-timeout`). | Never list guild channels at runtime. Use configured channel ids only. |

### Source feasibility (checked 2026-11-29)

- **CryptoGrantWire** (`t.me/cryptograntwire`, a public grants news channel).
  - The public web preview `https://t.me/s/cryptograntwire` returns HTML, about 20 posts per page, each with
    `data-post="cryptograntwire/<n>"` (latest about 3976) and `<time datetime>`.
  - `?before=<n>` pages backwards. The channel posts about every 2 h.
  - The content is mostly grants, governance proposals and awards, with some competitions and hackathons (for example
    "Gensyn Delphi Agent Arena Competition ... register on DoraHacks").
  - So a hackathon-vs-grant classifier is required.
  - The operator also publishes `https://sovereignsignal.substack.com/feed` (RSS, a weekly "GrantsWatch" digest). It is a cleaner backup source.
- **Telegram Bot API** cannot read a channel unless the bot is added as an admin. That is not our channel, so it is out.
  An MTProto "userbot" (gramjs with a personal account session) would work. It needs a person's phone number and a
  long-lived session secret, which goes against Telegram's terms for automation, so it is **not recommended**.
- **Devpost**: `https://devpost.com/api/hackathons?status[]=upcoming&status[]=open&search=<q>` returns JSON
  (title, url, `submission_period_dates`, themes, prize, registrations, organization). It has no auth.
  The `themes[]=Blockchain` filter returned 0, so search terms are used instead (`web3`, `crypto`, `blockchain`, `AI agents`).
- **ETHGlobal** (`ethglobal.com/events`) returned 403 to curl. **DoraHacks**' API returned 405. Neither has an official
  API. Treat them as *link domains* (recognised when someone posts a link, and unfurled via OG tags if the fetch works).
  Do not crawl them. Re-check ETHGlobal from a Vercel function at implementation time. If it is reachable, add it as a
  source behind its own setting.

## 3. Data model (additive migration)

```prisma
enum HackathonStatus { CANDIDATE APPROVED REJECTED ARCHIVED }
enum HackathonKind { HACKATHON GRANT BOUNTY OTHER }
enum HackathonSource { DISCORD CALL TELEGRAM DEVPOST RSS MANUAL MEMBER }
enum HackathonTeamStatus { FORMING ACTIVE SUBMITTED WITHDRAWN }

// One hackathon (or a captured grant). Candidates are rows in CANDIDATE; nothing public reads them.
model Hackathon {
  id                 String          @id @default(cuid())
  slug               String?         @unique @db.VarChar(80)  // set on approval
  status             HackathonStatus @default(CANDIDATE)
  kind               HackathonKind   @default(HACKATHON)
  title              String          @db.VarChar(160)
  organizer          String?         @db.VarChar(120)
  url                String          @db.VarChar(500)          // canonical event page (https only)
  urlKey             String          @unique @db.VarChar(300)  // normalized host+path, the dedupe key
  summary            String?         @db.VarChar(1000)         // our own short text, not copied posts
  online             Boolean?
  location           String?         @db.VarChar(120)
  startsAt           DateTime?
  endsAt             DateTime?
  registrationEndsAt DateTime?
  submissionEndsAt   DateTime?
  prizeText          String?         @db.VarChar(200)
  tags               String[]        @default([])
  teamMax            Int?                                      // team size cap, if the event has one
  aiConfidence       String?         @db.VarChar(8)            // high | medium | low (candidates)
  pingRoleIds        String[]        @default([])              // chosen at approval, must be in the allowlist
  decidedBy          String?
  decidedAt          DateTime?
  rejectReason       String?         @db.VarChar(200)
  mergedIntoId       String?                                   // a merged duplicate points at the survivor
  // Discord announcement (one per hackathon)
  postChannelId      String?
  postMessageId      String?
  postThreadId       String?                                   // forum post / discussion thread
  postClaimedAt      DateTime?
  postedAt           DateTime?
  postHash           String?         @db.VarChar(64)           // edit only when the render changed
  postError          String?         @db.VarChar(300)
  createdAt          DateTime        @default(now())
  updatedAt          DateTime        @updatedAt
  sightings          HackathonSighting[]
  interests          HackathonInterest[]
  teams              HackathonTeam[]
  reminders          HackathonReminder[]

  @@index([status, submissionEndsAt])
}

// Where we saw it. Evidence for the reviewer + idempotency for every source.
model HackathonSighting {
  id          String          @id @default(cuid())
  hackathonId String?
  source      HackathonSource
  sourceRef   String          @db.VarChar(200) // discord:<ch>:<msg> | call:<recId>:<n> | tg:cryptograntwire/3976 | devpost:31108 | rss:<guid> | manual:<cuid>
  sourceUrl   String?         @db.VarChar(500) // jump link to the message / post (Discord links only for admins)
  excerpt     String?         @db.VarChar(400) // trimmed; never whole messages
  byDiscordId String?                           // who posted / mentioned it (credit: "spotted by")
  extracted   Json?                             // model output for this sighting
  seenAt      DateTime        @default(now())
  hackathon   Hackathon?      @relation(fields: [hackathonId], references: [id], onDelete: SetNull)

  @@unique([source, sourceRef])
  @@index([hackathonId])
}

model HackathonInterest {                // "I'm in" / "looking for a team"
  hackathonId  String
  discordId    String
  memberId     String?
  lookingForTeam Boolean @default(true)
  skills       String[] @default([])   // builder | designer | pm | marketing | any (fixed list)
  note         String?  @db.VarChar(200)
  createdAt    DateTime @default(now())
  hackathon    Hackathon @relation(fields: [hackathonId], references: [id], onDelete: Cascade)
  @@id([hackathonId, discordId])
}

model HackathonTeam {
  id              String              @id @default(cuid())
  hackathonId     String
  name            String              @db.VarChar(60)
  captainDiscordId String
  status          HackathonTeamStatus @default(FORMING)
  open            Boolean             @default(true)  // anyone may join vs. captain approves
  lookingFor      String[]            @default([])
  pitch           String?             @db.VarChar(500)
  threadChannelId String?
  threadId        String?
  threadClaimedAt DateTime?
  threadError     String?             @db.VarChar(300)
  projectName     String?             @db.VarChar(120)
  repoUrl         String?             @db.VarChar(500)
  demoUrl         String?             @db.VarChar(500)
  submissionUrl   String?             @db.VarChar(500)
  submittedAt     DateTime?
  confirmedBy     String?             // admin who confirmed the submission (mission gate, D4)
  confirmedAt     DateTime?
  result          String?             @db.VarChar(200) // "2nd place, $2,000" etc.
  createdAt       DateTime            @default(now())
  updatedAt       DateTime            @updatedAt
  hackathon       Hackathon           @relation(fields: [hackathonId], references: [id], onDelete: Cascade)
  members         HackathonTeamMember[]
  @@index([hackathonId, status])
}

model HackathonTeamMember {
  teamId    String
  discordId String
  memberId  String?
  hackathonId String                 // denormalized for the "one active team per hackathon" rule
  role      String?  @db.VarChar(40)
  status    String   @default("ACTIVE") // REQUESTED | ACTIVE | LEFT | REMOVED
  joinedAt  DateTime @default(now())
  leftAt    DateTime?
  team      HackathonTeam @relation(fields: [teamId], references: [id], onDelete: Cascade)
  @@id([teamId, discordId])
  @@index([discordId])
}
// + partial unique index in SQL: UNIQUE (hackathonId, discordId) WHERE status IN ('ACTIVE','REQUESTED')
//   (same trick as BuddyPair's one-active-pair index).

model HackathonReminder {                // dedupe for timed posts, one row per (hackathon, kind, target)
  id          String   @id @default(cuid())
  hackathonId String
  kind        String   @db.VarChar(24) // reg_3d | sub_72h | sub_24h | kickoff
  target      String   @db.VarChar(40) // "main" | team id
  sentAt      DateTime?
  claimedAt   DateTime?
  messageId   String?
  hackathon   Hackathon @relation(fields: [hackathonId], references: [id], onDelete: Cascade)
  @@unique([hackathonId, kind, target])
}

model HackathonEvent {                   // append-only audit
  id          Int      @id @default(autoincrement())
  hackathonId String?
  teamId      String?
  actor       String   // discord id | system:<what>
  kind        String   // candidate | approved | rejected | merged | edited | posted | post_dry_run | interest | team_created | joined | left | thread_created | submitted | confirmed | reminder
  via         String   // web | discord | cron | admin
  data        Json?
  at          DateTime @default(now())
  @@index([hackathonId, at])
  @@index([teamId, at])
}

model HackathonSourceState {             // cursors per source
  key       String   @id   // discord:<channelId> | tg:cryptograntwire | devpost | rss:<host> | calls
  cursor    String?        // last message id / post number / ISO time
  lastRunAt DateTime?
  lastError String?  @db.VarChar(300)
  stats     Json?
}
```

Why a single `Hackathon` table with a `CANDIDATE` status, and no separate candidate table: approving keeps the same
id, so sightings, merges and the audit stay attached. Public reads always filter `status = APPROVED`
(one helper, `publicHackathonWhere`).

**URL normalization (`urlKey`):**
1. Lowercase the host and strip `www.`.
2. Drop the query string (except where the id is in it), the fragment and any trailing `/`.
3. Map known hosts to their event root:
   - `*.devpost.com` → the subdomain;
   - `ethglobal.com/events/<slug>/...` → `ethglobal.com/events/<slug>`;
   - `dorahacks.io/hackathon/<slug>/...` → its root.

A sighting with a URL that matches an existing row attaches to that row. A sighting without one gets a fuzzy match
against open candidates and approved rows (title similarity + same month). A fuzzy match is only *suggested* as a merge
in the queue, never merged automatically.

## 4. Sources (C1a, C1b, C2)

All of them run in one cron, `/api/cron/hackathons` (every 30 min, `cron-auth.ts`). Each source has its own setting
`hackathons.source.<x>Enabled` (default off), a `HackathonSourceState` cursor, a time budget, and no throwing:
one failing source never blocks the others. Sources only create **candidates**.

Shared pipeline (`app/lib/hackathons/ingest.ts`):

1. **Prefilter (no AI).** Pass if any of these hold:
   - the text has a link to a known hackathon domain: `devpost.com`, `ethglobal.com`, `dorahacks.io`, `devfolio.co`,
     `taikai.network`, `akindo.io`, `hackquest.io`, `buidlbox.io`, `encode.club`, `lablab.ai`, `gitcoin.co`,
     `questbook`, `superteam.fun/earn`, and `lu.ma` with "hack" in the text;
   - the text matches `\b(hackathon|buildathon|hack ?week|hacker house|game jam|build(er)? (sprint|competition))\b`.

   Everything else is ignored and never stored.
2. **Dedupe** on `(source, sourceRef)`, then on `urlKey`.
3. **Extract** with `generateStructured()` and a zod schema:
   - `{ isHackathon, kind, title, organizer, url, startsAt, endsAt, registrationEndsAt, submissionEndsAt, online, location, prizeText, tags[], confidence }`;
   - fill-only: dates must parse and fall within -30 / +365 days, and the URL must be https;
   - give it the post text plus, when allowed, the OG title and description of the link (`app/lib/mission-verify/unfurl.ts` can be reused for safe fetching).
   - Model: the cheap structured model already used for call tasks (setting `hackathons.model`).
   - If `isHackathon` is false and `kind` is not GRANT or BOUNTY, store nothing. If `kind` is GRANT, store it with kind GRANT (D3).
4. **Upsert** the `Hackathon` (CANDIDATE) plus a `HackathonSighting`, write an audit event, and bump the admin queue
   count. A new sighting of an already APPROVED hackathon only attaches as evidence. It never re-posts.

### 4.1 Discord messages (C1a)
- Setting `hackathons.watchChannelIds` (allowlist of channel ids, for example #hackathons, #general, #dev, #builders).
  Public channels only. The admin UI warns if a channel id is a private one.
- The cron calls `GET /channels/{id}/messages?after=<cursor>&limit=100` for each channel, at most 3 pages per run.
  The first run sets the cursor to "now minus 14 days".
- It skips bots and webhooks, except a configured list of feed bots (if people use RSS bots).
- It stores only the excerpt of messages that pass the prefilter, with `byDiscordId` set to the author ("spotted by" credit).
- Also: anyone can react with a 🧑‍💻 (or another configured) emoji on a message to force-queue it. This is optional
  and needs a reaction read, so it is deferred to Phase 2b.
- **Alternative considered:** forwarding from the recorder gateway (the `trivia-forward.ts` pattern) is real-time, but
  every change needs a Railway deploy and it couples the hackathons feature to the recording service. Hackathons are
  not time-critical, so a 30-minute poll is enough. Chosen: REST poll.
- **Member submit:** a `/hackathon suggest url:<link>` slash command plus a "Suggest a hackathon" form on `/hackathons`
  (logged-in). Both create a `MEMBER` sighting.

### 4.2 Calls (C1a)
- `extractHackathonsForRecording(recordingId)`, modeled on `proposeTasksForRecording`:
  - It runs after the summary exists: from the ingest hook, plus a sweep in `/api/cron/hackathons` over calls from
    the last 7 days that do not have a `HackathonSourceState` entry `call:<id>`.
  - It feeds the model only *visible* segments (`visibleSegments`, so redacted speakers and lines stay hidden), plus
    chat links and action items that match the prefilter.
  - Source ref: `call:<recordingId>:<n>`. The excerpt is a short line of the published call summary, shown only to reviewers.
  - It respects `isCrewExcluded` / post filters, like the call tasks do.
- Spoken mentions often have no URL. Those candidates show "needs link" in the queue and cannot be approved without
  one (D7).

### 4.3 CryptoGrantWire (C2) — recommendation
- **Use the public web preview** `https://t.me/s/cryptograntwire`:
  - fetch every 2 h (the channel's cadence), then parse each `.tgme_widget_message` into post number, datetime, text
    and links;
  - process only posts greater than the cursor; the first run backfills 2 pages;
  - send a normal browser UA and a 10 s timeout; on any parse failure, log `lastError` and stop, never retry in a loop.
- Keep the parser in `app/lib/hackathons/sources/telegram-preview.ts`, test it against a saved HTML fixture, and make it
  generic (`channel` param). That way other public channels can be added through the setting
  `hackathons.telegramChannels` (default `["cryptograntwire"]`).
- **Backup:** the RSS feed `sovereignsignal.substack.com/feed`, parsed with the same pipeline. It is off by default
  and is turned on if t.me changes its markup.
- **Ask the channel's operator** whether they offer a JSON feed or API. The posts say "Hub id lido:...", which
  suggests a structured grants hub exists behind it. That would be better than scraping (D2).
- Not recommended: a Telegram bot (it cannot read a channel we do not admin) or an MTProto userbot (personal account
  session, terms risk).

### 4.4 Online research (C1b)
- **Devpost API** search with terms from setting `hackathons.devpostQueries`
  (default `["web3","blockchain","crypto","ethereum","solana","AI agents"]`), status upcoming or open, once a day.
  - Map `submission_period_dates`, `url`, `organization_name`, `prize_amount` (strip the HTML), themes.
  - The results are structured, so no model call is needed.
  - Still candidates only. A per-day cap (`hackathons.devpostMaxPerDay`, default 10) keeps the queue small.
- **Link domains** (ETHGlobal, DoraHacks, Devfolio ...) are covered when anyone posts them (4.1 and 4.3).
- **Not doing** in this task: crawling ETHGlobal or DoraHacks, or an LLM web-search agent. Both are fragile and costly.
  If wanted, a later "research" job could use an AI Gateway model with web search once a week, still creating only
  candidates (D8).

## 5. Admin approval queue (repo rule: sends need Snax's OK)

`/admin/hackathons` (admin guard; Snax plus the role list in setting `hackathons.adminRoleIds`, default DPR-only):

- Tabs: **Queue** (CANDIDATE, newest first, with a source badge and confidence), **Upcoming** (APPROVED, future
  deadline), **Past**, **Rejected**, **Sources** (each source's state, last run, last error, a run-now button that
  is dry-run on preview).
- Each candidate card shows:
  - the extracted fields, editable;
  - the sightings (the excerpt, the Discord jump link, the t.me post link, "spotted by @x");
  - duplicate suggestions with a **Merge** button.
- Actions:
  - **Approve**: needs a URL and a submission deadline (or "unknown, ask organizer"). The approver also picks the ping
    roles from the allowlist and whether to post now or on save;
  - **Reject** (with a reason);
  - **Merge into**;
  - **Add manually** (paste a URL; it unfurls and pre-fills).
- **Post preview:** the exact Discord message and buttons, rendered as text, with the people and roles it would ping
  and a ping count.
- Approving writes the slug (from the title, unique) and an audit event. Posting is a separate step with its own
  toggle (section 6), so approval also works while posting is off: the hackathon appears on the site only.
- Optional (Phase 2): a review card in a private admin channel (`discord.hackathonReviewChannelId`) with
  Approve and Reject buttons (`hk:a:<id>`, `hk:r:<id>`), copying the `CrewTaskProposalCard` claim/hash/edit pattern.
  Off by default.

## 6. Discord posting (C1c)

Settings (`app/lib/settings/hackathon-settings.ts`, area `hackathons`):

| Key | Default | Notes |
|---|---|---|
| `hackathons.enabled` | false | Master switch for `/hackathons` public pages and member actions. |
| `hackathons.postEnabled` | false | Toggle in `TOGGLES` with env kill switch `HACKATHON_POST_ENABLED`; `confirm` text on turn-on. Off → "post" writes a `post_dry_run` event with the rendered text. |
| `discord.hackathonsChannelId` | "" | Where approved hackathons are posted. Forum channel recommended (D5). |
| `discord.hackathonTeamsChannelId` | "" | Text channel that holds private team threads. |
| `hackathons.pingRoleAllowlist` | [] | Roles an approver may ping (e.g. a self-assign "Hackers" role, dev crew). Never @everyone/@here. |
| `hackathons.maxRolePingsPerWeek` | 3 | Hard cap; beyond it the post goes out without role pings. |
| `hackathons.remindersEnabled` | false | Toggle + env kill switch `HACKATHON_REMINDERS_ENABLED`. |
| `hackathons.teamThreadsEnabled` | false | Toggle + env kill switch. |
| `hackathons.source.*Enabled` | false | Per source (discord, calls, telegram, devpost, rss). Reading only, no posting, but still default off. |

The announcement (`app/lib/hackathons/discord-post.ts`):
- **Forum channel:** `POST /channels/{forum}/threads` with `{ name: title, message: { content, components } }` gives one
  post per hackathon, and its comments become the discussion.
- **Text channel:** post a message, then start a public thread on it.
- **Content:** the title, organizer, dates (as Discord `<t:unix:R>` timestamps), online or location, prize, link, the
  `pizzadao.org/hackathons/<slug>` link, the "spotted by @x" credit (no ping: `allowed_mentions.users = []`),
  and the role mentions (`allowed_mentions.roles = pingRoleIds`).
- **Buttons:** `hk:in:<id>` "I'm in", `hk:lft:<id>` "Looking for a team", `hk:new:<id>` "Start a team",
  `hk:teams:<id>` "See teams" (ephemeral list with Join buttons `hk:join:<teamId>`).
- **Edits:** the post is edited, hash-gated like the call review cards, when the details or the team count change
  ("3 teams, 11 hackers").
- **Claiming:** `postClaimedAt` stale after 10 min, and `uncertain` failures are never reposted blindly
  (copy the semantics of `buddy/thread.ts`).
- **"Tag people":** besides roles, the approver can tick members from a suggested list to ping. The list has:
  - members who said "I'm in" on earlier hackathons;
  - members whose profile skills match the tags (if a skills field exists; otherwise only the interest history).

  These are user mentions in `allowed_mentions.users`, capped at 10 per post. This is the "buddy-system-style"
  part: suggested matches, and a human picks.
- **Reminders** (cron, `HackathonReminder` dedupe):
  - registration closes in 3 days (main post comment);
  - submission closes in 72 h and 24 h (each team thread, and the main post);
  - only for APPROVED rows with dates; no role pings in reminders, only team-thread members.
- **Call agenda tie-in (optional, Phase 2):** the weekly announcement's "👨‍💻 Hackathons" slot lists the next 3 approved
  hackathons (titles and short links) with no pings, behind `hackathons.announceListEnabled` (default false).
  Metalhead's `/metalhead updates` call segment could read the same list.
- **Slash command** `/hackathon` (in `commands.ts`):
  - `list` (upcoming, ephemeral);
  - `join name:<autocomplete>`;
  - `team create|join|leave`;
  - `submit` (opens a modal: project, repo, demo, submission URL);
  - `suggest url:`.

  Command registration is a separate, explicit step, like `/task` was.

## 7. Missions integration (C1d)

How missions work: a fixed level ladder plus level-0 "Anytime" bonus missions. A mission is completed **once per
member**, not once per event.

**Recommendation (D4):** one Anytime bonus mission, **"Hack with PizzaDAO"**: "Join or form a PizzaDAO team for a
hackathon and submit a project".
- It is created with `createAnytimeMission()` (inactive, reward 0) through a seed script or the admin button. Then
  `verifierKey = 'hackathon_submitted'` and `bonusReward` (Snax picks, e.g. 500 PEP) are set in the existing
  `/admin/missions` editor.
- New auto verifier `hackathon_submitted` in `verifiers.ts`:
  - it passes when the member is ACTIVE on a team with `submittedAt` set **and** `confirmedAt` set (an admin confirmed
    the submission link is real);
  - its params are `{ minTeams: 1 }`.
- Event hook: `emitMissionEvent(discordId, 'hackathon_submitted')` for every team member when an admin confirms. Add
  the event to the `events.ts` map.
- The existing holds (new account, previously rejected) and the PEP ledger apply unchanged.
- The `/missions` page Anytime section gets a small "Open hackathons" block under this mission: the next 3 approved,
  with links to `/hackathons/<slug>`.

Alternative: one `Mission` row per hackathon (level 0, `Hackathon.missionId`).
- Pros: it literally shows each hackathon as a mission.
- Cons:
  - it clutters the Anytime list;
  - every row pays its own `bonusReward`, so PEP is paid per hackathon (farmable);
  - missions are never deleted, only deactivated;
  - the level and index ladder is the wrong shape for dated events.

Possible later: repeatable missions are not supported today. "Ship 3 hackathon projects" could be a second mission
with `minTeams: 3`.

## 8. Team formation (C1e)

Web: `/hackathons/[slug]` (needs `hackathons.enabled`; logged-in for actions):
- **I'm in / looking for a team**:
  - upserts `HackathonInterest` with skills (a fixed chip list) and a note;
  - "Hackers looking for a team" shows member cards (name, PFP, skills) to logged-in members only.
- **Start a team:**
  - the user enters a name, a pitch, what the team is looking for, and open or approval;
  - the creator becomes captain;
  - a member may be in at most one active team per hackathon (partial unique index);
  - `teamMax` is enforced when it is set.
- **Join:**
  - open team: joins immediately;
  - otherwise `REQUESTED`: the captain gets a Discord DM or a notification with Accept and Decline buttons
    (`hk:acc:<teamId>:<discordId>`), and there is also an Accept button on the team page.
- Leave, captain transfer, captain removes a member, and withdraw the team.
- The captain can **invite** an interested member. That member gets a notification, nothing public.

Discord team space (D5, D6):
- When the team is created (with `teamThreadsEnabled` on), the bot creates a **private thread** in
  `discord.hackathonTeamsChannelId`, named `🍕 <team> · <hackathon>` (100 chars max). It adds the captain, and on each
  join it runs `PUT /channels/{thread}/thread-members/{user}`. A leave or a removal runs `DELETE`.
- The first message covers the hackathon dates, the links, the submission checklist, and "use /hackathon submit when
  you ship".
- Generalize `createPrivateThread` into `app/lib/discord-threads.ts` with `addThreadMember` / `removeThreadMember`.
  The buddy code keeps its current behaviour, and its tests guard that.
- The bot needs Create Private Threads, Send Messages in Threads and Manage Threads (to remove members) on that channel.
  Check this on the admin Sources tab with a permission check (`discord-permissions.ts`).
- Alternative: a private channel per team (a category of channels). Heavier, it hits the server's 500-channel limit,
  and it needs Manage Channels. Not recommended unless teams want voice. They can use the existing call or voice
  channels.
- Telegram groups were ruled out on the call ("I don't think you can build group chats on Telegram").

Buttons and commands share one service, `app/lib/hackathons/teams.ts`, so the web and Discord paths are the same code
with the same rules and audit.

## 9. Submissions (C1e)

- Team page **Submission** card:
  - project name, repo URL, demo URL, the official submission URL (the Devpost or ETHGlobal project link), a short
    description;
  - https only, validated with the existing proof-link helpers (`mission-verify/proof-links.ts`).
- **Checklist** (static, per hackathon, editable by an admin): registered on the organizer site, every member on the
  organizer's team page, repo public, demo video, submitted before `<deadline>`.
- **Metalhead help (light):**
  - the countdown reminders in the team thread (section 6);
  - a "Draft our project write-up" button: from the pitch, the repo README (GitHub API, public repos only) and the
    hackathon tracks, the AI drafts a 150-word description and a "what we built / how / next" outline. The draft goes
    only to the team page, editable, and is never posted anywhere. Behind `hackathons.writeupHelperEnabled`,
    default off (D9).
- **Submitted** → status `SUBMITTED` → it appears in the admin "Confirm submissions" list. **Confirm** sets
  `confirmedAt`, emits the mission event, and (with posting on) posts one celebratory line in the hackathon's
  discussion thread.
- **Result**: an admin or the captain records the placing or prize. Past hackathons on `/hackathons` show the PizzaDAO
  teams, their projects and their results (a showcase, and also good marketing-site material later).

## 10. Files

New:
- `prisma/migrations/2027010809xxxx_hackathons/migration.sql` (the tables above plus the partial unique index), and the `prisma/schema.prisma` additions.
- `app/lib/hackathons/`:
  - `types.ts`, `url-key.ts`, `prefilter.ts`, `extract.ts` (AI), `ingest.ts`, `dedupe.ts`;
  - `sources/discord.ts`, `sources/calls.ts`, `sources/telegram-preview.ts`, `sources/devpost.ts`, `sources/rss.ts`;
  - `discord-post.ts`, `reminders.ts`, `teams.ts`, `submissions.ts`, `view.ts` (public-safe DTOs), `access.ts`.
- `app/lib/discord-threads.ts` (generalized from `buddy/thread.ts`).
- `app/lib/settings/hackathon-settings.ts` (and register it in `registry.ts` and `toggles.ts`).
- `app/lib/discord-interactions/hackathon.ts` (the `hk:` buttons, the modal and the `/hackathon` command).
- `app/api/cron/hackathons/route.ts` (sources + reminders + post retries; a `mode` query like `buddies`).
- `app/api/admin/hackathons/route.ts`, `[id]/route.ts` (approve, reject, merge, edit, post), `sources/route.ts`, `teams/[id]/confirm/route.ts`.
- `app/api/hackathons/route.ts` (public list), `[slug]/route.ts`, `[slug]/interest/route.ts`, `[slug]/teams/route.ts`, `teams/[id]/route.ts` (join, leave, accept, submit), `suggest/route.ts`.
- `app/admin/hackathons/page.tsx`, `app/hackathons/page.tsx`, `app/hackathons/[slug]/page.tsx`, `app/hackathons/teams/[id]/page.tsx`.
- `app/lib/hackathons/__fixtures__/cryptograntwire.html`, `devpost.json` (saved responses; untrusted, data only).
- `scripts/hackathons/seed-mission.mjs` (creates the inactive "Hack with PizzaDAO" mission; dry run by default).

Changed:
- `app/lib/mission-verify/verifiers.ts` + `events.ts` (`hackathon_submitted`).
- `app/lib/discord-interactions/handle.ts` (route `hk:`) and `commands.ts` (`/hackathon`).
- `app/api/calls/recorder/ingest/route.ts` (call the hackathon extraction hook after the task proposals, fire and forget, behind its setting).
- `vercel.json` (`/api/cron/hackathons` `*/30 * * * *`, plus `?mode=daily` for Devpost at `10 8 * * *`).
- `app/missions/MissionsClient.tsx` (the Open hackathons block under the mission).
- Admin nav, `app/sitemap.ts` (approved hackathon pages), `app/lib/revalidate-public.ts`.
- `app/lib/announce/message.ts` (optional Phase 2 agenda list).
- `TASKS.md` row, `app/features.json` / features catalog entry (unpublished).

## 11. Phases (each one is a PR, ships dark)

1. **P1 Data + queue + public pages.**
   - Schema and migration, `url-key`, manual add with unfurl, the admin queue (approve, reject, merge, edit),
     `/hackathons` list and detail (APPROVED only, `hackathons.enabled`).
   - No sources and no Discord.
   - This makes it usable at once: admins paste what people mention.
2. **P2 Sources.**
   - Prefilter, AI extract, then Discord poll, CryptoGrantWire preview, Devpost, calls hook, RSS backup.
   - Each source has its own switch, and the admin Sources tab has dry-run "run now".
3. **P3 Discord posting.**
   - The announcement post (forum), the `hk:` buttons for interest, the hash-gated edits, the ping allowlist and cap,
     `post_dry_run` while off, reminders.
   - Optional: the admin review card and the agenda list.
4. **P4 Teams.**
   - Team create, join, request, accept, leave on the web and in Discord, private team threads with member sync,
     the `/hackathon` command.
5. **P5 Submissions + mission.**
   - The submission card, the checklist, the confirm queue, the `hackathon_submitted` verifier, the mission seed
     script, the results showcase, and the optional write-up helper.

## 12. Risks

- **Ping fatigue and spam.** The role allowlist (never @everyone), a weekly ping cap, user pings capped at 10, and
  reminders that ping only team members. A human approves every post.
- **Privacy (message content).**
  - Read only the allowlisted public channels.
  - Store only short excerpts of messages that pass the prefilter, never whole messages, never DMs or private
    channels.
  - Discord jump links and call excerpts are shown only to admins or transcript-allowed viewers.
  - Redacted call speakers and lines are excluded (`visibleSegments`).
- **False positives / AI errors.** The prefilter runs before the model. Fields are fill-only and validated. Low
  confidence is shown in the queue. Nothing goes public without approval. Spoken mentions without a URL cannot be
  approved.
- **t.me/s scraping fragility / ToS.** Low volume (12 fetches a day), one page, fails soft with `lastError` shown in
  admin, with the RSS backup. Ask the operator for a feed (D2).
- **Preview deploys share the prod DB.**
  - Crons run only in production.
  - The toggles ignore saved rows on preview, so posting can only happen on a preview if the env var is set there.
    Do not set it.
  - The admin "run now" on preview is forced to dry-run (no writes, it shows what would be queued).
- **Discord limits.** 429 handling comes from `discord-rest.ts`. Each thread member add is one request per member, and
  team sizes are small. Never call `GET /guilds/{id}/channels` (known prod timeout).
- **Bot permissions.** Private threads need the permissions listed in section 8, and removing members needs Manage
  Threads. The admin Sources tab shows a permission check before the toggles can be turned on.
- **Double posts on uncertain failures.** Copy the buddy-thread `uncertain` semantics and the claim columns. Never
  repost blindly; a human resolves it.
- **Mission farming.** One mission per member, admin-confirmed submissions only, the existing new-account holds.
- **Scope creep.** "Research online" can grow without end. It is capped to the Devpost API and link domains in this task.

## 13. Verification

Tests (vitest, `--maxWorkers=3`; while working `npx vitest run --changed origin/main --maxWorkers=3`):
- `url-key`: devpost subdomains, ethglobal and dorahacks roots, query and fragment stripping, http rejected.
- `prefilter`: hackathon vs grant vs chatter samples, including synthetic posts shaped like the CryptoGrantWire ones.
- `telegram-preview` parser against the HTML fixture: post numbers, dates, text with `<br>`, links, cursor handling,
  markup-change → error, no throw.
- `devpost` mapper against the JSON fixture: date range parsing ("Aug 23, 2026 - Jan 02, 2027"), the prize HTML strip.
- `ingest`: idempotent on `(source, sourceRef)`; an existing URL attaches the sighting; an APPROVED hackathon is never
  re-posted; GRANT kind handling.
- `extract`: a mocked `generateStructured` with invalid dates or an http URL gets dropped.
- `teams`: one active team per hackathon, `teamMax`, open vs request, captain transfer, leave removes the thread
  member (mocked fetch), concurrent joins (a unique-violation test like `jobs-assign-race.test.ts`).
- `discord-post`: render snapshot, `allowed_mentions` never includes everyone, the ping cap, the hash-gated edit, the
  dry run when the toggle is off, `uncertain` never reposts.
- `hk:` interaction handlers: permission and logged-out cases, ephemeral replies.
- Verifier `hackathon_submitted`: pass/fail on `confirmedAt`; the event map entry.
- Settings: the registry test covers the new keys, and `toggles.test.ts` covers the kill switches.
- The buddy thread tests still pass after the generalization.
- Before merge: the full `npx vitest run --maxWorkers=3`, `npx tsc --noEmit`, `npm run lint`, `npm run build`.

Vercel preview checks (preview via `/ship`; everything is off on preview, so it is safe):
1. `/admin/hackathons` loads. Add a hackathon manually (paste a Devpost URL), edit it, approve it: the slug is set, and the audit event shows.
2. `/hackathons` lists it, and the detail page renders. Logged out, no member lists are visible.
3. The Sources tab, "run now" (forced dry-run on preview): the CryptoGrantWire and Devpost results show as "would
   queue N" with parsed titles, and no rows are written.
4. The post preview shows the exact Discord text, the pings and the ping count. The "Post" button records a
   `post_dry_run` (the toggle is off on preview).
5. Team flow on the detail page (with `hackathons.enabled` set by env on the preview only): create, join from a
   second account, leave. With thread toggles off it reports "thread: off". No Discord calls.
6. `/missions` with the seed mission inactive shows nothing new.
7. `/mobile-check` on `/hackathons` and the detail page.

Production rollout (each step needs Snax's OK, in this order):
1. Run the migration.
2. Turn on `hackathons.enabled` and the sources one by one (they only read).
3. Watch the queue for a week.
4. Set the channels, the role allowlist and the bot permissions.
5. Turn on `postEnabled` for the first approved hackathon.
6. Turn on team threads and reminders.
7. Activate the mission with its reward.
8. Register the `/hackathon` command.

## 14. Decisions for Snax

- **D1 Approvers.** Who may approve and post: DPR only (the default), or also a "Hackathon captain" role
  (a member volunteered the need)?
- **D2 CryptoGrantWire.** OK to scrape the public `t.me/s/` preview every 2 h, with Substack RSS as the backup? Should
  we ask the operator for a feed or API? (A Telegram bot cannot read that channel. A userbot is not recommended.)
- **D3 Grants.** CryptoGrantWire is mostly grants. Capture grants as `GRANT` candidates in the queue (not posted), or
  ignore everything that is not a hackathon? Posting grants could be a later feature.
- **D4 Missions shape.** One "Hack with PizzaDAO" Anytime bonus mission, auto-verified on an admin-confirmed submission
  (recommended), or one mission row per hackathon? What PEP reward?
- **D5 Discord layout.** A new **forum** channel (#hackathons, one post per hackathon), plus a text channel
  (#hackathon-teams) holding the private team threads? Or reuse existing channels?
- **D6 Team threads.** Private (members only, the default) or public (anyone can watch, easier recruiting)?
- **D7 Ping policy.** Which roles go in the allowlist? Create a self-assign "Hackers" role to opt in? The weekly cap (3)?
  Should the approver hand-pick up to 10 members per post?
- **D8 Research scope.** Is the Devpost API plus link domains enough, or add a weekly AI web-search job (it costs money
  and needs more review)?
- **D9 Write-up helper.** Build the AI project write-up draft in P5, or skip it?
- **D10 Channels to watch.** Which Discord channels Metalhead should read for hackathon links (public only)?
- **D11 Build owner.** Nobody owned C1 and C2 on the call. Who reviews the queue day to day?

## Snax's decisions (2026-11-29)
- Queue approver: biz_dev crew.
- Sources: Discord + calls + CryptoGrantWire (t.me/s preview, Substack RSS fallback) + ETHGlobal + Devfolio listings.

## Implementation status

Decisions (Snax, 2026-11-29): the biz_dev crew approves queued hackathons before anything is posted; sources are
Discord, the calls, CryptoGrantWire (public `t.me/s` preview, Substack RSS as the fallback), ETHGlobal and Devfolio
listings (Devpost is not used).

Built in PR "hackathon tracker core" (everything off by default):
- Tables `Hackathon`, `HackathonSighting`, `HackathonEvent`, `HackathonSourceState`, `HackathonTeam`,
  `HackathonTeamMember` (migration `20270109090000_hackathons`, additive, not applied to prod by the PR).
- Fetchers (each independent, with timeouts, robots.txt respected, clear user agent, failing soft): Discord (REST
  poll of watched public channels), calls (published summaries and action items only), CryptoGrantWire
  (`t.me/s` preview with RSS fallback), ETHGlobal (stops at a bot check), Devfolio (public listing).
- Review queue `/admin/hackathons` and `/api/admin/hackathons` for admins and the biz_dev crew roster (setting
  `hackathons.approverCrewId`): edit, approve, reject, merge, add by link, dry-run "run now".
- Posting approved hackathons to Discord behind `hackathons.postEnabled` (env `HACKATHON_POST_ENABLED`), production
  only, `allowed_mentions` starts from `parse: []`, roles only from `hackathons.pingRoleAllowlist`, weekly cap.
- Public pages `/hackathons` and `/hackathons/<slug>` behind `hackathons.enabled`.
- Missions: the "Hack with PizzaDAO" Anytime bonus mission (`scripts/hackathons/seed-mission.ts`, inactive, reward
  0) and the verifier `hackathon_submitted`, which passes once a reviewer confirms a team's submission.

Built in PR "hackathon team builder" (P4, everything off by default; migration `20270111090000_hackathon_teams`,
additive, needs `20270109090000_hackathons` first):
- `HackathonInterest` ("I'm in" / "looking for a team", skills, note), team columns (open, lookingFor, pitch, thread
  fields) and `Hackathon.teamMax`.
- One team service, `app/lib/hackathons/teams.ts` (web and Discord share it): interest, create, join (open) or ask
  (captain approves), accept / decline, leave (captain hand-over, last one out withdraws), remove, transfer,
  withdraw, settings. One live team per member and hackathon, team size cap, row lock on joins.
- Web: `/hackathons/<slug>` team panel and `/api/hackathons/<slug>/{teams,interest,teams/<id>}`.
- Discord: `hk:` buttons on the hackathon post (I'm in, Looking for a team, Start a team, See teams, Join, Leave,
  Accept / Decline), deferred at once; `/hackathon` defined (`HACKATHON_COMMAND`) but not registered.
- Private team threads (`app/lib/hackathons/team-threads.ts`) with member sync and the join-request card.
- Settings: `hackathons.teamsEnabled`, `hackathons.teamThreadsEnabled`, `hackathons.commandEnabled`,
  `discord.hackathonTeamsChannelId`, `hackathons.maxTeamSize`.

Deferred to follow-up PRs (P5 and extras): self-serve submissions and the checklist card, the confirm queue,
timed reminders, the write-up helper, the agenda list, the optional review card in a private channel, the
"Open hackathons" block on `/missions`, sitemap entries, captain invites, `/hackathon submit` and `suggest`.
