# garlic-48812: Metalhead's call updates are current and cover the week

Status: plan, awaiting Snax's review. Source: 2026-11-29 Community Call, items A12 / B1 (see
`call-1129/action-items.md`). Builds on open PR #481 ("Play Metalhead's updates" button on /calls/live).
Public repo: no crew names, filter terms or transcript text go into code, tests, commits or PR text.

## Goal

1. The spoken updates never recap a stale call silently, and "since the last call" means the call that
   actually happened last.
2. On the Community Call, Metalhead also says what happened on every crew's calls in the past 7 days.
3. Hosts and capos hear about an unreviewed call before it matters (the day before), without any
   unreviewed content leaving the review flow.
4. Script and audio are ready before the call (B1), so the PR #481 button plays at once, and the host
   can preview the script (and listen) before pressing it.

Everything new is off by default behind settings.

## What happened on 2026-11-29 (root cause)

- `lastCallForUpdates` (`app/lib/call-updates/sources.ts`) takes the crew's newest **PUBLISHED** call
  with action items. The Nov 22 Community Call was still IN_REVIEW, so the script read Nov 15's items
  and nothing said so. Its intro gives no date.
- `task-changes` uses `last.startedAt` from that same row, so "since the last call" counted from Nov 15.
- The script is built and the audio rendered when the command or button fires (`startUpdates` in
  `run.ts`). TTS runs then, so the first play waits for OpenAI.
- Two details matter for any pre-render:
  - `clipKey` (`tts.ts`) puts the **render date** (`now`) in the R2 key. A clip rendered the evening
    before (UTC) is a cache miss on the day.
  - Lead-ins use `Math.random`, so two builds of the same data give different text and different
    clip hashes.

## Phase 1: honest "last call" and the right task window (small, no migration)

Files: `app/lib/call-updates/sources.ts`, `script.ts`, `script.test.ts`,
`app/lib/settings/call-updates-settings.ts`.

1. New dep `latestCallAny(crewId)`. It returns `{ id, startedAt, status, held }` for the crew's newest
   recording that is not REJECTED, Discord-only unless imported calls are allowed (same rule as
   today). It selects no text. Add it to `UpdatesDeps` and `defaultUpdatesDeps`.
2. `task-changes` window: `since` = the newest non-rejected call's `startedAt`, capped at 14 days
   back. Fall back to the published call's date when there is no newer call.
   - This uses only a timestamp, never transcript content, so an unpublished call leaks nothing.
   - The newsletter also imports `taskChangesSince`; leave its signature alone.
3. `last-call` behaviour when the newest call is not the newest published one:
   - New setting `calls.updatesStaleLastCall`: `skip` (default) | `dated`.
   - `skip`: no items. The section says one line: "Last call's notes are still being reviewed." It
     names no date or count. The section still counts toward the budget and the drop order.
   - `dated`: read the older published call, but open with its date: "From the November 15 call, …".
   - In both modes, when the published call is the newest call, the wording stays as it is now.
   - Always: if the published call is more than `calls.updatesLastCallMaxAgeDays` old (default 21),
     skip it.
4. `LastCallData` gains `isNewest: boolean`. The builder decides the wording, so the logic stays
   pure and testable.
5. Tests:
   - newest IN_REVIEW → skip line and task window from the IN_REVIEW date
   - newest PUBLISHED → unchanged output (golden test of today's default script)
   - `dated` wording
   - age cap
   - REJECTED newest is ignored
   - held newest is treated like IN_REVIEW, and the reason is never spoken

## Phase 2: "this week's crew calls" section (Community Call)

Files:
- `script.ts`, `sources.ts`, `call-updates-settings.ts` (section key, settings)
- new `app/lib/call-updates/crew-calls.ts` (pure selection)
- tests

1. New section key `crew-calls`:
   - Add it to `UPDATE_SECTION_KEYS`, but **not** to the default value of `calls.updatesSections`.
     Introduce `UPDATE_SECTIONS_DEFAULT` = today's five keys, so a site that never saved the setting
     keeps the same script. Off until an admin adds the line.
2. New setting `calls.updatesCrewCallsOn` (crew ids, comma separated, default `community_call`). The
   section only plays on those crews' calls. Other crews never get it, even if it is listed.
3. Data (`weekCrewCalls(now, excludeCrewId)` in `sources.ts`):
   - `status: 'PUBLISHED'`, `startedAt` in `[now - 7d, now)`.
   - Discord-only unless `importedAllowed('calls.importedRecapPostEnabled')`.
   - Select only the following (no transcript):
     - `crewId`, `crewLabel`, `eventName`, `title`, `summary`, `chapters`
     - `actionItems` (for counts)
     - the redaction timestamps
4. Pure selection (`crew-calls.ts`), reusing the newsletter rules.
   - Rules:
     - `skipReason` from `app/lib/newsletter/sources/calls.ts`: excluded crew, blocked crew label or
       event name, imported, stale redactions. Move it to a shared module if importing from
       newsletter feels wrong; otherwise import it as is.
     - Leave out the current crew.
     - One line per crew: the newest call, plus "and met again" when there were two.
     - Order crews by call time.
   - Spoken line: "`<Crew>` met on `<weekday>`: `<title>`." When the title is blocked or empty, use the
     first `recapBullets` sentence. When that is blocked too, say just "`<Crew>` met on `<weekday>`."
   - Optional count, from setting `calls.updatesCrewCallsCounts` (default off): "3 action items, 1
     done."
   - Everything goes through `speakable` and `mentionsBlockedTerm`. Owners are never named in this
     section.
   - Cap: `MAX_CREW_CALLS = 6` lines.
   - Unpublished calls in the window: setting `calls.updatesCrewCallsPending` (default off). When on,
     say one count-only line: "Two more crew calls are still being reviewed." It names no crew.
5. Time budget:
   - This section can be long, so first trim its lines (the last crews in order) down to 2.
   - Only then use the normal drop order.
   - New `DROP_ORDER`: `announcements, events, priorities, task-changes, crew-calls, last-call` (see
     decision D3).
   - Add a generic "trim lines before dropping" hook in the budget loop. Use it only for this section,
     so the other sections behave as they do now.
6. `calls.updatesMaxSeconds`: raise the max from 120 to 180. The default stays 90. The help text says
   the weekly section needs about 30 s more.
7. Intro: the Community Call may want its own intro ("…and what the crews did this week"). Use the
   existing `{crew}` template; no new setting.
8. Tests:
   - excluded crew
   - blocked title (falls back to a bullet)
   - stale redactions
   - imported calls toggle
   - own crew excluded
   - 7-day edges
   - line cap
   - trimmed before dropped
   - not listed → absent
   - non-Community crew → absent
   - pending count line only when the setting is on

## Phase 3: day-before review nudge (private channel only)

Purpose: the Nov 22 case becomes a reminder, not a silent gap.

Files:
- new `app/lib/call-updates/review-nudge.ts` (+ test)
- the `app/api/cron/call-agenda/route.ts` step
- settings
- one additive migration

1. Setting `calls.updatesReviewNudgeEnabled` (bool, default off) and
   `calls.updatesReviewNudgeLeadHours` (default 24, range 6-48).
2. In the existing 10-minute `call-agenda` cron, run an independent step after the agenda step. It has
   its own gate, because the route returns early while agendas are off, so the route must be
   reordered.
   - Fetch call-channel events (`fetchUpcomingEvents`) starting in `[lead - 1h, lead]`.
   - Resolve each event's crew.
   - When that crew's newest non-rejected recording (from the last 14 days) is IN_REVIEW or held,
     post once.
   - For a crew in `calls.updatesCrewCallsOn` (the Community Call), the same post also lists every
     crew with an IN_REVIEW call in the last 7 days.
3. Where it posts:
   - Only the capo review channel (`discord.callReviewChannelId`), and only after
     `channelIsPrivateFor` passes. This is the same check that guards review cards with unreviewed
     summaries.
   - Nothing is posted anywhere else, and no member is DMed.
   - The text holds only:
     - the crew label
     - the call date and time
     - the admin link `/admin/calls/<id>`
     - "publish it so Metalhead's updates include it"
   - No title, summary or items.
   - `allowed_mentions: { parse: [] }`.
4. Idempotency: a new table `CallUpdatesNotice`:
   - columns: `id, kind ('review-nudge'), eventId, startsAt, crewId, channelId, messageId, createdAt`
   - `@@unique([kind, eventId, startsAt])`
   - Claim before posting and release on a definite failure (copy `postDefinitelyFailed` from
     `call-agenda/run.ts`).
   - Additive migration.
   - Alternative (no migration): reuse `CallAgendaPost` with `eventId = 'nudge:<id>'`. It is rejected
     as a hack that confuses agenda queries.
5. Tests:
   - no post when the newest call is published
   - one post per event occurrence (claim)
   - private-channel check fails → no post
   - no title or summary text in the message
   - Community variant lists other crews' pending calls by label only
   - gate off → nothing

"Approved subset" (reading some items from an unpublished call) is **not** in the plan. It needs a
per-item approval state that the review flow does not have. Publishing is one click from the review
card, and the nudge points there. See D5.

## Phase 4: pre-render before the call, and a host preview (B1)

Files:
- `tts.ts`, `run.ts`, `script.ts`, `sources.ts`
- new `app/lib/call-updates/prepare.ts` (+ test)
- the cron step in `call-agenda/route.ts`
- new `app/api/calls/updates/preview/route.ts` (+ test)
- `LiveCallClient.tsx` and `live-view.ts` (on top of PR #481)
- new `app/admin/calls/updates-preview/page.tsx`
- `messages/{en,es,fr}.json`

1. **Deterministic script per call.**
   - `buildUpdatesScript` takes `seed?: string`. When one is given, lead-in randomness comes from a
     seeded PRNG (sha256 of `crewId + call date` driving a small mulberry32).
   - `startUpdates` and the pre-render both pass `seed = crewId:<scheduled start date, UTC>`.
   - Without a seed, the builder keeps `Math.random` (tests, `/metalhead script`).
2. **Stable cache folder.**
   - `renderClips(sections, voice, deps, { day?: string })`. The folder is `day`, else today.
   - Pre-render writes to the call's scheduled-start day.
   - At play time, look up the key in the call's start day first, then today, before synthesizing. A
     `exists` miss in both renders into the start day.
   - Keep the hash part of the key unchanged, so the existing cache stays valid.
3. **Pre-render job** (`prepareUpcomingUpdates`, same cron route, independent gate):
   - Gates:
     - `calls.updatesPrepEnabled` (default off), plus `updatesEnabled`
     - production only (`VERCEL_ENV === 'production'`), so previews never spend TTS money
   - Events: call-channel events starting within `calls.updatesPrepLeadMinutes` (default 60, range
     15-240). Resolve the crew, build the script (same filter and privacy rules; seed as above) and
     render the clips into the start day.
   - Re-render only when the script hash changed. An R2 `exists` check per clip makes it naturally
     idempotent, so no table is needed. The cost is roughly 6 HEAD requests per crew every 10 minutes
     inside the window.
   - Log the hash, section count, generated and cached counts. Never log the text.
   - Skip hidden calls, excluded crews and `none` results.
4. **Play stays correct.** `startUpdates` still rebuilds the script at play time, so a redaction, a
   filter change or a newly published call between the pre-render and the button press is respected.
   An unchanged hash means every clip is a cache hit, and only the presigned URLs are made. A section
   that changed is the only one synthesized. Privacy never depends on the cache.
5. **Host preview** (text first, audio optional):
   - `GET /api/calls/updates/preview?crew=<id>`. Auth: `mayRun('script', …)`, the same people as
     `/metalhead script` (admin, the crew's leads, the live host).
   - It returns:
     - the script text and `estSeconds`
     - the dropped sections
     - whether the last call was skipped as stale
     - `ready: n/m` clips cached
     - `audio: [{ label, url }]` (15-minute presigned URLs) **only for cached clips**
   - A preview never triggers TTS spend. Works on preview deploys too (text only there).
   - `/calls/live` host checklist, next to the PR #481 button: a "Preview" toggle shows the text, the
     ready state and per-section `<audio>` players. Hidden unless `updatesButton` is shown.
   - Admin/crew-lead page `/admin/calls/updates-preview`: pick a crew, or the next call from the
     schedule, and see the same view the day before the call. The live page only exists during a
     call.
6. Tests:
   - same seed → same text and hash
   - no seed → old behaviour
   - `day` folder lookup order
   - pre-render: gate off, preview env, unchanged hash makes no synth call, changed section
     re-synthesizes one clip
   - preview route: auth matrix, no synth ever, audio only for cached keys
   - live view shows Preview only with `updatesButton`

## Cost

- TTS (gpt-4o-mini-tts, about $0.015 per spoken minute): about $0.02-0.04 per crew call for a 90-120 s
  script. The pre-render adds nothing when the button is pressed, because the same clips are reused.
  A wasted pre-render (no one presses the button) costs the same amount.
- R2 storage: negligible (a few hundred KB per call).

## Risks

- **Unreviewed content leaking.** Every new path reads only PUBLISHED rows, except:
  - the task window, which uses only a timestamp
  - the nudge, which posts only labels, dates and links, and only to the verified-private channel
  - the optional pending count, which is a number with no names

  Tests assert no title, summary or item text in those paths.
- **Behaviour change by default.** `crew-calls` is not in the default sections. The new Phase 1
  wording only appears when the newest call is not published. Today that case reads stale items, so
  this is the intended fix. Golden test: an unchanged script when the newest call is published.
- **DROP_ORDER change** affects every crew's script when the budget is tight. Only `crew-calls` is
  inserted. The relative order of the existing five is unchanged.
- **PR #481 is still open.** Phase 4's UI part depends on it, so merge #481 first. Phases 1-3 do not
  depend on it.
- **Cron route reorder.** Today `/api/cron/call-agenda` returns early when agendas are off. Each step
  must get its own gate and its own try/catch, so one failure cannot block the others. `maxDuration`
  is 60: keep the pre-render to at most 2 crews per run and let the next run finish the rest.
- **Clip key day.** Changing the folder logic must not break the R2 write guard (`call-updates/`
  prefix only).

## Verification

- Run `npx vitest run --changed origin/main --maxWorkers=3` while working, and the full suite plus
  `npx tsc --noEmit` once before merging.
- Vercel preview:
  - The admin settings page shows the new settings: all off, and the new section absent from the
    default list.
  - `/admin/calls/updates-preview` shows the text for a crew. Because there is no TTS on previews, it
    shows "ready 0/n".
  - `/metalhead script` output is unchanged for a crew whose newest call is published.
  - The live page shows the Preview toggle only for the host.
- Production smoke test (Snax): turn on `calls.updatesPrepEnabled` an hour before a small crew call.
  - Logs should show `prepared … generated=n`, then `cached=n` on the button press.
  - Next, add `crew-calls` to the Community Call's sections and check the preview the day before.

## Decisions for Snax

- **D1** Unpublished newest call: say "notes still in review" and skip (default), or read the older
  published call with its date ("dated")?
- **D2** Weekly crew-calls line: title (default), or the first summary sentence? Add action-item counts?
- **D3** Drop order: should `crew-calls` outlast task changes and priorities (proposed), or even
  `last-call`?
- **D4** Raise the max script length to 180 s (needed for about 6 crews), or keep 120 s and cap at 3-4
  crews?
- **D5** "Approved subset" of an unpublished call: skip it (proposed; the nudge plus one-click publish
  covers it), or build per-item approval?
- **D6** Nudge target: the capo review channel only (proposed), or also DM the event's host? A DM
  needs a host mapping we don't have per event.
- **D7** Pending-calls count line ("two more crew calls are still being reviewed"): include it, or
  stay silent?
- **D8** Pre-render lead: 60 min (proposed), or earlier, e.g. right after the day-before nudge? An
  earlier render is more often rebuilt.

## Snax's decisions (2026-11-29)
- Unpublished last call: SKIP it. If a crew's newest call is still in review, say nothing about that crew's last call (never read an older call as if it were new).
- Calendar reminder: BOTH. Metalhead posts this week's crew calls in the call chat (checklist button) AND his spoken updates end with this week's call schedule.
- The prod checklist step "Remind everyone about https://calendar.pizzadao.xyz" is where the calendar button should attach.
