/**
 * Who may use the hackathon review queue: app admins, Dread Pizza Roberts, and ACTIVE members and leads of the
 * approver crew (hackathons.approverCrewId, default biz_dev) per that crew's roster (no Cold or bench rows). Fails closed: any lookup
 * error means "not a reviewer".
 */
import type { NextResponse } from 'next/server'
import { isAdminDiscordId, requireSession, telegramSessionBlocked, type GuardResult } from '@/app/lib/auth-guards'
import { json } from '@/app/lib/admin-guard'
import { getCrewRoster } from '@/app/lib/crew-leads'
import { isLeadStatus } from '@/app/lib/crew-lead-status'
import { findMemberIdByDiscordId } from '@/app/lib/member-utils'
import { isDreadPizzaRoberts } from '@/app/lib/mission-review-access'
import { getSetting } from '@/app/lib/settings'

/**
 * Roster status that counts as an active member of the crew: a lead or capo, or "hot" / "active" ("warm" is assigned automatically from call attendance, so it does not count)
 * (an optional rank number in front, like "2. Hot"). Cold, bench, former and anything unknown do not count.
 */
export function isActiveRosterStatus(status: string | null | undefined): boolean {
  if (isLeadStatus(status)) return true
  const s = (status ?? '').trim().replace(/^\d+\s*[.):\-–—]?\s*/, '')
  return /^(hot|active)$/i.test(s)
}

/** Whether the Discord user is an active member or lead of the crew's roster. Fails closed. */
export async function isActiveOnCrew(discordId: string, crewId: string): Promise<boolean> {
  try {
    const memberId = await findMemberIdByDiscordId(discordId)
    if (!memberId) return false
    const roster = await getCrewRoster(crewId)
    return roster.some((m) => !!m.id && m.id === memberId && isActiveRosterStatus(m.status))
  } catch {
    return false
  }
}

export async function isHackathonReviewer(discordId: string): Promise<boolean> {
  if (!discordId) return false
  try {
    if (await isAdminDiscordId(discordId)) return true
    if (await isDreadPizzaRoberts(discordId)) return true
    const crew = await getSetting('hackathons.approverCrewId')
    return await isActiveOnCrew(discordId, crew)
  } catch {
    return false
  }
}

/** 401 without a session, 403 unless a reviewer (or a Telegram-started session, which never counts). */
export async function requireHackathonReviewer(): Promise<GuardResult> {
  const auth = await requireSession()
  if (!auth.ok) return { ok: false, response: json({ error: 'Not authenticated' }, 401) as NextResponse }
  if (await telegramSessionBlocked(auth.session)) return { ok: false, response: json({ error: 'Forbidden' }, 403) as NextResponse }
  if (!(await isHackathonReviewer(auth.session.discordId))) return { ok: false, response: json({ error: 'Only the hackathon review crew can do this' }, 403) as NextResponse }
  return auth
}
