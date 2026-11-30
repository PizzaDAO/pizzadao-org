/**
 * This week's crew call schedule (plans/garlic-48812.md, Snax's decisions): spoken at the end of the
 * Community Call's updates and posted in the call chat by the host's calendar button. Pure: the crews
 * and scheduled events come in already resolved. Excluded crews and blocked terms never show.
 */
import { isCrewExcluded, mentionsBlockedTerm, type PostFilter } from '@/app/lib/calls/post-filters'
import { normalizeCrewId } from '@/app/lib/crew-id'

export const MAX_SCHEDULE_CALLS = 6
export const SCHEDULE_HORIZON_MS = 7 * 24 * 3_600_000
/** Hosts a posted calendar link may point to: our own domains (and their subdomains). */
export const CALENDAR_LINK_HOSTS = ['pizzadao.org', 'pizzadao.xyz', 'rsv.pizza'] as const

export interface ScheduledCrewCall {
  crewId: string
  crewLabel: string
  startsAt: Date
}

/** Upcoming crew calls within the week, soonest first, minus excluded crews, blocked labels and the crew's own call. */
export function scheduleEntries(events: ScheduledCrewCall[], o: { filter: PostFilter; now: Date; ownCrewId?: string }): ScheduledCrewCall[] {
  const own = o.ownCrewId ? normalizeCrewId(o.ownCrewId) : ''
  const t0 = o.now.getTime()
  return events
    .filter((e) => {
      const d = e.startsAt.getTime() - t0
      if (d <= 0 || d > SCHEDULE_HORIZON_MS) return false
      if (own && normalizeCrewId(e.crewId) === own) return false
      return !isCrewExcluded({ id: e.crewId, label: e.crewLabel }, o.filter) && !mentionsBlockedTerm(e.crewLabel, o.filter)
    })
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.crewId.localeCompare(b.crewId))
    .slice(0, MAX_SCHEDULE_CALLS)
}

/** One spoken line, or none: "Crew calls this week: Ops Crew tomorrow, Art Crew on Thursday." */
export function scheduleSpoken(entries: ScheduledCrewCall[], o: { now: Date; say: (s: string) => string; dayLabel: (startsAt: Date, now: Date) => string }): string[] {
  const parts = entries.map((e) => ({ label: o.say(e.crewLabel), day: o.dayLabel(e.startsAt, o.now) })).filter((p) => p.label)
  if (!parts.length) return []
  return [`Crew calls this week: ${parts.map((p) => `${p.label} ${p.day}`).join(', ')}.`]
}

/** The calendar link when it is https on one of our hosts, else null. */
export function safeCalendarUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim())
    const h = u.hostname.toLowerCase().replace(/\.$/, '')
    if (u.protocol !== 'https:' || u.username || u.password) return null
    return CALENDAR_LINK_HOSTS.some((d) => h === d || h.endsWith(`.${d}`)) ? u.href : null
  } catch {
    return null
  }
}

const clean = (s: string) => s.replace(/<[^>]*>/g, '').replace(/[@*_~`|>\\[\]]/g, '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)

/** The chat post: one line per call with a Discord timestamp (shown in each reader's time zone), then the calendar link. */
export function scheduleChatText(entries: ScheduledCrewCall[], calendarUrl: string | null): string | null {
  const lines = entries.map((e) => ({ label: clean(e.crewLabel), at: Math.floor(e.startsAt.getTime() / 1000) })).filter((l) => l.label)
  if (!lines.length) return null
  const link = calendarUrl ? safeCalendarUrl(calendarUrl) : null
  return [
    "Crew calls this week:",
    ...lines.map((l) => `• ${l.label}: <t:${l.at}:F>`),
    ...(link ? [`Calendar: ${link}`] : []),
  ].join('\n')
}
