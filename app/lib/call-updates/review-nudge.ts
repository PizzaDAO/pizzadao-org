/**
 * The day-before review nudge (plans/garlic-48812.md, phase 3). When a crew's newest call is not
 * published yet (in review, held, recorded or processing) shortly before its next call, one reminder goes to the PRIVATE capo review channel: crew, call
 * date, the admin review link, and "publish it so Metalhead's updates include it". Nothing from the
 * call itself (no title, summary or items) is ever in the message, nothing is posted anywhere else, and
 * no member is messaged. For a crew in calls.updatesCrewCallsOn (the Community Call) the same post also
 * lists, by crew name only, every crew with a call in review in the past 7 days.
 *
 * Idempotent per event occurrence through a CallUpdatesNotice row, claimed before posting and released
 * again only when Discord definitely refused the post.
 */
import { prisma } from '@/app/lib/db'
import { loadSettings, type Settings } from '@/app/lib/settings'
import { resolveToggle } from '@/app/lib/settings/toggles'
import { savedChannelId } from '@/app/lib/settings/channels'
import { fetchUpcomingEvents, postDefinitelyFailed, POST_TIMEOUT_MS, type ScheduledEvent } from '@/app/lib/call-agenda/run'
import { getCrewMappings } from '@/app/lib/crew-mappings'
import { resolveCrewForEvent } from '@/app/lib/calls/crew-map'
import { defaultCallCardDeps } from '@/app/lib/calls/review-cards'
import { postDiscordMessage } from '@/app/lib/discord-rest'
import { SITE_URL } from '@/app/lib/site-url'
import { normalizeCrewId } from '@/app/lib/crew-id'
import { isCrewExcluded, loadPostFilter, mentionsBlockedTerm, type PostFilter } from '@/app/lib/calls/post-filters'
import { parseCrewList } from './crew-calls'

export const NUDGE_KIND = 'review-nudge'
const HOUR = 3_600_000
const DAY = 24 * HOUR
/** A call older than this is not "the crew's newest call" for a nudge. */
export const NUDGE_LOOKBACK_MS = 14 * DAY
export const NUDGE_WEEK_MS = 7 * DAY
const WINDOW_MS = HOUR

export interface ReviewCall {
  id: string
  crewId: string | null
  crewLabel: string | null
  startedAt: Date
}

export interface NudgeDeps {
  settings: () => Promise<Settings>
  env: Record<string, string | undefined>
  now: () => Date
  events: (now: Date, horizonMs: number) => Promise<ScheduledEvent[]>
  crewFor: (event: ScheduledEvent) => Promise<{ id: string; label: string } | null>
  /** The crew's newest non-rejected call since `since`, with whether it is still unpublished (in review, held, recorded or processing). */
  newestCall: (crewId: string, since: Date) => Promise<{ id: string; startedAt: Date; unpublished: boolean } | null>
  /** Unpublished, non-rejected calls (any crew) since `since`: ids and labels only. */
  reviewing: (since: Date) => Promise<ReviewCall[]>
  /** The post filter: the "also" list leaves out excluded crews and blocked terms. Unreadable: no list. */
  loadFilter: () => Promise<PostFilter>
  channelId: () => Promise<string | null>
  channelIsPrivate: (channelId: string) => Promise<boolean>
  /** True when this run won the claim for the occurrence. */
  claim: (row: { eventId: string; startsAt: Date; crewId: string; channelId: string }) => Promise<boolean>
  release: (eventId: string, startsAt: Date) => Promise<void>
  store: (eventId: string, startsAt: Date, messageId: string | null) => Promise<void>
  post: (channelId: string, content: string) => Promise<{ id: string | null }>
  appUrl?: string
}

export type NudgeOutcome = { eventId: string; crewId: string; status: 'posted' | 'not-needed' | 'already-posted' | 'no-channel' | 'channel-not-private' | 'failed' | 'post-uncertain' | 'error' }

export interface NudgeResult {
  status: 'disabled' | 'ran'
  outcomes: NudgeOutcome[]
}

/** A label that cannot ping, format or break the line. */
export const nudgeLabel = (s: string | null | undefined): string => (s ?? '').replace(/<[^>]*>/g, '').replace(/[@*_~`|>\\[\]]/g, '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)

/** The message. Holds labels, dates and links only. */
export function nudgeMessage(o: { crewLabel: string; startsAt: Date; callId: string; callStartedAt: Date; alsoReviewing: Array<{ label: string; id: string }>; appUrl: string }): string {
  const ts = (d: Date) => `<t:${Math.floor(d.getTime() / 1000)}:D>`
  const lines = [
    `${nudgeLabel(o.crewLabel)}: next call ${`<t:${Math.floor(o.startsAt.getTime() / 1000)}:F>`}. The last call (${ts(o.callStartedAt)}) has not been published yet. Publish it so Metalhead's updates include it: ${o.appUrl}/admin/calls/${encodeURIComponent(o.callId)}`,
  ]
  if (o.alsoReviewing.length) {
    lines.push(`Also not published yet this week: ${[...new Set(o.alsoReviewing.map((c) => nudgeLabel(c.label)).filter(Boolean))].slice(0, 12).join(', ')}.`)
  }
  return lines.join('\n').slice(0, 1800)
}

export async function runReviewNudge(deps: NudgeDeps = defaultNudgeDeps()): Promise<NudgeResult> {
  const settings = await deps.settings()
  if (!resolveToggle('calls.updatesReviewNudgeEnabled', settings, deps.env)) return { status: 'disabled', outcomes: [] }
  const now = deps.now()
  const lead = settings.get('calls.updatesReviewNudgeLeadHours') * HOUR
  const weekly = parseCrewList(settings.get('calls.updatesCrewCallsOn'))
  const events = (await deps.events(now, lead)).filter((e) => e.startsAt.getTime() - now.getTime() >= lead - WINDOW_MS)
  const outcomes: NudgeOutcome[] = []
  if (!events.length) return { status: 'ran', outcomes }

  // The review channel must exist and be verified private, once per run; never a fallback channel.
  const channelId = await deps.channelId().catch(() => null)
  for (const ev of events) {
    const base = { eventId: ev.id, crewId: '' }
    try {
      const crew = await deps.crewFor(ev)
      if (!crew) continue
      base.crewId = crew.id
      const newest = await deps.newestCall(crew.id, new Date(now.getTime() - NUDGE_LOOKBACK_MS))
      if (!newest || !newest.unpublished) {
        outcomes.push({ ...base, status: 'not-needed' })
        continue
      }
      if (!channelId) {
        outcomes.push({ ...base, status: 'no-channel' })
        continue
      }
      if (!(await deps.channelIsPrivate(channelId).catch(() => false))) {
        outcomes.push({ ...base, status: 'channel-not-private' })
        continue
      }
      let also: Array<{ id: string; label: string }> = []
      if (weekly.includes(normalizeCrewId(crew.id))) {
        // Fail closed: without the filter the list is left out (the main reminder still goes).
        const filter = await deps.loadFilter().catch(() => null)
        if (filter) {
          also = (await deps.reviewing(new Date(now.getTime() - NUDGE_WEEK_MS)))
            .filter((c) => c.id !== newest.id && normalizeCrewId(c.crewId) !== normalizeCrewId(crew.id))
            .filter((c) => !isCrewExcluded({ id: c.crewId, label: c.crewLabel }, filter) && !mentionsBlockedTerm(c.crewLabel ?? '', filter))
            .map((c) => ({ id: c.id, label: c.crewLabel ?? '' }))
            .filter((c) => c.label)
        }
      }
      if (!(await deps.claim({ eventId: ev.id, startsAt: ev.startsAt, crewId: crew.id, channelId }))) {
        outcomes.push({ ...base, status: 'already-posted' })
        continue
      }
      const content = nudgeMessage({ crewLabel: crew.label, startsAt: ev.startsAt, callId: newest.id, callStartedAt: newest.startedAt, alsoReviewing: also, appUrl: deps.appUrl ?? SITE_URL.replace(/\/$/, '') })
      try {
        const { id } = await deps.post(channelId, content)
        await deps.store(ev.id, ev.startsAt, id).catch(() => undefined)
        outcomes.push({ ...base, status: 'posted' })
      } catch (err) {
        console.error('[call-updates] nudge post failed', ev.id, err instanceof Error ? err.message : String(err))
        if (postDefinitelyFailed(err)) {
          await deps.release(ev.id, ev.startsAt).catch(() => undefined)
          outcomes.push({ ...base, status: 'failed' })
        } else {
          // It may have been delivered: keep the claim rather than risk a double post.
          outcomes.push({ ...base, status: 'post-uncertain' })
        }
      }
    } catch (err) {
      console.error('[call-updates] nudge failed', ev.id, err instanceof Error ? err.message : String(err))
      outcomes.push({ ...base, status: 'error' })
    }
  }
  return { status: 'ran', outcomes }
}

const isUniqueViolation = (err: unknown) => typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002'

export function defaultNudgeDeps(env: Record<string, string | undefined> = process.env): NudgeDeps {
  const token = () => env.DISCORD_BOT_TOKEN?.trim() ?? ''
  return {
    settings: loadSettings,
    env,
    now: () => new Date(),
    events: (now, horizonMs) => fetchUpcomingEvents({ now, horizonMs }),
    crewFor: async (e) => {
      const { crews } = await getCrewMappings()
      const hit = resolveCrewForEvent(crews.map((c) => ({ id: c.id, label: c.label, event: c.event })), { eventId: e.id, eventName: e.name })
      return hit ? { id: hit.crewId, label: hit.crewLabel } : null
    },
    newestCall: async (crewId, since) => {
      const row = await prisma.callRecording.findFirst({
        where: { crewId, status: { not: 'REJECTED' }, startedAt: { gte: since } },
        orderBy: { startedAt: 'desc' },
        select: { id: true, startedAt: true, status: true },
      })
      return row ? { id: row.id, startedAt: row.startedAt, unpublished: row.status !== 'PUBLISHED' } : null
    },
    reviewing: (since) => prisma.callRecording.findMany({ where: { status: { notIn: ['PUBLISHED', 'REJECTED'] }, startedAt: { gte: since } }, orderBy: { startedAt: 'asc' }, take: 50, select: { id: true, crewId: true, crewLabel: true, startedAt: true } }),
    loadFilter: loadPostFilter,
    channelId: () => savedChannelId('discord.callReviewChannelId'),
    channelIsPrivate: (id) => defaultCallCardDeps.channelIsPrivate(id),
    claim: async (row) => {
      try {
        await prisma.callUpdatesNotice.create({ data: { kind: NUDGE_KIND, ...row } })
        return true
      } catch (err) {
        if (isUniqueViolation(err)) return false
        throw err
      }
    },
    release: async (eventId, startsAt) => {
      await prisma.callUpdatesNotice.deleteMany({ where: { kind: NUDGE_KIND, eventId, startsAt } })
    },
    store: async (eventId, startsAt, messageId) => {
      await prisma.callUpdatesNotice.updateMany({ where: { kind: NUDGE_KIND, eventId, startsAt }, data: { messageId } })
    },
    post: (channelId, content) =>
      postDiscordMessage(
        { kind: 'bot', channelId, botToken: token() },
        { content, allowed_mentions: { parse: [] }, flags: 4 },
        { fetchImpl: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(POST_TIMEOUT_MS) }) },
      ),
  }
}
