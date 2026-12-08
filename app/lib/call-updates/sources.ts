/**
 * Real dependencies for the call-updates script builder (./script.ts) and a one-call helper that
 * builds a crew's script from the saved settings. Reuses the agenda code: the last call's action
 * items, the task ranking, the private post filter and the guild's scheduled events.
 */
import { prisma } from '@/app/lib/db'
import { getCrewMappings, fetchOpenCrewTasksForCrew } from '@/app/lib/crew-mappings'
import { loadPostFilter } from '@/app/lib/calls/post-filters'
import { DISCORD_ONLY, importedAllowed } from '@/app/lib/calls/imported'
import { listGuildScheduledEvents, ScheduledEventsListError } from '@/app/lib/discord-rest'
import { DEFAULT_CALL_VOICE_CHANNEL_ID, fetchUpcomingEvents } from '@/app/lib/call-agenda/run'
import { normalizeCrewId } from '@/app/lib/crew-id'
import { resolveCrewForEvent } from '@/app/lib/calls/crew-map'
import { skipReason } from '@/app/lib/calls/call-skip'
import { agendaLimits, type ActionItem } from '@/app/lib/call-agenda/rank'
import { savedChannelId } from '@/app/lib/settings/channels'
import { loadSettings, type Settings } from '@/app/lib/settings'
import { redactionsNewerThanSummary } from '@/app/lib/calls/recap'
import { redactedSpeakerNames } from '@/app/lib/calls/redacted-names'
import { buildUpdatesScript, updatesSettings, type LastCallData, type NewestCall, type ScriptResult, type UpdatesDeps } from './script'
import { WEEK_MS, type WeekCall } from './crew-calls'
import { fetchSheetEvents } from './events-sheet'
import { SCHEDULE_HORIZON_MS, type ScheduledCrewCall } from './schedule'

const API = 'https://discord.com/api/v10'
export const EVENT_HORIZON_MS = 7 * 24 * 3_600_000

/** Action items including the done ones (the agenda parser drops those). */
export function parseAllActionItems(raw: unknown): ActionItem[] {
  if (!Array.isArray(raw)) return []
  const out: ActionItem[] = []
  for (const it of raw) {
    if (typeof it === 'string' && it.trim()) out.push({ text: it })
    else if (it && typeof it === 'object' && typeof (it as ActionItem).text === 'string' && (it as ActionItem).text.trim()) {
      const o = (it as ActionItem).owner
      out.push({ text: (it as ActionItem).text, owner: typeof o === 'string' && o.trim() ? o : null, done: (it as ActionItem).done === true })
    }
  }
  return out
}

/** The crew's latest published call that has action items, with what the privacy rules need. */
export async function lastCallForUpdates(crewId: string): Promise<LastCallData | null> {
  const withImported = await importedAllowed('calls.importedAgendaContext')
  const rows = await prisma.callRecording.findMany({
    where: { crewId, status: 'PUBLISHED', ...(withImported ? {} : DISCORD_ONLY) },
    orderBy: { startedAt: 'desc' },
    take: 3,
    select: { id: true, startedAt: true, actionItems: true, redactionsUpdatedAt: true, summaryGeneratedAt: true, summaryEditedAt: true, redactedSpeakerIds: true },
  })
  for (const r of rows) {
    const items = parseAllActionItems(r.actionItems)
    if (!items.length) continue
    const redactedNames = await redactedSpeakerNames(r.id, r.redactedSpeakerIds)
    return { items, startedAt: r.startedAt, redactionsStale: redactionsNewerThanSummary(r), redactedNames }
  }
  return null
}

/**
 * The crew's newest call that is not rejected: a timestamp and a status, no text. Same source rule as
 * the last call (Discord only unless imported agenda context is allowed). The status says whether the
 * newest call has been published yet.
 */
export async function newestCallForUpdates(crewId: string): Promise<NewestCall | null> {
  const withImported = await importedAllowed('calls.importedAgendaContext')
  const row = await prisma.callRecording.findFirst({
    where: { crewId, status: { not: 'REJECTED' }, ...(withImported ? {} : DISCORD_ONLY) },
    orderBy: { startedAt: 'desc' },
    select: { startedAt: true, status: true },
  })
  return row ?? null
}

/** Published calls of every crew in the past 7 days. Reads no transcript. */
export async function weekCrewCalls(now: Date): Promise<{ rows: WeekCall[]; importedOk: boolean }> {
  const importedOk = await importedAllowed('calls.importedRecapPostEnabled')
  const rows = await prisma.callRecording.findMany({
    where: { status: 'PUBLISHED', startedAt: { gte: new Date(now.getTime() - WEEK_MS), lt: now }, ...(importedOk ? {} : DISCORD_ONLY) },
    orderBy: { startedAt: 'desc' },
    take: 100,
    select: { id: true, source: true, crewId: true, crewLabel: true, eventName: true, title: true, summary: true, chapters: true, actionItems: true, startedAt: true, publishedAt: true, redactionsUpdatedAt: true, summaryGeneratedAt: true, summaryEditedAt: true },
  })
  return { rows, importedOk }
}

/** A Discord scheduled event's start time (any status), or null when it cannot be read. */
export async function scheduledStartFor(eventId: string, o: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv } = {}): Promise<Date | null> {
  const env = o.env ?? process.env
  const token = env.DISCORD_BOT_TOKEN?.trim()
  const guild = env.DISCORD_GUILD_ID?.trim()
  if (!token || !guild || !/^\d{5,25}$/.test(eventId)) return null
  const res = await (o.fetchImpl ?? fetch)(`${API}/guilds/${guild}/scheduled-events/${eventId}`, { headers: { Authorization: `Bot ${token}` }, signal: AbortSignal.timeout(4000) })
  if (!res.ok) return null
  const raw = (await res.json()) as { scheduled_start_time?: string }
  const d = raw.scheduled_start_time ? new Date(raw.scheduled_start_time) : null
  return d && !Number.isNaN(d.getTime()) ? d : null
}

/** How many calls of the past 7 days are still unpublished, after the crew and label rules, leaving out the current crew. A number only. */
export async function weekPendingCalls(now: Date, filter: Parameters<typeof skipReason>[1]['filter'], ownCrewId?: string): Promise<number> {
  const importedOk = await importedAllowed('calls.importedRecapPostEnabled')
  const rows = await prisma.callRecording.findMany({
    where: { status: { in: ['IN_REVIEW', 'PROCESSING', 'RECORDED'] }, startedAt: { gte: new Date(now.getTime() - WEEK_MS), lt: now }, ...(importedOk ? {} : DISCORD_ONLY) },
    take: 100,
    select: { id: true, source: true, crewId: true, crewLabel: true, eventName: true, actionItems: true, chapters: true, summary: true, publishedAt: true },
  })
  const own = ownCrewId ? normalizeCrewId(ownCrewId) : ''
  return rows.filter((r) => !(own && r.crewId && normalizeCrewId(r.crewId) === own) && !skipReason(r, { filter, importedOk })).length
}

/** Crew calls scheduled in the next 7 days (the call channel's events, resolved to crews). Empty on any Discord failure. */
export async function weekSchedule(now: Date): Promise<ScheduledCrewCall[]> {
  const events = await fetchUpcomingEvents({ now, horizonMs: SCHEDULE_HORIZON_MS })
  const { crews } = await getCrewMappings()
  const out: ScheduledCrewCall[] = []
  for (const e of events) {
    const hit = resolveCrewForEvent(crews.map((c) => ({ id: c.id, label: c.label, event: c.event })), { eventId: e.id, eventName: e.name })
    if (hit) out.push({ crewId: hit.crewId, crewLabel: hit.crewLabel, startsAt: e.startsAt })
  }
  return out
}

export async function taskChangesSince(crewId: string, since: Date): Promise<{ done: string[]; created: string[] }> {
  const rows = await prisma.crewTask.findMany({
    where: { crewId, archived: false, OR: [{ doneAt: { gt: since } }, { createdAt: { gt: since } }] },
    orderBy: { updatedAt: 'desc' },
    take: 60,
    select: { label: true, doneAt: true, createdAt: true },
  })
  return {
    done: rows.filter((r) => r.doneAt && r.doneAt > since).map((r) => r.label),
    created: rows.filter((r) => r.createdAt > since).map((r) => r.label),
  }
}

/** Scheduled guild events in the next week that are not crew calls (those live in the call voice channel). */
export async function upcomingGuildEvents(now: Date, o: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv } = {}): Promise<Array<{ name: string; startsAt: Date }>> {
  const env = o.env ?? process.env
  const token = env.DISCORD_BOT_TOKEN?.trim()
  const guild = env.DISCORD_GUILD_ID?.trim()
  if (!token || !guild) return []
  const callChannel = (await savedChannelId('discord.callVoiceChannelId')) || env.CALL_VOICE_CHANNEL_ID?.trim() || DEFAULT_CALL_VOICE_CHANNEL_ID
  let raw: Array<{ name?: string; channel_id?: string | null; status?: number; scheduled_start_time?: string }>
  try {
    raw = await listGuildScheduledEvents({ guildId: guild, botToken: token, fetchImpl: o.fetchImpl, timeoutMs: 5000 })
  } catch (err) {
    if (err instanceof ScheduledEventsListError) return []
    throw err
  }
  const t0 = now.getTime()
  const out: Array<{ name: string; startsAt: Date }> = []
  for (const e of raw) {
    const startsAt = e.scheduled_start_time ? new Date(e.scheduled_start_time) : null
    if (!startsAt || Number.isNaN(startsAt.getTime()) || e.status !== 1 || e.channel_id === callChannel || !e.name) continue
    const d = startsAt.getTime() - t0
    if (d > 0 && d <= EVENT_HORIZON_MS) out.push({ name: e.name, startsAt })
  }
  return out.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
}

export function defaultUpdatesDeps(): UpdatesDeps {
  return {
    loadFilter: loadPostFilter,
    crews: async () => (await getCrewMappings()).crews,
    lastCall: lastCallForUpdates,
    newestCall: newestCallForUpdates,
    weekCrewCalls,
    weekPendingCalls,
    weekSchedule,
    taskChanges: taskChangesSince,
    openTasks: fetchOpenCrewTasksForCrew,
    upcomingEvents: (now) => upcomingGuildEvents(now),
    sheetEvents: (_now, sheet) => fetchSheetEvents(sheet),
    now: () => new Date(),
  }
}

/** Build a crew's script from the saved settings (never speaks, never writes). */
export async function buildCrewScript(crewId: string, settings?: Settings, deps: UpdatesDeps = defaultUpdatesDeps(), opts: { seed?: string } = {}): Promise<ScriptResult> {
  const s = settings ?? (await loadSettings())
  return buildUpdatesScript(crewId, updatesSettings(s, agendaLimits(s).chars), deps, opts)
}
