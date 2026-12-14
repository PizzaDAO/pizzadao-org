// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'

vi.mock('@/app/lib/db', () => ({ prisma: {} }))

import { SETTINGS, SETTING_KEYS, TRANSCRIPTION_KEYTERMS_DEFAULT, isSettingKey, parseSetting } from './registry'
import { ECONOMY_SETTINGS } from './economy-settings'
import { CALL_AUTOMATION_SETTINGS } from './call-automation-settings'
import { CONTENT_SETTINGS } from './content-settings'
import { DEFAULT_BUDDY_INTRO_TEXT } from './buddy-settings'

const ECONOMY_KEYS = new Set<string>([...Object.keys(ECONOMY_SETTINGS), ...Object.keys(CONTENT_SETTINGS)])
import { CALL_TRANSCRIPT_MIN_LEVEL, CALL_SUMMARY_MIN_LEVEL, CALL_ACTION_ITEMS_MIN_LEVEL, CALL_CHAPTERS_MIN_LEVEL } from '@/app/lib/calls/transcript-access'
import { HUMAN_RELEASE_MIN_LEVEL, NEW_ACCOUNT_DAYS } from '@/app/lib/mission-verify/policy'
import { DPR_ONLY_MIN_LEVEL } from '@/app/lib/mission-review-access'
import {
  DISAVOW_APPEAL_COOLDOWN_DAYS, DISAVOW_DECISION_DAYS, DISAVOW_LISTING_MONTHS, DISAVOW_MIN_LEVEL, DISAVOW_NOMINATIONS_PER_WINDOW,
  DISAVOW_NOMINATION_WINDOW_DAYS, DISAVOW_WINDOW_DAYS, DISAVOW_YES_THRESHOLD,
} from '@/app/lib/disavow/constants'
import { SLA_HOURS, DIGEST_MAX_LINES } from '@/app/lib/mission-verify/sla'
import { MAX_MISSION_ATTEMPTS } from '@/app/lib/missions'

describe('settings registry', () => {
  it('has unique, well-formed keys and no secret-like names', () => {
    expect(new Set(SETTING_KEYS).size).toBe(SETTING_KEYS.length)
    for (const key of SETTING_KEYS) {
      expect(key).toMatch(/^[a-z][a-zA-Z]*(\.[a-zA-Z]+)+$/)
      // "city keys" are rsv.pizza directory names (public), not credentials.
      expect(key.replace(/CityKeys$/, '')).not.toMatch(/secret|token|key|password/i)
      expect(SETTINGS[key].key).toBe(key)
    }
  })

  it('every default passes its own schema and failure values are integers', () => {
    for (const key of SETTING_KEYS) {
      const def = SETTINGS[key]
      expect(parseSetting(key, def.default).ok).toBe(true)
      // A failure value may sit outside the editable bounds on purpose (the strictest value, e.g. level 1).
      if (def.input.type === 'int') {
        if (typeof def.onReadFailure === 'object') expect(Number.isInteger(def.onReadFailure.value)).toBe(true)
        expect(def.input.min).toBeLessThanOrEqual(def.default as number)
        expect(def.input.max).toBeGreaterThanOrEqual(def.default as number)
      } else if (['text', 'date', 'url', 'channel', 'role'].includes(def.input.type)) {
        expect(typeof def.default).toBe('string')
      }
    }
  })

  it('locks every default to the constant it replaced (deploying changes no behaviour)', () => {
    expect(SETTINGS['calls.transcriptMinLevel'].default).toBe(CALL_TRANSCRIPT_MIN_LEVEL)
    expect(SETTINGS['calls.summaryMinLevel'].default).toBe(CALL_SUMMARY_MIN_LEVEL)
    expect(SETTINGS['calls.actionItemsMinLevel'].default).toBe(CALL_ACTION_ITEMS_MIN_LEVEL)
    expect(SETTINGS['calls.chaptersMinLevel'].default).toBe(CALL_CHAPTERS_MIN_LEVEL)
    expect(SETTINGS['missions.humanReleaseMinLevel'].default).toBe(HUMAN_RELEASE_MIN_LEVEL)
    expect(SETTINGS['missions.newAccountDays'].default).toBe(NEW_ACCOUNT_DAYS)
    expect(SETTINGS['missions.dprOnlyMinLevel'].default).toBe(DPR_ONLY_MIN_LEVEL)
    expect(SETTINGS['disavow.minLevel'].default).toBe(DISAVOW_MIN_LEVEL)
    expect(SETTINGS['missions.slaHours'].default).toBe(SLA_HOURS)
    expect(SETTINGS['missions.slaDigestMaxLines'].default).toBe(DIGEST_MAX_LINES)
    expect(SETTINGS['missions.maxAttempts'].default).toBe(MAX_MISSION_ATTEMPTS)
    expect(SETTINGS['disavow.yesThreshold'].default).toBe(DISAVOW_YES_THRESHOLD)
    expect(SETTINGS['disavow.decisionDays'].default).toBe(DISAVOW_DECISION_DAYS)
    expect(SETTINGS['disavow.windowDays'].default).toBe(DISAVOW_WINDOW_DAYS)
    expect(SETTINGS['disavow.nominationsPerWindow'].default).toBe(DISAVOW_NOMINATIONS_PER_WINDOW)
    expect(SETTINGS['disavow.nominationWindowDays'].default).toBe(DISAVOW_NOMINATION_WINDOW_DAYS)
    expect(SETTINGS['disavow.listingMonths'].default).toBe(DISAVOW_LISTING_MONTHS)
    expect(SETTINGS['disavow.appealCooldownDays'].default).toBe(DISAVOW_APPEAL_COOLDOWN_DAYS)
    // Telegram city mirrors: every switch off, no groups chosen, pacing as planned.
    expect(SETTING_KEYS.filter((k) => k.startsWith('telegram.') && !k.startsWith('telegram.dm')).map((k) => [k, SETTINGS[k].default])).toEqual([
      ['telegram.cityPostsEnabled', false],
      ['telegram.recapMirrorEnabled', false],
      ['telegram.agendaMirrorEnabled', false],
      ['telegram.announceMirrorEnabled', false],
      ['telegram.sessionMirrorEnabled', false],
      ['telegram.hostMatchEnabled', false],
      ['telegram.hostMatchDiscordLine', 'Prefer Telegram? Confirm here: {link}'],
      ['telegram.hostMatchConfirmText', 'Confirm this Telegram for your PizzaDAO account. Only tap the button if you just asked for this in the PizzaDAO app.'],
      ['telegram.hostMatchConfirmButton', 'Confirm'],
      ['telegram.hostMatchInviteText', 'PizzaDAO would like to send you call follow-ups here. Tap the button to confirm, or ignore this message.'],
      ['telegram.hostMatchInviteButton', 'Confirm'],
      ['telegram.crewCityGroups', []],
      ['telegram.announceCityKeys', []],
      ['telegram.maxSendsPerRun', 25],
      ['telegram.groupGapSeconds', 10],
      ['telegram.postMaxAgeHours', 12],
      ['telegram.hostMatchMode', 1],
      ['telegram.hostMatchRecheckDays', 14],
      ['telegram.hostMatchDailyHashes', 1000],
    ])
    // Events attended: off by default, tickets shown, weekly re-check, rsv.pizza endpoints and audience.
    expect(SETTING_KEYS.filter((k) => k.startsWith('profile.eventsAttended.')).map((k) => [k, SETTINGS[k].default])).toEqual([
      ['profile.eventsAttended.enabled', 0],
      ['profile.eventsAttended.countTickets', 1],
      ['profile.eventsAttended.rsvRecheckDays', 7],
      ['profile.eventsAttended.rsvLinkUrl', 'https://rsv.pizza/link/pizzadao'],
      ['profile.eventsAttended.rsvApiUrl', 'https://api.rsv.pizza'],
      ['profile.eventsAttended.rsvJwksUrl', 'https://api.rsv.pizza/.well-known/jwks.json'],
      ['profile.eventsAttended.rsvLinkIssuer', 'https://api.rsv.pizza'],
      ['profile.eventsAttended.rsvLinkAudience', 'pizzadao.org'],
    ])
    expect(SETTING_KEYS.filter((k) => k.startsWith('nametags.')).map((k) => [k, SETTINGS[k].default])).toEqual([
      ['nametags.enabled', 0],
      ['nametags.matchWallets', 1],
      ['nametags.maxIdentifiers', 500],
      ['nametags.maxCrews', 2],
      ['nametags.fields.city', 1],
      ['nametags.fields.crews', 1],
      ['nametags.fields.level', 1],
    ])
    // And the literal values today (a change here is a deliberate, reviewed change).
    expect(SETTING_KEYS.filter((k) => !k.startsWith('guide.') && !k.startsWith('treasury.') && !k.startsWith('followups.') && !k.startsWith('payments.') && !k.startsWith('proposals.') && !k.startsWith('telegram.') && !k.startsWith('sheets.') && !k.startsWith('map.') && !k.startsWith('reminders.') && !k.startsWith('crews.') && !k.startsWith('crewCall.') && !k.startsWith('members.') && k !== 'wallets.requireSignature' && !k.startsWith('nametags.') && !k.startsWith('profile.eventsAttended.') && !k.startsWith('calls.updates') && !(k in CALL_AUTOMATION_SETTINGS) && k !== 'discord.metalheadCommandEnabled' && !ECONOMY_KEYS.has(k)).map((k) => [k, SETTINGS[k].default])).toEqual([
      ['calls.transcriptMinLevel', 6],
      ['calls.summaryMinLevel', 5],
      ['calls.actionItemsMinLevel', 4],
      ['calls.chaptersMinLevel', 3],
      ['missions.humanReleaseMinLevel', 6],
      ['missions.newAccountDays', 30],
      ['missions.dprOnlyMinLevel', 8],
      ['missions.liveUpdateSeconds', 15],
      ['missions.slaHours', 48],
      ['missions.slaDigestMaxLines', 15],
      ['missions.maxAttempts', 3],
      ['disavow.minLevel', 5],
      ['passport.enabled', 0],
      ['passport.checkInRadiusM', 150],
      ['passport.maxAccuracyM', 150],
      ['passport.maxNewStampsPerDay', 5],
      ['passport.revisitCooldownHours', 20],
      ['passport.publicDelayHours', 6],
      ['passport.maxTravelKmPerHour', 900],
      // Phase 3: disavow voting rules.
      ['disavow.yesThreshold', 3],
      ['disavow.decisionDays', 7],
      ['disavow.windowDays', 14],
      ['disavow.nominationsPerWindow', 3],
      ['disavow.nominationWindowDays', 30],
      ['disavow.listingMonths', 12],
      ['disavow.appealCooldownDays', 90],
      // Phase 3: switches default to the behaviour before they existed (env is the fallback; see toggles.ts)...
      ['missions.verifiersEnabled', false],
      ['missions.reviewCardsEnabled', false],
      ['calls.recapPostEnabled', false],
      ['calls.capoReviewEnabled', false],
      ['calls.reviewCardsEnabled', false],
      ['calls.reviewCardMaxAgeDays', 14],
      ['calls.recapMentionPing', true],
      ['calls.recapLiveStatusEnabled', false],
      ['calls.recapMemberLinksEnabled', true],
      ['education.sessionAnnounceEnabled', false],
      ['calls.agendaPostEnabled', false],
      ['calls.agendaReviewEnabled', false],
      ['calls.agendaReviewOpenFirst', false],
      ['calls.agendaLinks', ''],
      ['calls.attendanceExcludeIds', ''],
      ['calls.attendanceCrewAliases', 'community = community_call'],
      ['calls.recordableVoiceChannels', ''],
      ['calls.crewVoiceChannels', ''],
      ['calls.attendanceMinMinutes', 5],
      ['calls.attendanceShortCallPercent', 50],
      ['calls.attendanceSpeakersAlwaysCount', true],
      ['calls.welcomeEnabled', false],
      ['calls.welcomeTemplate', 'Welcome {members} to the {call} 🍕'],
      ['calls.welcomeBatchSeconds', 20],
      ['calls.recordingLine', "🔴 This call is recorded and transcribed; audio stays private. Leave the call if you'd rather not be recorded."],
      ['calls.startNotice', ''],
      ['calls.endSongTriggerEnabled', false],
      ['calls.endSongMinHumans', 1],
      ['calls.playOutCommandEnabled', false],
      ['calls.playOutAnyMember', false],
      ['calls.startBandEnabled', false],
      ['calls.startBandCalls', 'Community Call'],
      ['calls.songVoteEnabled', false],
      ['calls.songVoteMaxSeconds', 90],
      ['calls.songVoteCloseLeadSeconds', 8],
      ['calls.songVoteParticipantsOnly', true],
      ['calls.songVoteShowResults', true],
      ['calls.songVoteQuestion', 'Next song?'],
      ['calls.transcriptionTerms', TRANSCRIPTION_KEYTERMS_DEFAULT],
      ['calls.startBandMaxSongs', 1],
      ['calls.supersedeMaxDeferMinutes', 30],
      ['calls.dstFixEnabled', false],
      ['calls.dstFixDryRun', true],
      ['calls.dstFixMaxShiftMinutes', 120],
      ['calls.endSongCrewMap', 'Ops = Ops\nTech = Tech\nComms = Comms\nBiz Dev = Biz Dev\nEvents = Events\nArt = Art\nMerch = Merch\nReal Estate = Real Estate\nGovernance = Governance'],
      ['calls.liveAnnounceCommandEnabled', false],
      ['calls.liveAnnounceAutoEnabled', false],
      ['calls.startWelcomeEnabled', false],
      ['calls.startWelcomeCrews', ['community_call']],
      ['calls.startWelcomeTemplate', "Welcome to the {date} {call}![[ We'll be following the [agenda](<{agenda}>).]][[ We're also streaming on X: {stream}]]"],
      ['calls.startWelcomeWaitMinutes', 20],
      ['calls.startWelcomeWithoutStream', true],
      ['calls.liveReminderEnabled', false],
      ['calls.liveReminderMinutes', 3],
      ['calls.liveAnnounceChannelId', ''],
      ['calls.liveAnnounceEveryone', false],
      ['calls.liveAnnounceDiscordTemplate', "🍕🤙 We're live! Our community call is starting now.\nJoin: {eventLink}\nVoice: {voiceChannel}[[\nAlso streaming: {streamLink}]]"],
      ['calls.liveAnnounceTelegramTemplate', "🍕🤙 We're live! Our community call is starting now. Join: {eventLink}[[ Also streaming: {streamLink}]]"],
      ['calls.liveAnnounceXTemplate', "🍕🤙 We're live on {eventLink} for our community call![[ Also streaming: {streamLink}]]"],
      ['calls.liveReminderTemplate', 'Community Call is live now. Join: {eventLink}[[ Also streaming: {streamLink}]]'],
      ['calls.liveTelegramCityKeys', []],
      ['calls.liveRandomCityKeys', []],
      ['calls.liveRandomCityNoRepeat', 4],
      ['calls.liveStreamAskChannelId', ''],
      ['calls.liveStreamAskTemplate', '📡 The Community Call is live. Going live on X? Run /live and paste the stream link.'],
      ['calls.liveReminderCityKeys', []],
      ['calls.progressReportEnabled', false],
      ['calls.progressMaxItems', 8],
      ['calls.progressShowFollowups', false],
      ['calls.liveActionItemsEnabled', false],
      ['calls.chatActionItemsEnabled', false],
      ['calls.liveActionItemsCrews', ''],
      ['calls.liveChunkSeconds', 150],
      ['calls.liveWindowMinutes', 8],
      ['calls.liveActionItemsMaxPerCall', 10],
      ['calls.liveMaxChunksPerCall', 40],
      ['calls.liveMaxAudioMinutesPerCall', 120],
      ['calls.liveViewEnabled', false],
      ['calls.liveStreamLinks', ''],
      ['calls.livePushSeconds', 20],
      ['calls.liveStaleSeconds', 120],
      ['calls.liveAfterRecordingEmptySeconds', 120],
      ['calls.liveMaxHours', 4],
      ['calls.liveHostRoleIds', ''],
      ['calls.liveQuestionMaxPerMember', 5],
      ['calls.liveQuestionMinGapSeconds', 20],
      ['calls.hostChecklist', expect.stringContaining('0 min | Start the stream')],
      ['calls.closingSongCrew', 'Amore'],
      ['calls.hostChecklistMinLevel', 4],
      ['calls.livePollSeconds', 10],
      ['calls.liveItemsRetentionDays', 30],
      ['calls.chatActionPrefixes', 'action:, ai:, todo:'],
      ['calls.liveActionItemsModel', ''],
      ['calls.actionItemsRulesEnabled', false],
      ['calls.actionExtractEnabled', false],
      ['calls.actionExtractEchoFilter', true],
      ['calls.actionExtractModel', ''],
      ['calls.actionExtractChunkMinutes', 12],
      ['calls.botNames', 'Metalhead'],
      ['calls.liveActionItemNote', 'Added to the call notes for review.'],
      ['calls.taskProposalsEnabled', false],
      ['calls.taskProposalsCrews', ''],
      ['calls.taskProposalsMaxPerCall', 15],
      ['calls.taskProposalMaxDays', 14],
      ['calls.taskProposalsModel', ''],
      ['calls.taskProposalsNudgeEnabled', false],
      ['calls.taskProposalCardsEnabled', false],
      ['calls.taskProposalsAutoApply', false],
      ['calls.taskProposalsDefaultCrew', 'ops'],
      ['calls.taskProposalsCrewHints', ''],
      ['vouches.dailyLimit', 50],
      ['vouches.requestsEnabled', false],
      ['vouches.requestDailyLimit', 5],
      ['vouches.requestCooldownDays', 14],
      ['vouches.quickVouchEnabled', false],
      ['vouches.showVouchersEnabled', false],
      ['dashboard.levelCardEnabled', false],
      ['dashboard.startHereMaxLevel', 2],
      ['discord.vouchCommandEnabled', false],
      ['discord.levelCommandEnabled', false],
      ['discord.profileCommandEnabled', false],
      ['discord.bountyCommandEnabled', false],
      ['discord.taskCommandEnabled', false],
      ['calls.importedRecapPostEnabled', false],
      ['calls.importedFollowupsEnabled', false],
      ['calls.importedAgendaContext', false],
      ['calls.importedAutoSummarize', false],
      ['calls.attendanceFromRecordings', false],
      ['calls.bulkActionMax', 50],
      ['disavow.enabled', false],
      ['reengage.enabled', false],
      ['discord.welcomeDeleteOnLeaveEnabled', false],
      ['onboarding.traineeNickEnabled', false],
      ['onboarding.traineeNickHealEnabled', false],
      ['names.requireThemed', false],
      ['mafia.rankFreshHours', 26],
      ['profile.collectionStatsFreshHours', 26],
      ['mafia.rankPrecomputeConcurrency', 4],
      ['games.enabled', false],
      ['crime.enabled', false],
      ['portrait.enabled', false],
      ['portrait.weaponCheckEnabled', true],
      ['portrait.weaponCheckModel', ''],
      ['portrait.styleRefsEnabled', true],
      ['pfp.restyleEnabled', false],
      ['pfp.unlockedDmEnabled', false],
      ['pfp.readyDmEnabled', false],
      ['pfp.allowedBaseKinds', ['mafia', 'restyle']],
      ['pfp.minCompletedLevel', 2],
      ['imageReview.minCompletedLevel', 2],
      ['pfp.lockedReviewLink', ''],
      ['pfp.restylePerUnlock', 2],
      ['pfp.restyleDailyLimit', 3],
      ['pfp.restyleMonthlyBudgetUsd', 50],
      ['pfp.restyleRefusalDailyLimit', 3],
      ['pfp.restyleCostCents', 20],
      ['defaultPfp.assignEnabled', false],
      ['defaultPfp.reuseApproved', false],
      ['defaultPfp.minYesVotes', 1],
      ['defaultPfp.votedDownMargin', 1],
      ['defaultPfp.recentActiveDays', 60],
      ['defaultPfp.assignPerRun', 500],
      ['defaultPfp.generatePerRun', 10],
      ['defaultPfp.generateDailyMax', 50],
      ['defaultPfp.generateMonthlyBudgetUsd', 25],
      ['defaultPfp.generateCostCents', 10],
      ['ai.imageModels', ['gpt-image-1.5', 'gpt-image-1']],
      ['pfp.outfitOverlayEnabled', false],
      ['jobs.verifyPosts', true],
      ['jobs.unverifiableJobsPayOnClick', true],
      ['tickets.discoveryTerms', 'pizza\npizzadao\npizza party\nbitcoin pizza day'],
      ['tickets.scanIntervalHours', 24],
      ['tickets.rescanCooldownMinutes', 10],
      ['shop.itemGrantsEnabled', true],
      ['shop.sheetSyncEnabled', false],
      // ...and channels and roles to "not set here" (the env value, then the built-in id, apply).
      ['discord.missionReviewChannelId', ''],
      ['discord.callReviewChannelId', ''],
      ['discord.missionsAnnounceChannelId', ''],
      ['discord.announceChannelId', ''],
      ['discord.callVoiceChannelId', ''],
      ['discord.educationChannelId', ''],
      ['discord.educationEventChannelId', ''],
      ['discord.educationGeneralChannelId', ''],
      ['discord.dstFixChannelId', ''],
      ['discord.proposalsChannelId', ''],
      ['discord.proposalsOpsChannelId', ''],
      ['discord.supportChannelId', ''],
      ['discord.spotlightChannelId', ''],
      ['discord.suggestionsChannelId', ''],
      ['discord.welcomeChannelId', ''],
      ['discord.traineeWelcomeChannelId', ''],
      ['discord.proposalsPingRoleId', ''],
      ['missions.slaPingRoleId', ''],
      ['missions.reviewerRoleIds', []],
      ['announce.roleIds', []],
      ['articles.authorRoleIds', []],
      // "Sign in with Telegram": off, no testers listed, 5 minutes, no admin powers.
      ['auth.telegramSignInEnabled', false],
      ['auth.telegramSignInAllowlist', []],
      ['auth.telegramSignInTtlMinutes', 5],
      ['auth.telegramSignInAdminAllowed', false],
      ['auth.telegramSignInSessionDays', 7],
      ['auth.telegramSignInClaimSeconds', 120],
      ['calls.eventLocalTimes', []],
      ['site.hostRedirectEnabled', false],
      ['site.hostRedirectPermanent', false],
      ['site.sessionBridgeEnabled', false],
      ['onboarding.laneCardsEnabled', false],
      ['marketing.newsletterEnabled', false],
      ['marketing.contactEnabled', false],
      ['marketing.contactNotifyEmail', ''],
      ['newsletter.confirmEmailsEnabled', false],
      ['newsletter.memberOptInEnabled', false],
      ['newsletter.fromName', ''],
      ['newsletter.fromAddress', ''],
      ['newsletter.replyTo', ''],
      ['newsletter.draftEnabled', false],
      ['newsletter.xSpaceEnabled', true],
      ['newsletter.xSpaceLocalTime', '16:20'],
      ['newsletter.xSpaceTimeZone', 'America/New_York'],
      ['newsletter.xSpaceDayOfMonth', 22],
      ['newsletter.xProfileUrl', ''],
      ['newsletter.approverRoleIds', []],
      ['newsletter.draftModel', ''],
      ['newsletter.promptExtra', ''],
      ['newsletter.articlesWindowDays', 31],
      ['newsletter.articlesMax', 5],
      ['newsletter.eventsWindowDays', 45],
      ['newsletter.maxCallCrews', 8],
      ['newsletter.callOwnerNames', true],
      ['education.editEnabled', false],
      ['education.publicListingEnabled', false],
      ['education.dashboardCardEnabled', false],
      ['education.defaultLengthMinutes', 60],
      ['education.descriptionTemplate', ''],
      ['education.publicIntroText', ''],
      ['education.sessionCrewIds', ['education']],
      ['buddy.enabled', false],
      ['buddy.introThreadsEnabled', false],
      ['buddy.rewardEnabled', false],
      ['buddy.publicRecognitionEnabled', false],
      ['buddy.minLevel', 4],
      ['buddy.maxActivePerBuddy', 2],
      ['buddy.completionLevel', 2],
      ['buddy.introRecheckHours', 24],
      ['buddy.maxCancelsPerRun', 3],
      ['buddy.rewardMissionId', 0],
      ['discord.buddyChannelId', ''],
      ['buddy.introText', DEFAULT_BUDDY_INTRO_TEXT],
      ['trivia.enabled', false],
      ['trivia.dryRun', false],
      ['trivia.rewardPep', 20],
      ['trivia.webDailyRewardPep', 0],
      ['trivia.channelId', ''],
      ['trivia.roundsPerDay', 3],
      ['trivia.disabledQuestionIds', []],
      ['memes.enabled', false],
      ['memes.requireApproval', true],
      ['memes.minCompletedLevel', 1],
      ['memes.maxUploadBytes', 4 * 1024 * 1024],
      ['memes.maxGifFrames', 300],
      ['memes.maxUploadsPerDay', 10],
      ['memes.maxPending', 20],
      ['memes.autoHideReports', 3],
      ['manuals.freshnessEnabled', false],
      ['manuals.staleAfterDays', 365],
      ['manuals.hideDrafts', false],
      ['manuals.hideReplaced', false],
      ['features.publicEnabled', false],
      ['features.exportEnabled', false],
      ['features.navLinkEnabled', false],
      ['features.showOps', false],
      ['features.introText', ''],
      ['features.contributeUrl', ''],
      ['features.crewId', ''],
      ['features.githubCacheMinutes', 60],
      ['proofOfPizza.itemId', 0],
      ['proofOfPizza.dmOnPurchase', false],
      ['proofOfPizza.siteUrl', 'https://proofof.pizza'],
      ['hackathons.enabled', false],
      ['hackathons.postEnabled', false],
      ['hackathons.teamsEnabled', false],
      ['hackathons.teamThreadsEnabled', false],
      ['hackathons.commandEnabled', false],
      ['hackathons.source.discordEnabled', false],
      ['hackathons.source.callsEnabled', false],
      ['hackathons.source.telegramEnabled', false],
      ['hackathons.source.ethglobalEnabled', false],
      ['hackathons.source.devfolioEnabled', false],
      ['hackathons.source.devpostEnabled', false],
      ['hackathons.watchChannelIds', []],
      ['hackathons.privateWatchChannelIds', []],
      ['hackathons.telegramChannels', ['cryptograntwire']],
      ['hackathons.rssFeeds', ['https://sovereignsignal.substack.com/feed']],
      ['hackathons.pingRoleAllowlist', []],
      ['hackathons.approverCrewId', 'biz_dev'],
      ['hackathons.model', ''],
      ['discord.hackathonsChannelId', ''],
      ['discord.hackathonTeamsChannelId', ''],
      ['hackathons.maxTeamSize', 6],
      ['hackathons.maxRolePingsPerWeek', 3],
      ['hackathons.maxNewCandidatesPerRun', 15],
    ])
  })

  it('welcome template needs both placeholders; the recording line can never be empty', () => {
    expect(parseSetting('calls.welcomeTemplate', 'Hi {members}').ok).toBe(false)
    expect(parseSetting('calls.welcomeTemplate', 'Hi {call}').ok).toBe(false)
    expect(parseSetting('calls.welcomeTemplate', 'Hi {members} to {call}').ok).toBe(true)
    expect(parseSetting('calls.recordingLine', '   ').ok).toBe(false)
    expect(parseSetting('calls.recordingLine', 'We record.').ok).toBe(true)
    expect(parseSetting('calls.startNotice', '').ok).toBe(true)
    expect(parseSetting('calls.startNotice', 'x'.repeat(501)).ok).toBe(false)
    expect(parseSetting('calls.endSongCrewMap', 'Ops = Ops\nCommunity').ok).toBe(false)
    expect(parseSetting('calls.endSongCrewMap', 'Ops = Ops\nBiz Dev = Biz Dev').ok).toBe(true)
    expect(parseSetting('calls.welcomeBatchSeconds', 4).ok).toBe(false)
    expect(parseSetting('calls.welcomeBatchSeconds', 121).ok).toBe(false)
  })

  it('enforces bounds, integers and types', () => {
    expect(parseSetting('calls.transcriptMinLevel', 0).ok).toBe(false)
    expect(parseSetting('calls.transcriptMinLevel', 10).ok).toBe(false)
    expect(parseSetting('calls.transcriptMinLevel', 9).ok).toBe(true)
    expect(parseSetting('calls.transcriptMinLevel', 1).ok).toBe(true)
    expect(parseSetting('calls.transcriptMinLevel', 5.5).ok).toBe(false)
    expect(parseSetting('calls.transcriptMinLevel', '6').ok).toBe(false)
    expect(parseSetting('calls.transcriptMinLevel', null).ok).toBe(false)
    expect(parseSetting('missions.slaHours', 337).ok).toBe(false)
    expect(parseSetting('missions.slaDigestMaxLines', 26).ok).toBe(false)
    expect(parseSetting('missions.maxAttempts', 11).ok).toBe(false)
    expect(parseSetting('missions.maxAttempts', 0).ok).toBe(false)
  })

  it('approval-authority settings can only be made stricter', () => {
    // Lowering is allowed, loosening is rejected by the bounds.
    expect(parseSetting('missions.dprOnlyMinLevel', 7).ok).toBe(true)
    expect(parseSetting('missions.dprOnlyMinLevel', 8).ok).toBe(true)
    expect(parseSetting('missions.dprOnlyMinLevel', 9).ok).toBe(false)
    expect(parseSetting('missions.dprOnlyMinLevel', 1).ok).toBe(false)
    expect(parseSetting('missions.humanReleaseMinLevel', 5).ok).toBe(true)
    expect(parseSetting('missions.humanReleaseMinLevel', 7).ok).toBe(false)
    expect(parseSetting('missions.newAccountDays', 60).ok).toBe(true)
    expect(parseSetting('missions.newAccountDays', 29).ok).toBe(false)
    for (const k of ['missions.dprOnlyMinLevel', 'missions.humanReleaseMinLevel', 'missions.newAccountDays'] as const) {
      expect(SETTINGS[k].stricterOnly).toBe(true)
    }
  })

  it('the session-crews gate fails closed (an unreadable setting means no crews)', () => {
    expect(SETTINGS['education.sessionCrewIds'].onReadFailure).toBe('throw')
  })

  it('money-hold and approval settings fail to their strictest value', () => {
    expect(SETTINGS['missions.humanReleaseMinLevel'].onReadFailure).toEqual({ value: 1 })
    expect(SETTINGS['missions.newAccountDays'].onReadFailure).toEqual({ value: 365 })
    expect(SETTINGS['missions.dprOnlyMinLevel'].onReadFailure).toEqual({ value: 1 })
  })

  it('asks for confirmation when a content-access threshold is lowered', () => {
    const c = SETTINGS['calls.transcriptMinLevel'].confirm!
    expect(c(6, 4)).toMatch(/transcripts/i)
    expect(c(6, 8)).toBeNull()
    expect(SETTINGS['disavow.minLevel'].confirm!(5, 3)).not.toBeNull()
    expect(SETTINGS['disavow.minLevel'].confirm!(5, 7)).toBeNull()
  })

  it('disavow vote rules can only be made stricter (threshold 3+, decision time 7+ days), and are bounded', () => {
    expect(parseSetting('disavow.yesThreshold', 2).ok).toBe(false)
    expect(parseSetting('disavow.yesThreshold', 1).ok).toBe(false)
    expect(parseSetting('disavow.yesThreshold', 3).ok).toBe(true)
    expect(parseSetting('disavow.yesThreshold', 5).ok).toBe(true)
    expect(parseSetting('disavow.yesThreshold', 21).ok).toBe(false)
    expect(parseSetting('disavow.decisionDays', 6).ok).toBe(false)
    expect(parseSetting('disavow.decisionDays', 10).ok).toBe(true)
    expect(parseSetting('disavow.decisionDays', 31).ok).toBe(false)
    for (const k of ['disavow.yesThreshold', 'disavow.decisionDays'] as const) expect(SETTINGS[k].stricterOnly).toBe(true)
    expect(parseSetting('disavow.windowDays', 61).ok).toBe(false)
    expect(parseSetting('disavow.listingMonths', 0).ok).toBe(false)
    expect(parseSetting('disavow.appealCooldownDays', 6).ok).toBe(false)
  })

  it('proposals settings ship off, stricter-only, and fail to the strictest value', () => {
    expect(SETTINGS['proposals.enabled'].default).toBe(false)
    expect(SETTINGS['proposals.windowDays'].default).toBe(7)
    expect(SETTINGS['proposals.generalAyes'].default).toBe(15)
    // The history display settings: off until switched on, bounded page size, validated explorer JSON.
    expect(SETTINGS['proposals.historyEnabled'].default).toBe(false)
    expect(SETTINGS['proposals.pageSize'].default).toBe(50)
    expect(parseSetting('proposals.pageSize', 5).ok).toBe(false)
    expect(parseSetting('proposals.pageSize', 100).ok).toBe(true)
    expect(parseSetting('proposals.explorers', '').ok).toBe(true)
    expect(parseSetting('proposals.explorers', '{"base":"https://basescan.org/tx/{tx}"}').ok).toBe(true)
    expect(parseSetting('proposals.explorers', '{"base":"http://x/{tx}"}').ok).toBe(false)
    expect(parseSetting('proposals.windowDays', 6).ok).toBe(false)
    expect(parseSetting('proposals.windowDays', 7).ok).toBe(true)
    expect(parseSetting('proposals.windowDays', 15).ok).toBe(false)
    expect(parseSetting('proposals.generalAyes', 14).ok).toBe(false)
    expect(parseSetting('proposals.generalAyes', 20).ok).toBe(true)
    for (const k of ['proposals.windowDays', 'proposals.generalAyes'] as const) expect(SETTINGS[k].stricterOnly).toBe(true)
    expect(SETTINGS['proposals.windowDays'].onReadFailure).toEqual({ value: 14 })
  })

  it('go-live settings: pilot off, no go-live moment, the 30-day Sesh default, the strictest caps', () => {
    expect(SETTINGS['proposals.pilotDiscordIds'].default).toEqual([])
    expect(SETTINGS['proposals.pilotWindowMinutes'].default).toBe(60)
    expect(parseSetting('proposals.pilotWindowMinutes', 29).ok).toBe(false)
    expect(parseSetting('proposals.pilotWindowMinutes', 30).ok).toBe(true)
    expect(parseSetting('proposals.pilotWindowMinutes', 1441).ok).toBe(false)
    expect(parseSetting('proposals.pilotDiscordIds', ['100000000000000001']).ok).toBe(true)
    expect(parseSetting('proposals.pilotDiscordIds', ['not an id']).ok).toBe(false)
    expect(SETTINGS['proposals.liveSince'].default).toBe('')
    expect(parseSetting('proposals.liveSince', '2026-12-01T18:00:00Z').ok).toBe(true)
    expect(parseSetting('proposals.liveSince', '2026-12-01').ok).toBe(false)
    expect(parseSetting('proposals.liveSince', 'yesterday').ok).toBe(false)
    expect(parseSetting('proposals.liveSince', '').ok).toBe(true)
    expect(SETTINGS['proposals.seshLinksUntil'].default).toBe('')
    expect(parseSetting('proposals.seshLinksUntil', '2026-12-31').ok).toBe(true)
    expect(parseSetting('proposals.seshLinksUntil', '2026-02-30').ok).toBe(false)
    // open proposals per member: stricter-only, default 3, a failed read gives 1
    expect(SETTINGS['proposals.maxOpenPerProposer'].default).toBe(3)
    expect(SETTINGS['proposals.maxOpenPerProposer'].stricterOnly).toBe(true)
    expect(SETTINGS['proposals.maxOpenPerProposer'].onReadFailure).toEqual({ value: 1 })
    expect(parseSetting('proposals.maxOpenPerProposer', 4).ok).toBe(false)
    expect(parseSetting('proposals.maxOpenPerProposer', 0).ok).toBe(false)
    expect(parseSetting('proposals.maxOpenPerProposer', 1).ok).toBe(true)
    // the cap's help names the tier coupling, and lowering it asks first
    expect(SETTINGS['payments.onApprovalCapUsd'].help).toMatch(/second-tier ayes/)
    expect(SETTINGS['payments.onApprovalCapUsd'].confirm?.(625, 500)).toMatch(/Lowering the cap/)
    expect(SETTINGS['payments.onApprovalCapUsd'].confirm?.(500, 625)).toBeNull()
    // the ping role's intended value is documented but never hard-coded
    expect(SETTINGS['discord.proposalsPingRoleId'].help).toMatch(/Super Voter/)
    expect(SETTINGS['discord.proposalsPingRoleId'].default).toBe('')
  })

  it('guide settings ship unset so unconfirmed handbook facts stay hidden', () => {
    const guide = SETTING_KEYS.filter((k) => k.startsWith('guide.'))
    expect(guide.length).toBeGreaterThan(0)
    for (const k of guide) {
      expect(SETTINGS[k].area).toBe('guide')
      expect([0, '']).toContain(SETTINGS[k].default)
      expect(SETTINGS[k].private).toBeFalsy()
    }
  })

  it('url settings accept https only (or empty)', () => {
    const k = 'guide.budgetTemplateUrl'
    expect(parseSetting(k, '').ok).toBe(true)
    expect(parseSetting(k, 'https://example.org/a?b=1').ok).toBe(true)
    expect(parseSetting(k, 'http://example.org').ok).toBe(false)
    expect(parseSetting(k, 'javascript:alert(1)').ok).toBe(false)
    expect(parseSetting(k, 'data:text/html,hi').ok).toBe(false)
    expect(parseSetting(k, 'https://user:pw@example.org').ok).toBe(false)
    expect(parseSetting(k, 'not a url').ok).toBe(false)
    expect(parseSetting(k, 'https://example.org/' + 'a'.repeat(300)).ok).toBe(false)
    expect(parseSetting(k, 5).ok).toBe(false)
  })

  it('url settings store the canonical href (trimmed, backslashes normalised)', () => {
    const k = 'guide.budgetTemplateUrl'
    expect(parseSetting(k, ' https://example.org ')).toEqual({ ok: true, value: 'https://example.org/' })
    expect(parseSetting(k, 'https://example.org/a\\b')).toEqual({ ok: true, value: 'https://example.org/a/b' })
    expect(parseSetting(k, '')).toEqual({ ok: true, value: '' })
  })

  it('date settings accept real ISO dates (or empty) only', () => {
    const k = 'guide.gppDate'
    expect(parseSetting(k, '').ok).toBe(true)
    expect(parseSetting(k, '2027-05-22').ok).toBe(true)
    expect(parseSetting(k, '2027-02-30').ok).toBe(false)
    expect(parseSetting(k, '22/05/2027').ok).toBe(false)
    expect(parseSetting(k, '2027-5-22').ok).toBe(false)
    expect(parseSetting(k, 20270522).ok).toBe(false)
  })

  it('text settings are trimmed and length-bounded', () => {
    expect(parseSetting('guide.hashtags', '  #one #two ')).toEqual({ ok: true, value: '#one #two' })
    expect(parseSetting('guide.hashtags', 'x'.repeat(201)).ok).toBe(false)
    expect(parseSetting('guide.hostDeadlines', 'x'.repeat(1000)).ok).toBe(true)
    expect(parseSetting('guide.hostDeadlines', 'x'.repeat(1001)).ok).toBe(false)
  })

  it('isSettingKey rejects unknown and prototype keys', () => {
    expect(isSettingKey('calls.transcriptMinLevel')).toBe(true)
    expect(isSettingKey('nope')).toBe(false)
    expect(isSettingKey('constructor')).toBe(false)
    expect(isSettingKey('__proto__')).toBe(false)
  })
})
