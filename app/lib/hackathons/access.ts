/**
 * Who may use the hackathon review queue: app admins, Dread Pizza Roberts, and members of the approver
 * crew (hackathons.approverCrewId, default biz_dev) per that crew's roster. Fails closed: any lookup
 * error means "not a reviewer".
 */
import type { NextResponse } from 'next/server'
import { isAdminDiscordId, requireSession, telegramSessionBlocked, type GuardResult } from '@/app/lib/auth-guards'
import { json } from '@/app/lib/admin-guard'
import { isOnCrewRoster } from '@/app/lib/crew-leads'
import { isDreadPizzaRoberts } from '@/app/lib/mission-review-access'
import { getSetting } from '@/app/lib/settings'

export async function isHackathonReviewer(discordId: string): Promise<boolean> {
  if (!discordId) return false
  try {
    if (await isAdminDiscordId(discordId)) return true
    if (await isDreadPizzaRoberts(discordId)) return true
    const crew = await getSetting('hackathons.approverCrewId')
    return await isOnCrewRoster(discordId, crew)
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
