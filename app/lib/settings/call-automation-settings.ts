/**
 * Community Call host-checklist automation (plans/sausage-31207.md): the "Post on X" intent buttons, the
 * kitchen link button, the hosts-chat reminder that waits for the call tweet, and the city Telegram
 * pings in time zones where it is daytime. Everything is off or empty by default and each switch has an
 * env kill switch in toggles.ts. Imports only types from ./registry (no cycle).
 */
import { z } from 'zod'
import type { SettingDef } from './registry'

function bool(o: { key: string; label: string; help: string; confirmOn?: string; default?: boolean }): SettingDef<boolean> {
  const dflt = o.default ?? false
  return {
    key: o.key,
    area: 'calls',
    label: o.label,
    help: o.help,
    schema: z.boolean(),
    default: dflt,
    onReadFailure: { value: dflt },
    input: { type: 'bool' },
    confirm: o.confirmOn ? (from, to) => (to && !from ? o.confirmOn! : null) : undefined,
  }
}

function int(o: { key: string; label: string; help: string; min: number; max: number; default: number; unit?: string }): SettingDef<number> {
  return {
    key: o.key,
    area: 'calls',
    label: o.label,
    help: o.help,
    schema: z.number().int().min(o.min).max(o.max),
    default: o.default,
    onReadFailure: 'lastKnownGood',
    input: { type: 'int', min: o.min, max: o.max, ...(o.unit ? { unit: o.unit } : {}) },
  }
}

function text(o: { key: string; label: string; help: string; maxLength: number; default: string; multiline?: boolean; check?: (v: string) => boolean; checkMessage?: string }): SettingDef<string> {
  const base = z.string().trim().max(o.maxLength)
  return {
    key: o.key,
    area: 'calls',
    label: o.label,
    help: o.help,
    schema: o.check ? base.refine(o.check, o.checkMessage ?? 'Invalid value') : base,
    default: o.default,
    onReadFailure: { value: o.default },
    input: { type: 'text', maxLength: o.maxLength, ...(o.multiline ? { multiline: true } : {}) },
  }
}

export const KITCHEN_POST_DEFAULT = '🔥 New missions and work are in the kitchen: {kitchen}[[ Check yours at {missions}]]'
export const HOSTS_CHAT_TEMPLATE_DEFAULT = "🍕🤙 We're live! Our community call is starting now.[[ Join: {eventLink}]][[ Watch and repost on X: {tweetLink}]]"

/** True when `tz` is an IANA time zone the runtime knows (same rule as city-timezone.ts, without its database import). */
export function isValidTimezoneId(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(tz)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** `city key = Area/City` per line. Pure; shared by the setting's check and the picker. */
export function parseCityTimezones(raw: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of raw.split('\n')) {
    const i = line.indexOf('=')
    if (i < 0) continue
    const key = line.slice(0, i).trim().toLowerCase()
    const tz = line.slice(i + 1).trim()
    if (key && isValidTimezoneId(tz)) out.set(key, tz)
  }
  return out
}

const cityTimezonesValid = (v: string) =>
  v
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .every((l) => {
      const i = l.indexOf('=')
      return i > 0 && l.slice(0, i).trim().length > 0 && isValidTimezoneId(l.slice(i + 1).trim())
    })

const cityKey = z.string().trim().toLowerCase().regex(/^[a-z0-9 .'-]{0,80}$/, 'Not a valid city key')

export const CALL_AUTOMATION_SETTINGS = {
  'calls.xIntentButtonsEnabled': bool({
    key: 'calls.xIntentButtonsEnabled',
    label: 'Host checklist: "Post on X" buttons',
    help: 'Shows "Post on X" (and "Repost", for a stream tweet) buttons on the host checklist step about X, once the stream link is set. They open X\'s own composer with the text filled in; the host presses Post. Nothing is posted by the site and no X API is used. The CALL_X_INTENT_BUTTONS_ENABLED env var set to off always wins; on preview deploys only the env var counts.',
    confirmOn: 'Hosts will see "Post on X" buttons on the checklist.',
  }),
  'calls.kitchenButtonEnabled': bool({
    key: 'calls.kitchenButtonEnabled',
    label: 'Host checklist: kitchen link button',
    help: 'Shows a button on the host checklist step about missions. It has Metalhead post the kitchen channel link (and the missions link) in the call chat. Needs the kitchen channel below. The CALL_KITCHEN_BUTTON_ENABLED env var set to off always wins; on preview deploys only the env var counts, and previews never post.',
    confirmOn: 'Hosts will be able to have Metalhead post the kitchen link in the call chat.',
  }),
  'calls.kitchenChannelId': {
    key: 'calls.kitchenChannelId',
    area: 'discord',
    label: 'Kitchen channel',
    help: 'The channel the kitchen button links to (as a #channel mention). Empty: the button is hidden. Checked against the server when saved.',
    schema: z.union([z.string().regex(/^\d{15,25}$/, 'Not a Discord id'), z.literal('')]),
    default: '',
    onReadFailure: 'lastKnownGood',
    input: { type: 'channel', kind: 'text' },
  } as SettingDef<string>,
  'calls.gppTimelineSheetId': text({
    key: 'calls.gppTimelineSheetId',
    label: 'Host checklist: Global Pizza Party timeline sheet',
    help: 'Google Sheet id (public) of the Global Pizza Party timeline (columns Date, Item, Crew, Status). On the host checklist step about the pizza party / timeline, hosts see days left (from the Global Pizza Party date in the Handbook settings) and the stage the timeline says we should be at. Empty: no stage info.',
    maxLength: 100,
    default: '1MVz5Lrfh6X7m1vTQT7JuMScNeiQYuAoWGpwUPf5jgfA',
    check: (v) => v === '' || /^[A-Za-z0-9_-]+$/.test(v),
    checkMessage: 'Not a sheet id',
  }),
  'calls.gppTimelineTab': text({
    key: 'calls.gppTimelineTab',
    label: 'Host checklist: Global Pizza Party timeline tab',
    help: 'Tab name in the timeline sheet.',
    maxLength: 100,
    default: '2027 GPP Timeline',
  }),
  'calls.kitchenPostTemplate': text({
    key: 'calls.kitchenPostTemplate',
    label: 'Kitchen button: message',
    help: 'What the kitchen button posts. Placeholders: {kitchen} (the channel link) and {missions} (pizzadao.org/missions). [[optional parts]] are dropped when a placeholder inside is empty. Nobody is pinged.',
    maxLength: 500,
    multiline: true,
    default: KITCHEN_POST_DEFAULT,
  }),
  'calls.liveHostsChatWaitEnabled': bool({
    key: 'calls.liveHostsChatWaitEnabled',
    label: 'Hosts chat: wait for the call tweet',
    help: 'The pizza.party hosts chat no longer gets the "we\'re live" post right away. Instead it gets one reminder with the call tweet link as soon as a stream tweet link is set (or after the wait below). Needs "Hosts chat city". The CALL_LIVE_HOSTS_CHAT_WAIT_ENABLED env var set to off always wins; on preview deploys only the env var counts, and previews never post.',
    confirmOn: 'The hosts chat will get its reminder with the tweet link instead of the immediate live post.',
  }),
  'calls.liveHostsChatCity': {
    key: 'calls.liveHostsChatCity',
    area: 'calls',
    label: 'Hosts chat city',
    help: 'The city key (as in the city directory) of the pizza.party hosts chat. Empty: the wait is off.',
    schema: cityKey,
    default: '',
    onReadFailure: { value: '' },
    input: { type: 'text', maxLength: 80 },
  } as SettingDef<string>,
  'calls.liveHostsChatTemplate': text({
    key: 'calls.liveHostsChatTemplate',
    label: 'Hosts chat: reminder message',
    help: 'Placeholders: {tweetLink} (the stream tweet), {eventLink}, {streamLink}, {date}. [[optional parts]] are dropped when a placeholder inside is empty.',
    maxLength: 500,
    multiline: true,
    default: HOSTS_CHAT_TEMPLATE_DEFAULT,
  }),
  'calls.liveHostsChatWaitMinutes': int({
    key: 'calls.liveHostsChatWaitMinutes',
    label: 'Hosts chat: longest wait',
    help: 'How long after the call starts the hosts chat waits for a tweet link.',
    min: 1,
    max: 60,
    default: 15,
    unit: 'minutes',
  }),
  'calls.liveHostsChatWithoutTweet': bool({
    key: 'calls.liveHostsChatWithoutTweet',
    label: 'Hosts chat: post without a link after the wait',
    help: 'On: after the longest wait the reminder goes out without the tweet link (the template\'s optional parts handle a missing link). Off: the hosts chat gets nothing if no tweet link arrives.',
    default: true,
  }),
  'calls.liveAwakeCitiesEnabled': bool({
    key: 'calls.liveAwakeCitiesEnabled',
    label: 'Live announcement: city chats where it is daytime',
    help: 'Replaces the one random city with up to N cities from the random pool whose local time is inside the daytime window below. Cities with an unknown time zone are skipped (nobody is pinged at night). Previews never post. The CALL_LIVE_AWAKE_CITIES_ENABLED env var set to off always wins; on preview deploys only the env var counts.',
    confirmOn: 'The "we\'re live" post will go to city chats where it is daytime instead of one random city.',
  }),
  'calls.liveAwakeFromHour': int({
    key: 'calls.liveAwakeFromHour',
    label: 'Daytime window: from hour',
    help: 'First local hour (0 to 23) at which a city chat may get the live post.',
    min: 0,
    max: 23,
    default: 9,
  }),
  'calls.liveAwakeToHour': int({
    key: 'calls.liveAwakeToHour',
    label: 'Daytime window: until hour',
    help: 'Local hour (1 to 24) at which the window ends (the post goes out before this hour).',
    min: 1,
    max: 24,
    default: 22,
  }),
  'calls.liveAwakeCityCount': int({
    key: 'calls.liveAwakeCityCount',
    label: 'Daytime cities per call',
    help: 'How many daytime city chats get the live post each call.',
    min: 1,
    max: 10,
    default: 3,
  }),
  'calls.liveAwakeUseDirectory': bool({
    key: 'calls.liveAwakeUseDirectory',
    label: 'Daytime cities: use every city with a chat',
    help: 'On: when the random city pool is empty, any city in the directory with a Telegram chat can be picked.',
  }),
  'calls.liveCityTimezones': text({
    key: 'calls.liveCityTimezones',
    label: 'Daytime cities: time zone overrides',
    help: 'One per line: city key = IANA time zone (for example: lisbon = Europe/Lisbon). Overrides the time zone found from the Global Pizza Party event list. A bad line is rejected.',
    maxLength: 4000,
    multiline: true,
    default: '',
    check: cityTimezonesValid,
    checkMessage: 'Each line must be: city key = Area/City (a valid IANA time zone)',
  }),
} as const
