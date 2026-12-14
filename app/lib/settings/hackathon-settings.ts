/**
 * Hackathon tracker (plans/pepperoni-60431.md). Every switch is off by default, and every switch has an env
 * kill switch in toggles.ts. Sources only READ (and only ever create review candidates); nothing reaches
 * Discord until a member of the approver crew approves a hackathon AND hackathons.postEnabled is on.
 * Kept in its own file so the registry only carries a spread line. Imports only types from ./registry.
 */
import { z } from 'zod'
import type { SettingDef } from './registry'

const ENV_NOTE = 'The matching env var set to off always wins; on preview deploys only the env var counts.'
const SNOWFLAKE = z.string().regex(/^\d{15,25}$/, 'Not a Discord id')

const toggle = (key: string, label: string, help: string, confirmOn: string): SettingDef<boolean> => ({
  key,
  area: 'hackathons',
  label,
  help: `${help} ${ENV_NOTE}`,
  schema: z.boolean(),
  default: false,
  onReadFailure: { value: false },
  input: { type: 'bool' },
  confirm: (from, to) => (to && !from ? confirmOn : null),
})

const int = (key: string, label: string, help: string, min: number, max: number, def: number): SettingDef<number> => ({
  key,
  area: 'hackathons',
  label,
  help,
  schema: z.number().int().min(min).max(max),
  default: def,
  onReadFailure: { value: def },
  input: { type: 'int', min, max },
})

const channel: SettingDef<string> = {
  key: 'discord.hackathonsChannelId',
  area: 'discord',
  label: 'Hackathons channel',
  help: 'Where approved hackathons are posted. A forum channel gets one post per hackathon; a text channel gets one message. Empty: nothing is posted. Checked against the server when saved.',
  schema: z.union([z.string().regex(/^\d{5,25}$/, 'Not a Discord id'), z.literal('')]),
  default: '',
  onReadFailure: 'lastKnownGood',
  input: { type: 'channel', kind: 'forum' },
  confirm: (from, to) => (to && to !== from ? 'Approved hackathons will be posted in the new channel from now on.' : null),
}

const teamsChannel: SettingDef<string> = {
  key: 'discord.hackathonTeamsChannelId',
  area: 'discord',
  label: 'Hackathon teams channel',
  help: 'A text channel that holds one private thread per hackathon team (the bot needs Create Private Threads, Send Messages in Threads and Manage Threads there). Empty: no team threads are opened. Checked against the server when saved.',
  schema: z.union([z.string().regex(/^\d{5,25}$/, 'Not a Discord id'), z.literal('')]),
  default: '',
  onReadFailure: 'lastKnownGood',
  input: { type: 'channel', kind: 'text' },
  confirm: (from, to) => (to && to !== from ? 'New hackathon team threads will be opened in the new channel from now on.' : null),
}

const watchChannels: SettingDef<string[]> = {
  key: 'hackathons.watchChannelIds',
  area: 'hackathons',
  label: 'Discord channels to watch for hackathon links',
  help: 'Channel ids, one per line. Public channels only: the bot reads recent messages there, keeps only a short excerpt of the ones that mention a hackathon, and never posts. Empty: the Discord source reads nothing.',
  schema: z.array(SNOWFLAKE).max(20),
  default: [],
  onReadFailure: { value: [] },
  input: { type: 'stringList', maxItems: 20, maxLength: 25 },
}

const privateWatchChannels: SettingDef<string[]> = {
  key: 'hackathons.privateWatchChannelIds',
  area: 'hackathons',
  label: 'Private Discord channels the finder may read',
  help: 'Channel ids, one per line. Private channels the finder may read; only the hackathon link and title found there are kept, never the message text. Read on their own (they need not also be in the watch list). Only these ids are exempt: every other private channel is still refused. Empty: no private channel is read.',
  schema: z.array(SNOWFLAKE).max(20),
  default: [],
  onReadFailure: { value: [] },
  input: { type: 'stringList', maxItems: 20, maxLength: 25 },
}

const telegramChannels: SettingDef<string[]> = {
  key: 'hackathons.telegramChannels',
  area: 'hackathons',
  label: 'Public Telegram channels to read',
  help: 'Channel usernames, one per line (for example cryptograntwire). Read through the public web preview (t.me/s/<name>) only: no login, no bot, no personal account.',
  schema: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{4,31}$/, 'Not a Telegram channel name')).max(5),
  default: ['cryptograntwire'],
  onReadFailure: { value: [] },
  input: { type: 'stringList', maxItems: 5, maxLength: 32 },
}

const rssFeeds: SettingDef<string[]> = {
  key: 'hackathons.rssFeeds',
  area: 'hackathons',
  label: 'RSS fallback feeds',
  help: 'https feed addresses, one per line. Used only when a Telegram channel preview cannot be read. Default: the grants newsletter of the CryptoGrantWire operator.',
  schema: z.array(z.string().url().regex(/^https:\/\//, 'https only').max(300)).max(5),
  default: ['https://sovereignsignal.substack.com/feed'],
  onReadFailure: { value: [] },
  input: { type: 'stringList', maxItems: 5, maxLength: 300 },
}

const pingAllowlist: SettingDef<string[]> = {
  key: 'hackathons.pingRoleAllowlist',
  area: 'hackathons',
  label: 'Roles an approver may ping',
  help: 'Only these roles can be tagged on an approved hackathon post (never @everyone or @here). Empty: posts tag nobody. Checked against the server when saved.',
  schema: z.array(SNOWFLAKE).max(10),
  default: [],
  onReadFailure: { value: [] },
  input: { type: 'roleList' },
}

const approverCrew: SettingDef<string> = {
  key: 'hackathons.approverCrewId',
  area: 'hackathons',
  label: 'Crew that reviews hackathons',
  help: 'Members on this crew roster (and app admins) can open the review queue and approve, reject, merge and post hackathons. Crew id, for example biz_dev.',
  schema: z.string().trim().regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/, 'A crew id such as biz_dev').max(40),
  default: 'biz_dev',
  onReadFailure: { value: 'biz_dev' },
  input: { type: 'text', maxLength: 40, placeholder: 'biz_dev' },
}

const model: SettingDef<string> = {
  key: 'hackathons.model',
  area: 'hackathons',
  label: 'Hackathon extraction model',
  help: 'AI Gateway model id (provider/model) that reads a post and fills in the hackathon fields. Empty uses the call summary model.',
  schema: z.string().trim().max(120),
  default: '',
  onReadFailure: { value: '' },
  input: { type: 'text', maxLength: 120, placeholder: 'provider/model' },
}

export const HACKATHON_SETTINGS = {
  'hackathons.enabled': toggle(
    'hackathons.enabled',
    'Public hackathon pages',
    'Shows approved hackathons on /hackathons and /hackathons/<name>. Off, those pages and their API answer "not found". The review queue for the approver crew works either way.',
    'Approved hackathons will be visible to everyone on /hackathons.',
  ),
  'hackathons.postEnabled': toggle(
    'hackathons.postEnabled',
    'Post approved hackathons to Discord',
    'When an approver posts an approved hackathon, the bot posts it in the hackathons channel (and tags the chosen roles from the allowlist). Off, posting only records what it would have said (a dry run in the hackathon history). Only production posts.',
    'The bot will post approved hackathons to Discord and may tag roles.',
  ),
  'hackathons.teamsEnabled': toggle(
    'hackathons.teamsEnabled',
    'Hackathon teams',
    'Members can say "I\'m in" or "looking for a team", start a team, and join or leave one, on /hackathons/<name> and from the buttons on the Discord post. Needs the public hackathon pages on. Off, team forming answers "not open yet" everywhere.',
    'Members will be able to form hackathon teams on the site and from the Discord buttons.',
  ),
  'hackathons.teamThreadsEnabled': toggle(
    'hackathons.teamThreadsEnabled',
    'Private Discord thread per hackathon team',
    'When a team is formed, the bot opens a private thread in the hackathon teams channel, adds the team and keeps the thread in step with the roster (joins are added, leavers removed). Off, teams live on the site only. Only production posts.',
    'The bot will open a private Discord thread for every new hackathon team and add its members.',
  ),
  'hackathons.commandEnabled': toggle(
    'hackathons.commandEnabled',
    '/hackathon command',
    'Members can list upcoming hackathons, say they are in, and start, join or leave a team with /hackathon (private replies). The command must also be registered with Discord. Also needs Hackathon teams on.',
    'Members will be able to use /hackathon in Discord.',
  ),
  'hackathons.source.discordEnabled': toggle(
    'hackathons.source.discordEnabled',
    'Source: Discord messages',
    'Reads the watched public channels for hackathon links and queues them for review. Reads only; never posts.',
    'The bot will start reading the watched channels for hackathon mentions.',
  ),
  'hackathons.source.callsEnabled': toggle(
    'hackathons.source.callsEnabled',
    'Source: recorded calls',
    'Looks through the summaries and action items of recent calls for hackathons and queues them for review. Reads only.',
    'Recent call summaries will be scanned for hackathon mentions.',
  ),
  'hackathons.source.telegramEnabled': toggle(
    'hackathons.source.telegramEnabled',
    'Source: public Telegram channels (CryptoGrantWire)',
    'Reads the public web preview of the channels below (and the RSS fallback if the preview breaks) and queues hackathons, grants and bounties for review. No login.',
    'The site will start reading public Telegram channel previews.',
  ),
  'hackathons.source.ethglobalEnabled': toggle(
    'hackathons.source.ethglobalEnabled',
    'Source: ETHGlobal listings',
    'Reads the public ETHGlobal events page, honouring its robots.txt. It stops quietly if the site shows a bot check. Queues for review only.',
    'The site will start reading the public ETHGlobal events page.',
  ),
  'hackathons.source.devfolioEnabled': toggle(
    'hackathons.source.devfolioEnabled',
    'Source: Devfolio listings',
    'Reads the open hackathons Devfolio lists publicly, honouring its robots.txt. Queues for review only.',
    'The site will start reading Devfolio\'s public hackathon list.',
  ),
  'hackathons.source.devpostEnabled': toggle(
    'hackathons.source.devpostEnabled',
    'Source: Devpost listings',
    'Reads the open and upcoming blockchain / web3 hackathons Devpost lists publicly, honouring its robots.txt. Queues for review only.',
    'The site will start reading Devpost\'s public hackathon list.',
  ),
  'hackathons.watchChannelIds': watchChannels,
  'hackathons.privateWatchChannelIds': privateWatchChannels,
  'hackathons.telegramChannels': telegramChannels,
  'hackathons.rssFeeds': rssFeeds,
  'hackathons.pingRoleAllowlist': pingAllowlist,
  'hackathons.approverCrewId': approverCrew,
  'hackathons.model': model,
  'discord.hackathonsChannelId': channel,
  'discord.hackathonTeamsChannelId': teamsChannel,
  'hackathons.maxTeamSize': int(
    'hackathons.maxTeamSize',
    'Largest hackathon team',
    'The most members (captain included) a team may have, unless the hackathon sets its own cap.',
    2,
    20,
    6,
  ),
  'hackathons.maxRolePingsPerWeek': int(
    'hackathons.maxRolePingsPerWeek',
    'Most hackathon posts that may tag roles per week',
    'Safety brake: past this many role-tagging posts in 7 days, further posts go out without tagging anyone.',
    0,
    20,
    3,
  ),
  'hackathons.maxNewCandidatesPerRun': int(
    'hackathons.maxNewCandidatesPerRun',
    'Most new candidates one source run may queue',
    'Keeps a noisy source from flooding the review queue (and caps the AI calls of a run).',
    1,
    100,
    15,
  ),
} as const
