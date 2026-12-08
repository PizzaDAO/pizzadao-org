/**
 * The spoken call-updates script (plans/metalhead-reads-updates.md, section 1): a deterministic,
 * template-built text, no AI rewrite. Sections, in the order the admin setting gives:
 *
 *   intro (always) / last-call / task-changes / priorities / events / announcements / outro (always)
 *
 * Privacy parity with the pre-call agenda and /progress: an excluded crew gets nothing, blocked terms
 * drop items, a filter that cannot be read means no script, an action-item owner whose speaker was
 * redacted is not named, and a last call with redactions newer than its summary is skipped entirely.
 * The script text itself is never logged (only its hash and section counts).
 *
 * Everything external is injected (UpdatesDeps), so the builder is testable without Discord or a DB.
 */
import { createHash } from 'node:crypto'
import { crewCallLines, parseCrewList, pendingLine, type WeekCall } from './crew-calls'
import { dayDiff, sheetDayLabel, todayDay, type SheetEvent } from './events-sheet'
import { scheduleEntries, scheduleSpoken, type ScheduledCrewCall } from './schedule'
import type { CrewOption, CrewTaskDetail } from '@/app/lib/crew-mappings'
import { normalizeCrewId } from '@/app/lib/crew-id'
import { isCrewExcluded, mentionsBlockedTerm, type PostFilter } from '@/app/lib/calls/post-filters'
import { buildAgendaBullets, type ActionItem } from '@/app/lib/call-agenda/rank'
import type { Settings } from '@/app/lib/settings'
import { resolveToggle } from '@/app/lib/settings/toggles'
import {
  COMMAND_PHRASE,
  LEAD_IN_MAX_CHARS,
  LEAD_IN_MAX_LINES,
  UPDATES_INTRO_DEFAULT,
  UPDATES_OUTRO_DEFAULT,
  UPDATE_SECTION_KEYS,
  type UpdateSectionKey,
} from '@/app/lib/settings/call-updates-settings'

export const WORDS_PER_MINUTE = 150
export const MAX_LAST_CALL_ITEMS = 3
export const MAX_TASK_NAMES = 2
export const MAX_PRIORITIES = 2
export const MAX_EVENTS = 3
/** At most this many of the events are "Recently" ones (past week); upcoming events take the rest. */
export const MAX_RECENT_EVENTS = 1
const EVENT_HORIZON_DAYS = 7
export const MAX_ANNOUNCEMENTS = 3

/** Sections are dropped in this order (lowest ranked first) until the script fits the time budget. */
export const DROP_ORDER: readonly UpdateSectionKey[] = ['announcements', 'events', 'schedule', 'priorities', 'task-changes', 'crew-calls', 'last-call']
/** The weekly crew-calls section is trimmed to the header and this many crew lines before any section is dropped. */
export const CREW_CALLS_TRIM_TO = 2
/** A last call older than this is not a "since the last call" window: the task changes look back at most this far. */
export const TASK_WINDOW_MAX_MS = 14 * 24 * 3_600_000

export interface UpdatesSettings {
  maxSeconds: number
  sections: UpdateSectionKey[]
  intro: string
  outro: string
  announcements: string
  /** Characters per spoken item (the agenda's item length). */
  itemChars: number
  /** Surfer-style phrases sometimes spoken before a section (not the first). Empty or absent: none. */
  leadIns?: string[]
  /** Percent chance (0-100) per section after the first. */
  leadInChance?: number
  /** Skip the last-call section when the crew's newest published call is older than this many days. Absent: no cap. */
  lastCallMaxAgeDays?: number
  /** Crew ids that get the weekly crew-calls and schedule sections. Absent or empty: no crew does. */
  weeklyCrews?: string[]
  /** Crew-calls: add action item counts to each crew's line. */
  crewCallsCounts?: boolean
  /** Crew-calls: add a count-only line for calls still in review. */
  crewCallsPending?: boolean
  /** The events sheet (Google Sheet id and tab). Empty id: no sheet events. */
  eventsSheetId?: string
  eventsSheetTab?: string
}

/** The crew's newest recording that is not rejected (a timestamp and a status, never any text). */
export interface NewestCall {
  startedAt: Date
  status: string
}

export interface LastCallData {
  items: ActionItem[]
  startedAt: Date
  /** Redactions are newer than the summary: the action items may still hold hidden content. */
  redactionsStale: boolean
  /** Display names of redacted speakers (their action items are read without an owner). */
  redactedNames: string[]
}

export interface UpdatesDeps {
  loadFilter: () => Promise<PostFilter>
  crews: () => Promise<CrewOption[]>
  lastCall: (crewId: string) => Promise<LastCallData | null>
  /** Task labels done / created since `since`. */
  taskChanges: (crewId: string, since: Date) => Promise<{ done: string[]; created: string[] }>
  openTasks: (crew: CrewOption) => Promise<{ tasks: CrewTaskDetail[]; error: boolean }>
  /** Upcoming scheduled events in the next days, soonest first (the current call is excluded by the caller). */
  upcomingEvents: (now: Date) => Promise<Array<{ name: string; startsAt: Date }>>
  /** Events from the events sheet (dated, not skipped); null when off or unreadable. */
  sheetEvents?: (now: Date, sheet: { sheetId: string; tab: string }) => Promise<SheetEvent[] | null>
  now: () => Date
  /** The crew's newest non-rejected call. Absent: the last published call is taken as the newest. */
  newestCall?: (crewId: string) => Promise<NewestCall | null>
  /** Published calls of the past 7 days from every crew (selection and privacy rules are applied by the builder). */
  weekCrewCalls?: (now: Date) => Promise<{ rows: WeekCall[]; importedOk: boolean }>
  /** How many non-rejected, unpublished calls of the past 7 days a crew may have (labels only, no text). */
  weekPendingCalls?: (now: Date, filter: PostFilter, ownCrewId?: string) => Promise<number>
  /** Crew calls scheduled in the next 7 days. */
  weekSchedule?: (now: Date) => Promise<ScheduledCrewCall[]>
  /** Uniform [0, 1) randomness for lead-ins; injectable (seeded) for tests. Defaults to Math.random. */
  random?: () => number
  /** The weekday label for an event ("Thursday", "today"); injectable for tests. */
  dayLabel?: (startsAt: Date, now: Date) => string
}

export interface ScriptSection {
  key: UpdateSectionKey | 'intro' | 'outro'
  lines: string[]
  /** Announcements only: chat messages (text + link) to post in the call's chat, once, when the section plays. */
  chatPosts?: string[]
}

/** Hosts an announcement's chat link may point to: our own domains (and their subdomains). */
export const CHAT_LINK_HOSTS = ['pizzadao.org', 'rsv.pizza'] as const
export const CHAT_POST_MAX_CHARS = 400
/** Announcements are written by admins to be read as they are; the script's time budget still applies. */
export const ANNOUNCEMENT_MAX_CHARS = 300

/** Any link-like token (same shape speakable strips): the whole run of non-space characters. */
const LINK_TOKEN_RE = /(?:https?:\/\/|www\.)\S+/gi

export function isAllowedChatHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '')
  return CHAT_LINK_HOSTS.some((d) => h === d || h.endsWith(`.${d}`))
}

/**
 * The chat post for an announcement line that carries exactly one https link (anywhere in the line, or
 * after " | "): "👉 <cleaned text without the link> <link>". Null when there is no link, it is not on an
 * allowed host, or the line holds any other link (plain, www. or a masked "[x](...)" one): then the line
 * is only spoken. The text goes through the same cleaning as the spoken text and then loses the
 * characters that could ping or format.
 */
export function chatPostFor(line: string): string | null {
  if (line.includes('](')) return null
  const tokens = line.match(LINK_TOKEN_RE) ?? []
  if (tokens.length !== 1) return null
  const raw = tokens[0].replace(/[.,;:!?)\]>|<]+$/, '')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || !isAllowedChatHost(url.hostname)) return null
  const href = url.href
  const room = CHAT_POST_MAX_CHARS - href.length - 4
  const text = speakable(line.replace(LINK_TOKEN_RE, ' '), Math.max(0, room))
    .replace(/[@<>*_~`|\\]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*[([{]$/, '') // the opening bracket of a "(link)"
    .trim()
  return `👉 ${text ? `${text} ` : ''}${href}`
}

export type ScriptResult =
  | {
      kind: 'script'
      crewId: string
      crewLabel: string
      sections: ScriptSection[]
      /** The spoken text, one section per paragraph. */
      text: string
      estSeconds: number
      hash: string
      /** Sections cut by the time budget (in the order they were dropped). */
      dropped: UpdateSectionKey[]
    }
  | { kind: 'none'; reason: 'crew-unknown' | 'excluded' | 'filter-unreadable' | 'empty' | 'error' }

/** A small seeded PRNG (mulberry32) so the same call always gets the same lead-ins. */
export function seededRandom(seed: string): () => number {
  let a = createHash('sha256').update(seed).digest().readUInt32LE(0)
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function parseSections(raw: string): UpdateSectionKey[] {
  const out: UpdateSectionKey[] = []
  for (const l of raw.split('\n')) {
    const k = l.trim() as UpdateSectionKey
    if ((UPDATE_SECTION_KEYS as readonly string[]).includes(k) && !out.includes(k)) out.push(k)
  }
  return out
}

/** Text safe to hand to the voice: no markdown, URLs, mentions, emoji or Discord markup. */
export function speakable(input: string | null | undefined, max = 160): string {
  let s = String(input ?? '')
  // Undo the markdown escaping the agenda ranking adds.
  s = s.replace(/\\([\\*_~`|>[\]<])/g, '$1')
  s = s.replace(/<a?:\w+:\d+>/g, ' ') // custom emoji
  s = s.replace(/<(?:@[!&]?|#)\d+>/g, ' ') // user / role / channel mentions
  s = s.replace(/<t:\d+(?::[a-zA-Z])?>/g, ' ') // timestamps
  s = s.replace(/@(?:everyone|here)\b/gi, ' ')
  s = s.replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ')
  s = s.replace(/\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u200d\ufe0f\u20e3]/gu, ' ')
  s = s.replace(/[*_~`|>#[\]<]/g, ' ')
  s = s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  return s.length > max ? clipSpoken(s, max) : s
}

/**
 * Cuts over-long spoken text where a listener would hear a natural end: the last full sentence, else the
 * last clause break (comma, colon, semicolon, dash or an opening bracket), else the last whole word. Never
 * mid-word and no "…", which the voice would read out as a cut.
 */
function clipSpoken(s: string, max: number): string {
  const head = s.slice(0, max + 1)
  const lastAt = (re: RegExp) => {
    let at = -1
    for (const m of head.matchAll(re)) if (m.index! + m[0].length <= max + 1) at = m.index!
    return at
  }
  const sentence = lastAt(/[.!?](?=\s)/g)
  if (sentence >= max * 0.4) return head.slice(0, sentence + 1)
  const clause = lastAt(/\s*(?:[,;:]\s|\s[-–—]\s|\s[([])/g)
  if (clause >= max * 0.5) return head.slice(0, clause).trimEnd()
  const word = head.lastIndexOf(' ')
  return trimTrailing(word > 0 ? head.slice(0, word) : s.slice(0, max))
}

/** Drops trailing punctuation so a line can add its own ending (", with Enzo." rather than "start., with"). */
export const trimTrailing = (s: string) => s.replace(/[\s.!?…,;:([{–—-]+$/, '')

/** One phrase per line; over-long, command-like or empty lines are dropped; capped at the line limit. */
export function parseLeadIns(raw: string): string[] {
  const out: string[] = []
  for (const l of raw.split('\n').slice(0, LEAD_IN_MAX_LINES)) {
    const t = l.trim()
    if (!t || t.length > LEAD_IN_MAX_CHARS || COMMAND_PHRASE.test(t)) continue
    const s = speakable(t, LEAD_IN_MAX_CHARS)
    if (s && !out.includes(s)) out.push(s)
  }
  return out
}

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length
export const estimateSeconds = (text: string) => Math.ceil((wordCount(text) / WORDS_PER_MINUTE) * 60)

const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** "Crew label: text" lines are read only on that crew's call; any other line is read everywhere. */
export function announcementLines(raw: string, crew: { id: string; label: string }, knownCrews: readonly { id: string; label: string }[]): string[] {
  const out: string[] = []
  for (const line of raw.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const m = /^([^:]{1,60}):\s*(.+)$/.exec(line)
    const prefix = m ? norm(m[1]) : ''
    const owner = prefix ? knownCrews.find((c) => norm(c.label) === prefix || normalizeCrewId(c.id) === normalizeCrewId(m![1])) : undefined
    if (m && owner) {
      if (owner.id === crew.id) out.push(m[2])
      continue
    }
    out.push(line)
  }
  return out
}

const defaultDayLabel = (startsAt: Date, now: Date): string => {
  const days = Math.floor((startsAt.getTime() - now.getTime()) / 86_400_000)
  if (days <= 0) return 'today'
  if (days === 1) return 'tomorrow'
  return `on ${new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'America/New_York' }).format(startsAt)}`
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const andJoin = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

/** Build the script for one crew. Never throws: a failure becomes { kind: 'none' }. */
export async function buildUpdatesScript(crewId: string, settings: UpdatesSettings, deps: UpdatesDeps, opts: { seed?: string } = {}): Promise<ScriptResult> {
  try {
    // Fail closed: an unreadable filter means no script, like the agenda and recap posts.
    let filter: PostFilter
    try {
      filter = await deps.loadFilter()
    } catch {
      return { kind: 'none', reason: 'filter-unreadable' }
    }
    const crews = await deps.crews()
    const want = normalizeCrewId(crewId)
    const crew = crews.find((c) => c.id === want)
    if (!crew) return { kind: 'none', reason: 'crew-unknown' }
    if (isCrewExcluded(crew, filter)) return { kind: 'none', reason: 'excluded' }

    const now = deps.now()
    const chars = settings.itemChars
    const say = (s: string | null | undefined) => speakable(s, chars)
    const blocked = (s: string | null | undefined) => mentionsBlockedTerm(s ?? '', filter)
    const wants = (k: UpdateSectionKey) => settings.sections.includes(k)

    // Start every independent fetch now so they overlap; each is awaited below in the original order, so
    // the section order, text and the per-source fallbacks are unchanged.
    const start = <T,>(f: () => Promise<T> | T, fallback: T): Promise<T> => Promise.resolve().then(f).catch(() => fallback)
    const needLast = wants('last-call') || wants('task-changes')
    const lastP = needLast ? start(() => deps.lastCall(crew.id), null as LastCallData | null) : Promise.resolve(null)
    const newestP = needLast && deps.newestCall ? start(() => deps.newestCall!(crew.id), null as NewestCall | null) : Promise.resolve(null)
    const taskChangesP = wants('task-changes')
      ? Promise.all([lastP, newestP]).then(([l, n]) => {
          const base = n?.startedAt ?? l?.startedAt
          if (!base) return null
          const since = new Date(Math.max(base.getTime(), now.getTime() - TASK_WINDOW_MAX_MS))
          return start(() => deps.taskChanges(crew.id, since), null)
        })
      : Promise.resolve(null)
    const openTasksP = wants('priorities') ? start(() => deps.openTasks(crew), { tasks: [] as CrewTaskDetail[], error: true }) : null
    const eventsP = wants('events') ? start(() => deps.upcomingEvents(now), [] as Array<{ name: string; startsAt: Date }>) : null
    const sheetId = (settings.eventsSheetId ?? '').trim()
    const sheetEventsP = wants('events') && sheetId && deps.sheetEvents ? start(() => deps.sheetEvents!(now, { sheetId, tab: settings.eventsSheetTab ?? '' }), null as SheetEvent[] | null) : null
    const weeklyCrew = (settings.weeklyCrews ?? []).map(normalizeCrewId).includes(crew.id)
    const weekCallsP = wants('crew-calls') && weeklyCrew && deps.weekCrewCalls ? start(() => deps.weekCrewCalls!(now), null) : null
    const pendingP = wants('crew-calls') && weeklyCrew && settings.crewCallsPending && deps.weekPendingCalls ? start(() => deps.weekPendingCalls!(now, filter, crew.id), 0) : null
    const scheduleP = wants('schedule') && weeklyCrew && deps.weekSchedule ? start(() => deps.weekSchedule!(now), null) : null
    const last = await lastP
    const newest = await newestP
    // A newer call that is not published yet (in review, or held) means the published one is NOT the last
    // call: say nothing about last call rather than read an older one as if it were new.
    const reviewPending = !!newest && newest.status !== 'PUBLISHED' && (!last || newest.startedAt.getTime() > last.startedAt.getTime())
    const lastTooOld = !!last && !!settings.lastCallMaxAgeDays && now.getTime() - last.startedAt.getTime() > settings.lastCallMaxAgeDays * 86_400_000
    const sections = new Map<UpdateSectionKey, string[]>()
    const chatPosts = new Map<UpdateSectionKey, string[]>()

    // 1. From last call. Skipped when redactions are newer than the summary.
    if (wants('last-call') && last && !last.redactionsStale && !reviewPending && !lastTooOld) {
      const redacted = new Set(last.redactedNames.map(norm).filter(Boolean))
      const kept = last.items.filter((a) => !blocked(a.text) && !blocked(a.owner))
      const done = kept.filter((a) => a.done === true).length
      const open = kept.filter((a) => a.done !== true)
      const lines: string[] = []
      if (kept.length) {
        lines.push(
          done > 0
            ? `From last call, ${done} of ${plural(kept.length, 'action item', 'action items')} ${done === 1 ? 'is' : 'are'} done.`
            : `From last call, ${plural(open.length, 'action item is', 'action items are')} still open.`,
        )
        for (const a of open.slice(0, MAX_LAST_CALL_ITEMS)) {
          const text = trimTrailing(say(a.text))
          if (!text) continue
          const owner = a.owner && !redacted.has(norm(a.owner)) ? say(a.owner) : ''
          lines.push(`Still open: ${text}${owner ? `, with ${owner}` : ''}.`)
        }
      }
      if (lines.length) sections.set('last-call', lines)
    }

    // 2. Task changes since the last call.
    // The window runs from the newest call that happened (a timestamp only, so an unreviewed call leaks
    // nothing), at most 14 days back.
    const sinceBase = newest?.startedAt ?? last?.startedAt
    if (wants('task-changes') && sinceBase) {
      const ch = await taskChangesP
      if (ch) {
        const done = ch.done.filter((l) => !blocked(l))
        const created = ch.created.filter((l) => !blocked(l))
        const parts: string[] = []
        if (done.length) parts.push(`${plural(done.length, 'task was', 'tasks were')} completed`)
        if (created.length) parts.push(`${plural(created.length, 'new task was', 'new tasks were')} added`)
        if (parts.length) {
          const lines = [`Since the last call, ${parts.join(' and ')}.`]
          const names = done.slice(0, MAX_TASK_NAMES).map((l) => trimTrailing(say(l))).filter(Boolean)
          if (names.length) lines.push(`Completed: ${andJoin(names)}.`)
          sections.set('task-changes', lines)
        }
      }
    }

    // 3. Top priorities and overdue tasks (the agenda ranking, urgent kinds only).
    if (wants('priorities')) {
      const sheet = await openTasksP!
      const tasks = sheet.tasks.filter((t) => !blocked(t.label))
      const bullets = buildAgendaBullets({ tasks, actionItems: [], now, limits: { bullets: MAX_PRIORITIES, tasks: MAX_PRIORITIES, followups: 0, chars } })
        .filter((b) => b.kind === 'overdue' || b.kind === 'priority')
        .slice(0, MAX_PRIORITIES)
      const lines = bullets.map((b) => say(b.text.replace(/^Overdue (\d+)d:/, 'Overdue $1 days:'))).filter(Boolean)
      if (lines.length) sections.set('priorities', lines.map((l) => `${l}.`.replace(/\.\.$/, '.')))
    }

    // 4. Events: Discord scheduled events and the events sheet. Upcoming ones first (soonest first), then at
    // most MAX_RECENT_EVENTS from the past week. A name already taken (Discord wins) is not read twice.
    if (wants('events')) {
      const events = await eventsP!
      const sheet = (await sheetEventsP) ?? []
      const seen = new Set<string>()
      const dayLabel = deps.dayLabel ?? defaultDayLabel
      const today = todayDay(now)
      type Cand = { text: string; sort: number }
      const upcoming: Cand[] = []
      const recent: Cand[] = []
      const take = (rawName: string, city: string | undefined, when: string, sort: number, isRecent: boolean) => {
        const name = trimTrailing(say(rawName))
        if (!name || blocked(rawName) || seen.has(norm(name))) return
        const cityOk = city && !blocked(city) ? trimTrailing(say(city)) : ''
        seen.add(norm(name))
        const inCity = cityOk && !norm(name).includes(norm(cityOk)) ? ` in ${cityOk}` : ''
        ;(isRecent ? recent : upcoming).push({ text: `${isRecent ? 'Recently' : 'Coming up'}: ${name}${inCity}, ${when}.`, sort })
      }
      for (const e of events) take(e.name, undefined, dayLabel(e.startsAt, now), e.startsAt.getTime(), false)
      for (const e of sheet) {
        const diff = dayDiff(today, e.day)
        const t = Date.parse(`${e.day}T12:00:00Z`)
        if (diff >= 0 && diff <= EVENT_HORIZON_DAYS) take(e.name, e.city, sheetDayLabel(e.day, diff), t, false)
        else if (diff < 0 && diff >= -EVENT_HORIZON_DAYS) take(e.name, e.city, sheetDayLabel(e.day, diff), -t, true)
      }
      upcoming.sort((a, b) => a.sort - b.sort)
      recent.sort((a, b) => a.sort - b.sort)
      const recentKept = recent.slice(0, MAX_RECENT_EVENTS)
      const lines = [...upcoming.slice(0, MAX_EVENTS - recentKept.length), ...recentKept].map((c) => c.text)
      if (lines.length) sections.set('events', lines)
    }

    // 5. Admin announcements. annPosts keeps one entry per spoken line, so a line shed for time takes its post along.
    let annPosts: (string | null)[] = []
    if (wants('announcements') && settings.announcements.trim()) {
      const items = announcementLines(settings.announcements, crew, crews)
        .filter((l) => !blocked(l))
        .map((l) => ({ spoken: speakable(l, ANNOUNCEMENT_MAX_CHARS), chat: chatPostFor(l) }))
        .filter((i) => i.spoken)
        .slice(0, MAX_ANNOUNCEMENTS)
      const lines = items.map((i) => (/[.!?]$/.test(i.spoken) ? i.spoken : `${trimTrailing(i.spoken)}.`))
      if (lines.length) sections.set('announcements', lines)
      annPosts = items.map((i) => i.chat)
      const posts = annPosts.filter((c): c is string => !!c)
      if (posts.length) chatPosts.set('announcements', posts)
    }

    // 6. What the crews did in the past 7 days, and 7. this week's schedule: only on the listed crews' calls.
    const weekly = weeklyCrew
    if (wants('crew-calls') && weekly && deps.weekCrewCalls) {
      const wk = await weekCallsP
      if (wk) {
        const lines = crewCallLines(wk.rows, { filter, importedOk: wk.importedOk, ownCrewId: crew.id, now, counts: settings.crewCallsCounts === true, say })
        if (lines.length) {
          const pendingN = pendingP ? await pendingP : 0
          const pending = pendingLine(pendingN)
          sections.set('crew-calls', ["Here's what the crews did this week.", ...lines, ...(pending ? [pending] : [])])
        }
      }
    }
    if (wants('schedule') && weekly && deps.weekSchedule) {
      const events = await scheduleP
      if (events) {
        const lines = scheduleSpoken(scheduleEntries(events, { filter, now, ownCrewId: crew.id }), { now, say, dayLabel: deps.dayLabel ?? defaultDayLabel })
        if (lines.length) sections.set('schedule', lines)
      }
    }

    // Intro and outro: a command phrase would let an echo trigger the voice commands, so fall back to the defaults.
    const safe = (t: string, fallback: string) => (COMMAND_PHRASE.test(t) || !speakable(t) ? fallback : t)
    const intro = speakable(safe(settings.intro, UPDATES_INTRO_DEFAULT).replace(/\{crew\}/g, crew.label), 200)
    const outro = speakable(safe(settings.outro, UPDATES_OUTRO_DEFAULT), 200)

    const order = settings.sections.filter((k) => sections.has(k))
    if (order.length === 0) return { kind: 'none', reason: 'empty' }

    // Lead-ins: rolled once per section (by position in the full order) so the result is stable while
    // the budget loop trims. A section after the first gets one with the configured chance, never the same
    // phrase as the previous lead-in. Never on the intro or outro.
    const pool = (settings.leadIns ?? []).filter((l) => l && !COMMAND_PHRASE.test(l))
    const chance = Math.max(0, Math.min(100, settings.leadInChance ?? 0)) / 100
    const random = deps.random ?? (opts.seed ? seededRandom(opts.seed) : Math.random)
    const rolls = order.map(() => ({ hit: random() < chance, pick: random() }))
    /** `limit` caps how many lead-ins are kept (the earliest ones), so they can be shed before sections. */
    let usedLeadIns = 0
    const compose = (keys: UpdateSectionKey[], limit = Infinity): ScriptSection[] => {
      let used = 0
      usedLeadIns = 0
      let prev = ''
      return [
        { key: 'intro', lines: [intro] },
        ...keys.map((k, i) => {
          const lines = sections.get(k)!
          const posts = chatPosts.get(k)
          const extra = posts ? { chatPosts: posts } : {}
          const r = rolls[order.indexOf(k)]
          if (i === 0 || !pool.length || !r.hit || used >= limit) return { key: k, lines, ...extra }
          const choices = pool.filter((l) => l !== prev)
          if (!choices.length) return { key: k, lines, ...extra }
          const lead = choices[Math.min(choices.length - 1, Math.floor(r.pick * choices.length))]
          used++
          usedLeadIns = used
          prev = lead
          return { key: k, lines: [`${lead} ${lines[0]}`, ...lines.slice(1)], ...extra }
        }),
        { key: 'outro', lines: [outro] },
      ]
    }
    const textOf = (s: ScriptSection[]) => s.map((x) => x.lines.join(' ')).join('\n\n')

    // Fit the time budget: shed lead-ins first (last one first), then trim long sections, then drop whole sections, lowest ranked first.
    let keys = [...order]
    const dropped: UpdateSectionKey[] = []
    const leadCount = (ks: UpdateSectionKey[]) => (compose(ks), usedLeadIns)
    let limit = leadCount(keys)
    const fits = () => estimateSeconds(textOf(compose(keys, limit))) <= settings.maxSeconds
    while (limit > 0 && !fits()) limit--
    while (keys.length && !fits()) {
      // The weekly crew-calls section is long: shed its last lines (the pending count, then the latest
      // crews) before any whole section goes. The header and CREW_CALLS_TRIM_TO crew lines stay.
      const cc = sections.get('crew-calls')
      if (keys.includes('crew-calls') && cc && cc.length > 1 + CREW_CALLS_TRIM_TO) {
        cc.pop()
        continue
      }
      // Announcements go first, but one line at a time from the end: the first ones listed stay longest.
      const an = sections.get('announcements')
      if (keys.includes('announcements') && an && an.length > 1) {
        an.pop()
        annPosts = annPosts.slice(0, an.length)
        const posts = annPosts.filter((c): c is string => !!c)
        if (posts.length) chatPosts.set('announcements', posts)
        else chatPosts.delete('announcements')
        continue
      }
      // Events: shed the last line (a recent one first) before the whole section goes.
      const ev = sections.get('events')
      if (ev && ev.length > 1 && DROP_ORDER.find((k) => keys.includes(k)) === 'events') {
        ev.pop()
        continue
      }
      const victim = DROP_ORDER.find((k) => keys.includes(k))!
      keys = keys.filter((k) => k !== victim)
      dropped.push(victim)
      limit = Math.min(limit, leadCount(keys))
    }
    if (keys.length === 0) return { kind: 'none', reason: 'empty' }

    const out = compose(keys, limit)
    const text = textOf(out)
    return {
      kind: 'script',
      crewId: crew.id,
      crewLabel: crew.label,
      sections: out,
      text,
      estSeconds: estimateSeconds(text),
      hash: createHash('sha256').update(text).digest('hex').slice(0, 16),
      dropped,
    }
  } catch (err) {
    console.error('[call-updates] script failed:', err instanceof Error ? err.message : String(err))
    return { kind: 'none', reason: 'error' }
  }
}

/** Read the settings the builder needs. */
export function updatesSettings(settings: Settings, itemChars: number): UpdatesSettings {
  return {
    maxSeconds: settings.get('calls.updatesMaxSeconds'),
    sections: parseSections(settings.get('calls.updatesSections')),
    intro: settings.get('calls.updatesIntro') || UPDATES_INTRO_DEFAULT,
    outro: settings.get('calls.updatesOutro') || UPDATES_OUTRO_DEFAULT,
    announcements: settings.get('calls.updatesAnnouncements'),
    itemChars,
    leadIns: parseLeadIns(settings.get('calls.updatesSectionLeadIns')),
    leadInChance: settings.get('calls.updatesLeadInChance'),
    lastCallMaxAgeDays: settings.get('calls.updatesLastCallMaxAgeDays'),
    weeklyCrews: parseCrewList(settings.get('calls.updatesCrewCallsOn')),
    crewCallsCounts: resolveToggle('calls.updatesCrewCallsCounts', settings),
    crewCallsPending: resolveToggle('calls.updatesCrewCallsPending', settings),
    eventsSheetId: settings.get('calls.updatesEventsSheetId'),
    eventsSheetTab: settings.get('calls.updatesEventsSheetTab'),
  }
}
