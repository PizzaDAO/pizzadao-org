# Tasks

Stages: todo · doing · stuck · review · done · skip — Priority: P1 (highest) … P4
Imported from the project Google Sheet on 2026-10-04; this file is now the source of truth.

## Open

| ID | Task | Stage | Priority | Due | Lead | Tags | Plan | PR | Notes |
|----|------|-------|----------|-----|------|------|------|----|-------|
| parmesan-10386 | Deliver POAPs automatically to people on the discord channel attendance | todo | P3 |  |  |  |  |  | manual POAP claims shipped in #192; automatic delivery still to do (later); 2026-11-21: paused by Snax |
| marinara-32633 | generated nametags for rsvp'd members | todo | P2 |  |  |  |  |  |  |
| calzone-93434 | Add Telegram login | review | P2 |  |  |  | plans/calzone-93434.md | #463 | account linking shipped in #128; sign in via the login bot (settings off by default, tester allowlist) |
| website-refuse-closed-claims | Website: refuse claiming closed crew tasks | review | P3 |  | Snax | crews |  | #460 | follow-up from plans/discord-task-command.md: Discord already refuses closed tasks, the website does not |
| bellpepper-80127 | Idea para dashboard: carpeta para subir memes de pizzadao y bennys xD | review | P2 |  |  |  | plans/bellpepper-80127.md | 462 | off until memes.enabled is switched on |
| pineapple-84122 | Auto-Invite member to event or one is near their city | review | P2 |  |  |  | plans/pineapple-84122.md | 465 | opt-out invites; rsv-pizza feed PR 1397 |
| pineapple-71302 | add a email claiming system for memebes to claim a unique pizzadao emails | todo | P3 |  |  |  | plans/pineapple-71302-pizzadao-emails.md |  | 2026-10-17: on hold, not yet (Snax); 2026-11-21: only members level 8+ can claim |
| neapolitan-96018 | Crew page with start crew call button | review | P2 |  | Snax | crews | plans/neapolitan-96018.md | #466 | moved back from Done 2026-11-14: no evidence it shipped |
| discord-guild-channels-timeout | Discord: GET /guilds/{id}/channels times out in prod | review | P2 |  |  |  |  | #460 | found in plans/diavola-24729.md: GET /guilds/{id}/channels times out in prod; blanks public channel names on profiles and recaps |

## Done

| ID | Task | Priority | Done | PR | Notes |
| call-chapter-timestamps | Call chapters land at the right times (model returns mm:ss, code converts) + chapters backfill script | done | 2026-12-01 | #491 | 13 Discord calls re-chaptered |
| x-import-retime | X import: fix VAD token times, --no-vad, transcript-only re-import, summary drafts | done | 2026-12-02 | #492 | 20 imported calls retimed; published import left as is |
| chapter-prompt-tighten | Tighter chapter rules; full spelling list in summary prompts | done | 2026-12-02 | #493 |  |
| hydration-418 | Fix intermittent hydration error #418 on /join and /login; trivia test tolerance fix | done | 2026-12-02 | #494 | fixes flaky CI build check |
| olive-55290 | Better action-item extraction from the full call transcript: complete lists, suggestedBy filled, no double processing | review | 2026-12-01 | #483 | all behind settings, off by default: calls.actionItemsRulesEnabled (stricter rules) and calls.actionExtractEnabled (two-pass extraction); no migration |
| mushroom-71925 | PFP generator and member card fixes (call 11/29): bigger hover card, flat tan waist-up no-weapon portraits, X thread as style refs and admin PFP import, admin draw portrait for members | review | 2026-12-01 | #484 | no new drawings for thread members; import and draws run later from the admin pages |
| garlic-48812 | Metalhead's call updates are current and cover the week (honest last call, crew calls this week, calendar button, review nudge, pre-rendered audio and preview) | review | 2026-12-01 | #482 | everything off by default behind settings; adds one table (CallUpdatesNotice), migration NOT applied to prod |
| ricotta-93158 | Call participants vote on the next Pizza Collection song: a vote for every house band song at the start of a call, until a host stops the music | review | 2026-12-01 | #487 | everything off by default behind calls.songVoteEnabled (env CALL_SONG_VOTE_ENABLED); needs pizza-radio#9 deployed and a recorder redeploy; migration 20270110090000_live_song_vote NOT applied to prod |
| pepperoni-60431 | Hackathon tracker: Metalhead and pizzadao.org find hackathons (Discord, calls, CryptoGrantWire, ETHGlobal, Devfolio), the biz_dev crew approves them, approved ones post to Discord and become a mission | review | 2026-12-01 | #486 | core only (store, sources, review queue, Discord posting, mission); everything off by default; migration 20270109090000_hackathons NOT applied to prod; team forming and submissions follow |
| sausage-31207 | Community Call host checklist: Post on X buttons, kitchen link button, hosts-chat reminder that waits for the call tweet, city pings where it is daytime | review | 2026-12-01 | #485 | everything off by default behind settings; migration 20270109090000_call_automation NOT applied to prod; no X API; GPP count skipped until spring |
| artichoke-82046 | Public treasury page | review | 2026-12-01 | #488, #489 | pizzadao.org/treasury and /api/public/treasury; off by default behind treasury.publicEnabled (env TREASURY_PUBLIC_ENABLED) and treasury.navLinkEnabled; no migration |
| task-add-row-cap | /task add: refuse adds once a crew has as many active tasks as the crew editor allows | P4 | 2026-11-21 | #460 | Dropped 2026-11-21: Snax wants no active-task limit; editor cap raised instead |
| oregano-27514 | Trivia: Discord bot + pizzadao.org/trivia | P2 | 2026-11-21 | #410 #417 #433 #435 #438 #449 #452 #454 #455 | Live since 2026-11-19 (20 $PEP Discord wins); suggestions (#449); web daily pays 5 $PEP since 2026-11-21 (#452); bank moved to DB + /admin/trivia editor (#454), 60 fresh questions imported 2026-11-20; matcher decimals fix (#455) |
| agenda-action-status | Call agenda opens with last call's action items and their status | P2 | 2026-11-17 | #396 | turned on 2026-11-17 |
| diavola-24729 | PEP jobs and economy pages: readable channel and member names; Discord replies show PizzaDAO names | P2 | 2026-11-17 | #397, #398 | 18 junk job memos rewritten |
| profile-events-attended | Member profiles show events attended (rsv.pizza check-ins, Unlock tickets, POAPs; link an rsv.pizza account by email) | P2 | 2026-11-17 | #392 | live 2026-11-17 |
| discord-bounty-command | Discord /bounty command: list and claim PEP bounties | P2 | 2026-11-17 | #389 | shipped, then turned off and unregistered (crew tasks via /task instead) |
| discord-task-add | Discord /task add: crew leads and admins create a crew task from Discord | P2 | 2026-11-17 | #394 | registered and live 2026-11-17 |
| discord-task-command | Discord /task command: list open crew tasks and sign up for one from Discord | P2 | 2026-11-17 | #391 | member idea from #general; live 2026-11-17 |
| mozzarella-67760 | Add Language Preference to the dashboard | P2 | 2026-09-29 | #121 | commit 404c4ab4 "Extract LanguageEditor and add language preference to the dashboard" |
| buffalo-96244 | Support ticket function | P3 | 2026-10-02 | #128 |  |
| pizzaiolo-13628 | update timezone for crewsheet | P2 | 2026-10-02 | #125 | when someone selects their city, the timezone should auto format to their local pov |
| garlic-67660 | page of Print Materials to make it easy for members to print stickers etc | P2 | 2026-09-29 | #119 |  |
| jalapeno-34126 | Add animation/pop up to signal your profile has been completed | P2 | 2026-09-29 | #122 |  |
|----|------|----------|------|----|-------|
| tax-form-native | Host the Rare Pizzas tax-form page natively at app.pizzadao.org/tax-form (replaces the rsv.pizza redirect) | P1 | 2026-11-13 | #330 | backend CORS in rsv-pizza #1222; e2e passed on preview (W-8BEN) |
| tax-form-redirect | Redirect app.pizzadao.org/tax-form to rsv.pizza/tax-form | P2 | 2026-10-18 | #165 | superseded by tax-form-native (#330) |
| calzone-30418 | Recorder bot joins community calls, records, transcribes, summarizes, and posts them on the website | P2 | 2026-10-30 | #175,#176,#178 | Phase 0+1 (#174) and Phase 2 (#175) merged; recorder live on Railway. 10-20: no crew calls recorded (only started on Discord ACTIVE); trigger fix #176 merged and deployed to Railway 10-20 21:45 UTC. Next: verify first real call (Education Crew 10-21 15:00 UTC), add DEEPGRAM_API_KEY on Railway |
| oregano-41907 | Welcome new Pizza Trainees by DM + welcome channel: "Welcome to PizzaDAO! Grab a name at https://app.pizzadao.org" | P2 | 2026-10-18 | #173 | Gated by TRAINEE_NICK_ENABLED; optional TRAINEE_WELCOME_CHANNEL_ID |
| blackolive-55617 | Mafia Spotlight Submission form | P2 | 2026-10-18 | #169 | Needs a "Mafia Spotlight" row in the webhooks sheet |
| jalapeno-82565 | Custom Crew Bounties 🏴‍☠️ | P2 | 2026-10-18 | #172 |  |
| artichoke-67361 | it should truncate non alphanumeric characters from names on signup | P3 | 2026-10-18 | #171 |  |
| woodfired-65373 | Check box mafia role and suggest buying a box | P3 | 2026-10-18 | #170 |  |
| zucchini-21674 | if the user's already in pizzadao's discord, don't ask for permission to join servers for them | P3 | 2026-10-18 | #168 |  |
| anchovy-52918 | Bot names new Discord joiners "Pizza Trainee" unless they've signed up on app.pizzadao.org | P2 | 2026-10-18 | #166 | Ships disabled; enable with TRAINEE_NICK_SINCE + TRAINEE_NICK_ENABLED |
| napoletana-52080 | pizza noob role logic | P3 | 2026-10-18 |  | Covered by anchovy-52918 (Pizza Noob role for trainees; removed on Level 2 completion) |
| olive-40696 | add region role setting to onboarding flow | P1 | 2026-04-12 | #17 |  |
| pizzaiolo-47022 | prompt the signing up user to join their nearest city's telegram group | P2 | 2026-04-28 | #23 |  |
| stromboli-34263 | prettify writes to crew sheet: biz_dev, comms, creative | P2 | 2026-04-30 | #47 |  |
| artichoke-49514 | Integrate Missions Channel to the profile dashboard to track member progress easier. | P3 | 2026-04-30 | #31 | sheet pepperoni-payout piece unverified (was: when somebody completes a mission, it should update a sheet so we can track and send pepperoni for completing missions) |
