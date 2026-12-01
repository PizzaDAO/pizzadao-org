# ricotta-93158: call participants vote on the next Pizza Collection song

Source: community call 2026-11-29, action item F1 (call participants vote on the next Pizza Collection song, choosing between two options). Revised 2026-11-29 for Snax's decisions (end of file): the vote runs **during the opening set**, **one vote per song**. The closing song is not touched.

## Goal

When the start band (the Pizza Collection, played by pizza-radio's `POST /play-band` when a listed call's recording starts) is playing, each song gets a short vote:

- Metalhead posts in the call's voice-channel chat: "Next song: **A** or **B**?", with two buttons. A and B are random tracks from the band folder.
- The winner plays next. Then a new vote starts for the song after that. This repeats until the opening set ends (`calls.startBandMaxSongs` songs).
- The first song of the set is a random shuffle pick, as today. So a set of N songs has N-1 votes.
- Everything is off by default, behind a kill switch, and production only.

## What exists today (read from origin/main and the pizza-radio checkout)

**pizza-radio** (`src/api.js`, single Express process, one global player in `src/state.js`):
- `POST /play-band {channelId, maxSongs}`:
  - shuffles `songs/band` into `state.queue`;
  - `playNextSong()` runs on every `Idle` and shifts the queue;
  - it leaves after `maxSongs` songs, and hands the connection to queued spoken updates (`playback.handoff`).
- `state.kind = 'band'` only when the band was started through the API. The `/band` slash command leaves the kind as `other`.
- `GET /status` reports `{channelId, kind, tag, paused, clipIndex, clipCount, queued}`. It has **no track name, no position and no duration**.
- **It cannot play a chosen track next.** It also cannot list songs, and it does not know any track's length. `ffmpeg-static` is already a dependency, so durations can be probed without a new package.
- Songs are synced from R2 into `songs/` at boot. Tests use `node:test` (`test/playback.test.js`, with injected deps).

**pizzadao-org:**
- The recorder fires the start band (`recorder/src/recorder.ts` `fireStartBand`). It runs once per occurrence, only when humans are present, and only for calls matching `calls.startBandCalls`. `calls.startBandMaxSongs` has **default 1, max 10**.
- The recorder heartbeat `POST /api/calls/recorder/live-state` runs every `calls.livePushSeconds` (default 20 s), and right away on joins and leaves. It already runs `after(() => liveTickForSession(sessionId))`, which is the natural place to hook a song-vote tick. **No recorder change is needed.**
- `CallLiveSession` holds `channelId` and `presence` (`[{discordId, inChannel, presentSec, leftAt}]`).
- Live polls: `CallLivePoll` / `CallLivePollVote`, and `app/lib/calls/live-qa.ts` (`createPoll`, `pollAction`, `votePoll` with advisory locks, one open poll per session, cached views). They render in `PollsSection` on `/calls/live`.
- The app already calls pizza-radio: `app/lib/call-updates/speaker.ts` (`/play-url`, `/status`), only when `VERCEL_ENV=production` and `PIZZA_RADIO_URL`/`PIZZA_RADIO_API_KEY` are set.
- Discord components route by `custom_id` prefix in `app/lib/discord-interactions/handle.ts` (for example `mr:`). `postDiscordMessage` and `editDiscordMessage` are in `app/lib/discord-rest.ts`.

## Design

### The core idea: the vote leader is always queued

pizza-radio needs no clock, and the app needs no exact timer.

1. **Round opens.** The app sees a band track playing with songs left in the set. It picks two candidates and draws a hidden random tie-break index. It immediately tells pizza-radio to play the tie-break option next. Then it posts the Discord message.
2. **Each vote.** The app recomputes the leader: most votes; on a tie, the tie-break option. If the leader changed, it tells pizza-radio again (`/band-next`).
3. **The track ends.** pizza-radio plays whatever is queued, which is the leader at that moment. The track change itself is the real close.
4. **Next tick.** The app sees a new track and closes the round. The winner is what pizza-radio reports it actually played. The app edits the Discord message to "Now playing: **A** (3–1)", and opens the next round if any songs are left.

This removes all timing precision from the loop. A late heartbeat only delays when the next round *opens*. It never changes which song plays.

### Vote loop timing

- **Tick sources:**
  - Every recorder heartbeat (default 20 s), inside the existing `after()`.
  - An "early re-tick": if pizza-radio reports the track ends within the next 25 s, the same `after()` waits until about 2 s after the end, then ticks once more. It stays within the route's function duration, so a round normally opens within about 3 s of a new track.
  - One try-lock per session, so overlapping ticks skip.
- **Opening:** a round opens on the first tick that sees a band track with `trackSeq` newer than the last round's, with `played < maxSongs` (a next song exists) and with `endsInMs` above the close lead. If not enough time is left, that song is skipped and the next one plays as the shuffle picks it.
- **Closing to votes:** `closesAt = min(openedAt + calls.songVoteMaxSeconds, trackEnd - calls.songVoteCloseLeadSeconds)`.
  - Default max 90 s, which keeps the vote "short". The default lead is 8 s, so the last push lands before the track changes.
  - `votePoll` rejects a vote after `closesAt` (`409 closed`). The check is lazy at vote time, so no timer is needed.
  - If pizza-radio could not report a duration, `closesAt = openedAt + max`.
- **Nobody votes:** the pre-drawn tie-break option plays (it was queued at open). The Discord edit says "No votes, picked at random: **A**".
- **Tie:** the tie-break option wins. It was drawn at open, so the leader is deterministic on every recompute and there is no flip-flopping. The poll records `outcome = 'tie'`.
- **Candidates:** two distinct tracks, excluding the current track and the tracks already played in this set (`playedIds` from status). If fewer than 2 are left, it falls back to the whole folder minus the current track. With fewer than 2 files, no round opens.
- **End of set:** on the last song (`played == maxSongs`), no round opens.
- **Unexpected ends:** the band stopped (`/stop`), pizza-radio restarted, or the status shows another channel or kind. The open round closes as `outcome = 'cancelled'` and the message is edited to "Vote ended".
- **Stale push:** `/band-next` carries `trackSeq`. If the track already changed, pizza-radio answers `409 stale`, the app ignores it, and the next tick reconciles.
- **Late votes and the real winner:** if the played track is not the stored leader (a push failed, or a vote landed in the last seconds), the recorded winner is still **what played** (`outcome = 'won'`, `winnerIndex` from the played id). `'not-played'` is set only if the played track was neither option, for example a 409 or a lost push.

### Who votes

- `calls.songVoteParticipantsOnly` (default on): the voter's Discord id must be in the session `presence` with `inChannel` true, or with `presentSec >= 60`. Anyone else gets an ephemeral "Join the call's voice channel to vote".
- A Discord click needs no pizzadao.org account. Web voting on `/calls/live` (the round also shows as a poll card there) needs a session, as today. Both go through the same `votePoll`, so one person has one vote, and they can switch while the round is open.

## pizza-radio change (own PR, merged and deployed first)

Kept to one new module plus small hooks. `/play-crew`, `/play-url` and the slash commands are unchanged.

1. `src/services/band.js` (new, pure, injected deps):
   - `createBandSet({ files, shuffle, maxSongs, now })` holds the queue logic now inline in `/play-band`, with `next()`, `setNext(id, trackSeq)` and `snapshot()`;
   - it tracks `trackSeq` (+1 per track), `trackId`, `startedAt`, `played`, `playedIds` and `queuedNext`;
   - `next()` plays `queuedNext` first if it is still in the folder (and removes it from the shuffle queue), otherwise it shifts the queue.
   - `cleanTitle(file)`: no extension, underscores turned into spaces, no leading track numbers.
   - `probeDurationMs(file)`: runs the `ffmpeg-static` binary with `-i`, parses `Duration:` from stderr, and caches by name and mtime. It returns null on any failure.
2. `src/api.js`:
   - `/play-band` uses `createBandSet` (same behavior; keep `maxSongs`, `handoff` and the cleanup as they are).
   - The current band set is kept in `state.band` and cleared wherever the player is taken over or stopped.
   - `GET /status` adds `band: { trackSeq, trackId, title, elapsedMs, durationMs, endsInMs, played, maxSongs, playedIds, queuedNext }` when `kind === 'band'`, and `band: null` otherwise. The fields are additive, so `speaker.ts` is unaffected.
   - `GET /songs?set=band` (Bearer) returns `[{ id, title, durationMs }]`, where `id` is the exact filename.
   - `POST /band-next { channelId, id, trackSeq }` (Bearer):
     - `409 not-playing` unless the band is playing in that channel;
     - `409 stale` if `trackSeq` is not current;
     - `400` unless `id` exactly equals a file in `songs/band` (no paths);
     - otherwise `{ ok: true, queuedNext }`. The last call wins.
   - Probe durations lazily on play and also warm them up after the R2 sync, without blocking boot.
3. `test/band.test.js` (node:test):
   - queue order, and `maxSongs` stops;
   - `setNext` honored once, then consumed;
   - stale seq, unknown id and path traversal are rejected;
   - snapshot math (`endsInMs`), and a null duration;
   - `cleanTitle`, and parsing a recorded ffmpeg stderr sample.
4. `README.md`: document the three endpoints.

Verify: `npm test`, then a manual `/play-band` in a test channel with `maxSongs: 3`. While a track plays, `curl /status`, then `/band-next`. Confirm the chosen track plays next, and that the set still leaves after 3 songs.

Old-app safety: if the old pizza-radio is still running, `status.band` is missing, so the app never opens a round. The feature is inert, not broken.

## pizzadao-org changes (behind settings and kill switches)

### Settings (area `calls`, `app/lib/settings/registry.ts` and `toggles.ts`)

| Key | Type | Default | Notes |
|---|---|---|---|
| `calls.songVoteEnabled` | toggle, env `CALL_SONG_VOTE_ENABLED` | off | Master kill switch. Off means the tick does nothing except cancel any open round. Env off always wins; on previews only the env var counts. |
| `calls.songVoteMaxSeconds` | int 20–300 | 90 | The longest a round stays open. |
| `calls.songVoteCloseLeadSeconds` | int 3–30 | 8 | Votes close this long before the track ends. |
| `calls.songVoteParticipantsOnly` | bool | on | Only people in the call may vote. |
| `calls.songVoteShowResults` | bool | on | Shows live counts on the buttons and card. |
| `calls.songVoteQuestion` | text, max 100 | "Next song?" | |

Help text on `calls.songVoteEnabled`: it needs `calls.startBandEnabled` and `calls.startBandMaxSongs` of 2 or more. The default of 1 means no votes. Do not change Snax's defaults.

### Schema (one additive migration, `prisma/migrations/<next>_live_song_vote`)

`CallLivePoll` gets these columns:
- `kind String @default("general")`
- `songIds Json?`
- `trackSeq Int?`
- `tieBreakIndex Int?`
- `pushedIndex Int?`
- `closesAt DateTime?`
- `winnerIndex Int?`
- `outcome String?` (`won | tie | no-votes | not-played | cancelled`)
- `discordChannelId String?`
- `discordMessageId String?`

Add an index on `(sessionId, kind, status)`. The columns are nullable or have constant defaults, so there is no table rewrite. Dry-run before the push.

### Code

- `app/lib/calls/pizza-radio-band.ts` (new). It follows the `speaker.ts` pattern: production and configured only, otherwise a no-op. All calls use a 5 s timeout.
  - `bandStatus()`;
  - `listBandSongs()` (cached 10 min in memory);
  - `queueNext({channelId, id, trackSeq})`, returning `'ok' | 'stale' | 'not-playing' | 'failed'`.
- `app/lib/calls/song-vote.ts` (new). The state machine, with injected radio, clock, rng and Discord:
  - `songVoteTick(sessionId)`: open, close and cancel, as in the timing section;
  - `pickCandidates(songs, exclude, rng)`;
  - `leaderOf(counts, tieBreakIndex)`;
  - `pushLeader(pollId)`: under the poll lock, compares against `pushedIndex` and calls `queueNext`;
  - `songVoteEligible(session, discordId, settings)`;
  - the Discord message builders: the open message, the closed edit and the cancelled edit.
  - Discord posts and edits are best-effort and outside transactions. A failure is logged and never blocks the round.
- `app/lib/calls/live-qa.ts`:
  - `votePoll`: for `kind === 'song'`, check eligibility and `closesAt`, then `after(() => pushLeader(pollId))`.
  - The one-open-poll rule counts `kind = 'general'` only, so a host's normal poll is never blocked by a song round, and a song round never blocks it.
  - Hosts cannot open or close song rounds through `pollAction` (`409 song-vote`).
  - Views carry `kind`, `closesAt` and titles only (never file ids).
- `app/api/calls/recorder/live-state/route.ts`: add `songVoteTick` (with the early re-tick) to the existing `after()`, and keep it wrapped so it can never throw into the heartbeat. Set `maxDuration` to cover the re-tick wait (30 s).
- `app/lib/discord-interactions/song-vote.ts` (new): handles `sv:<pollId>:<0|1>`, uses the same `votePoll` and replies ephemerally:
  - "Voted for A. Tap the other to switch.";
  - "This vote has closed.";
  - "Join the call's voice channel to vote."
- `app/lib/discord-interactions/handle.ts`: route the `sv:` prefix.
- `app/calls/live/LiveCallClient.tsx`: a song round renders in `PollsSection` as a 🎵 card with two buttons, live counts if allowed, and a countdown to `closesAt`. After it closes, it shows "Now playing: A". No host controls in v1.
- `messages/en.json` (plus the es and fr keys, using the repo's usual approach): the new strings.

## Tests

- **pizza-radio:** `test/band.test.js`, as above. The existing `test/playback.test.js` stays green.
- **`app/lib/calls/song-vote.test.ts`**, with a fake radio, clock, rng and Discord:
  - no band, the wrong channel, `kind` not band, or a missing `status.band` all do nothing;
  - the toggle off, or a preview, makes no radio or Discord calls, and cancels an open round;
  - band playing with songs left: one round opens, the tie-break option is pushed, and one message is posted;
  - a second tick on the same `trackSeq` is a no-op (idempotent), and concurrent ticks open only one round;
  - votes change the leader, which is pushed once per change;
  - a tie keeps the tie-break option; zero votes gives `no-votes` with the random option played;
  - a track change closes the round with `winnerIndex` from the played id; a played id that is neither option gives `not-played`;
  - on the last song of the set, no round opens; with too little time left, the song is skipped;
  - a band stopped mid-round gives `cancelled` and an edit;
  - a stale `queueNext` is tolerated; a Discord post failure still leaves a working round;
  - candidate picking excludes the current and played tracks, and falls back when the folder is small.
- **Eligibility:** in the channel; left after 60 s or more; never seen; no presence; the setting off.
- **`live-qa.test.ts`:**
  - existing general-poll tests unchanged and green;
  - a song vote after `closesAt` gives `409`;
  - a not-in-call voter gives `403`;
  - the one-open rule ignores song polls;
  - `pollAction` on a song poll gives `409`.
- **`discord-interactions/__tests__/song-vote.test.ts`:** routing, vote and switch, closed, not in call, and an unknown poll.
- **`pizza-radio-band.test.ts`:** a no-op when not configured, and the mapping of status codes to results.
- **The live-state route:** the heartbeat still answers when the tick throws.
- **Registry and toggles:** defaults.
- **How to run:**
  - while working: `npx vitest run --changed origin/main --maxWorkers=3`;
  - before merging: `npx vitest run --maxWorkers=3` and `npx tsc --noEmit`;
  - pizza-radio: `npm test`.

## Implementation steps

1. **The pizza-radio PR:** `band.js` and its tests, the `/play-band` refactor, the `status.band` fields, then `/songs` and `/band-next`. Snax deploys pizza-radio, and it gets the manual check above.
2. **The org migration and settings.**
3. **`pizza-radio-band.ts`, then `song-vote.ts`** with their tests (most of the logic and tests live here).
4. **The `live-qa` hooks**, then the live-state route tick.
5. **The Discord `sv:` handler**, then the web card. Check it on mobile at 375 px.
6. **Ship:** PR plus a Vercel preview.

## Risks

- **pizza-radio must ship first.** Until it does, the feature is inert: no `status.band` means no rounds.
- **Set length.** With `calls.startBandMaxSongs` at 1 (the current default), nothing happens. Snax must raise it, for example to 4. Each extra song adds about 3 minutes of music before the call starts.
- **Tick latency.** Rounds open on heartbeats, and the re-tick narrows the delay. If a round opens late, voters get less time, but the wrong song never plays (the leader is always queued). A short track (under about 25 s of remaining time at the first tick) is simply skipped.
- **Duration probing.** It may fail for some formats. The fallback is the max-seconds window, and correctness is unaffected.
- **Shared global player.** Spoken updates queued behind the band still hand off at the end of the set, unchanged. A `/play-url` with `ifBusy: queue` waits as today. Someone running `/band`, `/play`, or `/stop` mid-set ends the vote (`cancelled`). One pizza-radio instance means one band at a time, and the tick checks `status.channelId === session.channelId`.
- **pizza-radio restart mid-set.** The band stops (existing behavior). The round is cancelled on the next tick.
- **Chat noise.** One message per song, each edited to its result. With 3 or 4 rounds, that is acceptable. An alternative is to edit a single message per set (see the questions).
- **Presence lag.** Someone who just joined may be refused for up to one heartbeat. The refusal text says to try again in a few seconds.
- **Previews share the Discord guild.** All radio and Discord calls are production only.
- **The heartbeat route does more work.** The tick is try-locked and time-boxed (5 s radio timeouts), wrapped, and never blocks the response.
- **The migration touches a hot table** during calls. It is additive only.

## How to verify

- **Tests:** the commands above.
- **Vercel preview** (via `vercel-deploy`):
  - with no env, `/calls/live` and polls look exactly as today;
  - with `CALL_SONG_VOTE_ENABLED=1` set preview-scoped, the tick logs "not configured" and makes no pizza-radio or Discord calls;
  - check the song card using a seeded song poll;
  - check on mobile.
- **Production** (a go-live switch, so it waits for Snax's OK):
  1. Set `calls.startBandMaxSongs=3` and turn on `calls.songVoteEnabled` before a small listed call (or a test call added to `calls.startBandCalls`).
  2. Check that a round appears in the voice chat within seconds of song 1, and that voting switches the leader.
  3. Check that the winner plays as song 2, that round 2 opens, and that there is no round on song 3.
  4. Check the zero-vote path (the random option plays), and that `/stop` mid-round cancels it.
  5. Check the logs for each tick.

## Decisions Snax still needs to make

1. **Set length:** how many songs in the opening set (`calls.startBandMaxSongs`; today 1, max 10)? Each song after the first gets a vote.
2. **Nobody votes:** play a random one of the two offered (this plan's default), or let the normal shuffle pick a third song?
3. **Discord messages:** one new message per round, each edited to its result (this plan's default), or a single message per set, edited round to round?
4. **Who votes:** only people in the call (this plan's default), or any member?
5. **Web voting:** also show the round on `/calls/live` (this plan's default; it is cheap because it reuses polls), or Discord only?

## Snax's decisions (2026-11-29) — CHANGES THE PLAN
- The vote is at the BEGINNING of the call, during the start band (pizza collection), not the closing song.
- A vote per song: while the start band plays, each song has a short vote between two band-folder tracks; the winner plays next; repeat until the opening set ends.

## Snax's answers to the planner's questions (2026-11-29)
1. Set length: no fixed count. The opening music keeps playing, with a vote for every song, until a host stops it. Replace the startBandMaxSongs cap for vote mode with "until stopped"; every round gets a vote except when there are fewer than 2 candidate tracks.
2. Nobody votes: a random one of the two offered.
3. Discord: a NEW message per round (each edited to its result).
4. Voters: only people in the call (voice channel or live page).
5. Show on /calls/live too: yes, both.

## As built (pizzadao-org PR)

- Endless mode: with `calls.songVoteEnabled` on, the app tells the recorder (`startBand.endless`) to call `/play-band` with no `maxSongs`. An older recorder still sends `maxSongs`; the vote then simply skips the last song of that set.
- A round opens for every band track while a band is playing (the first song is the shuffle pick). Song rounds show only the latest 3 on /calls/live.
- Heartbeat: `songVoteTickWithRetick` in the live-state route `after()`; `maxDuration = 30`.
- Toggles added beyond the plan: `calls.songVoteParticipantsOnly` and `calls.songVoteShowResults` are on-by-default switches, so each has an env var (`CALL_SONG_VOTE_PARTICIPANTS_ONLY`, `CALL_SONG_VOTE_SHOW_RESULTS`) as the registry requires.
- Self-heal: each tick compares pizza-radio's `queuedNext` with the leader and queues it again if they differ.
- Not done: host controls on song cards, disabling the Discord buttons at `closesAt` (the vote itself refuses late votes), an admin view of past rounds.
