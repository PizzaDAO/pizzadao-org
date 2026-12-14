/** The review queue's overview: candidates with their evidence, approved hackathons, source health. Reviewers only. */
import type { Prisma } from '@prisma/client'
import { prisma } from '@/app/lib/db'
import { loadSettings } from '@/app/lib/settings'
import { savedChannelId } from '@/app/lib/settings/channels'
import { resolveToggle } from '@/app/lib/settings/toggles'
import { similarTo } from './dedupe'
import { isNeedsLinkKey } from './url-key'

const iso = (d: Date | null) => (d ? d.toISOString() : null)

/** Discord jump link for a stored sourceRef (discord:<channel>:<message>), for reviewers only. */
export function discordJumpLink(sourceRef: string, guildId: string | undefined, privateChannelIds: readonly string[] = []): string | null {
  const m = /^discord:(\d{5,25}):(\d{5,25})$/.exec(sourceRef)
  // Reviewers see only the link and title of a hackathon from a private channel, not where it was posted.
  if (m && privateChannelIds.includes(m[1])) return null
  return m && guildId && /^\d{5,25}$/.test(guildId) ? `https://discord.com/channels/${guildId}/${m[1]}/${m[2]}` : null
}

const sightingSelect = { source: true, sourceRef: true, sourceUrl: true, excerpt: true, byDiscordId: true, seenAt: true } satisfies Prisma.HackathonSightingSelect

export async function getAdminOverview(env: Record<string, string | undefined> = process.env) {
  const settings = await loadSettings()
  const guildId = env.DISCORD_GUILD_ID
  const privateChannelIds = settings.get('hackathons.privateWatchChannelIds')
  const [candidates, approved, rejected, states] = await Promise.all([
    prisma.hackathon.findMany({ where: { status: 'CANDIDATE' }, orderBy: { createdAt: 'desc' }, take: 100, include: { sightings: { select: sightingSelect, orderBy: { seenAt: 'desc' }, take: 5 } } }),
    prisma.hackathon.findMany({ where: { status: 'APPROVED' }, orderBy: [{ submissionEndsAt: 'asc' }, { createdAt: 'desc' }], take: 100, include: { teams: { select: { id: true, name: true, projectName: true, confirmedAt: true } } } }),
    prisma.hackathon.findMany({ where: { status: 'REJECTED', mergedIntoId: null }, orderBy: { decidedAt: 'desc' }, take: 30, select: { id: true, title: true, url: true, rejectReason: true, decidedAt: true } }),
    prisma.hackathonSourceState.findMany({ where: { NOT: { key: { startsWith: 'call:' } } }, orderBy: { key: 'asc' } }),
  ])
  const pool = [...candidates, ...approved].map((h) => ({ id: h.id, title: h.title, startsAt: h.startsAt }))
  const channelSet = !!(await savedChannelId('discord.hackathonsChannelId'))
  const on = (k: Parameters<typeof resolveToggle>[0]) => !settings.readFailed && resolveToggle(k, settings, env)
  return {
    flags: {
      production: env.VERCEL_ENV === 'production',
      publicPages: on('hackathons.enabled'),
      posting: on('hackathons.postEnabled'),
      channelSet,
      sources: {
        discord: on('hackathons.source.discordEnabled'),
        calls: on('hackathons.source.callsEnabled'),
        telegram: on('hackathons.source.telegramEnabled'),
        ethglobal: on('hackathons.source.ethglobalEnabled'),
        devfolio: on('hackathons.source.devfolioEnabled'),
        devpost: on('hackathons.source.devpostEnabled'),
      },
      approverCrew: settings.get('hackathons.approverCrewId'),
      pingRoleAllowlist: settings.get('hackathons.pingRoleAllowlist'),
    },
    queue: candidates.map((h) => ({
      id: h.id,
      title: h.title,
      kind: h.kind,
      url: h.url,
      needsLink: isNeedsLinkKey(h.urlKey) || !h.url,
      organizer: h.organizer,
      summary: h.summary,
      online: h.online,
      location: h.location,
      startsAt: iso(h.startsAt),
      endsAt: iso(h.endsAt),
      registrationEndsAt: iso(h.registrationEndsAt),
      submissionEndsAt: iso(h.submissionEndsAt),
      prizeText: h.prizeText,
      tags: h.tags,
      teamMax: h.teamMax,
      confidence: h.aiConfidence,
      createdAt: h.createdAt.toISOString(),
      sightings: h.sightings.map((s) => ({ source: s.source, excerpt: s.excerpt, link: s.sourceUrl ?? discordJumpLink(s.sourceRef, guildId, privateChannelIds), spottedBy: s.byDiscordId, seenAt: s.seenAt.toISOString() })),
      similar: similarTo({ id: h.id, title: h.title, startsAt: h.startsAt }, pool).map((o) => ({ id: o.id, title: o.title })),
    })),
    approved: approved.map((h) => ({
      id: h.id,
      slug: h.slug,
      title: h.title,
      url: h.url,
      startsAt: iso(h.startsAt),
      endsAt: iso(h.endsAt),
      submissionEndsAt: iso(h.submissionEndsAt),
      pingRoleIds: h.pingRoleIds,
      postedAt: iso(h.postedAt),
      postError: h.postError,
      teams: h.teams.map((t) => ({ id: t.id, name: t.name, projectName: t.projectName, confirmed: !!t.confirmedAt })),
    })),
    rejected: rejected.map((h) => ({ id: h.id, title: h.title, url: h.url, reason: h.rejectReason, decidedAt: iso(h.decidedAt) })),
    sources: states.map((s) => ({ key: s.key, lastRunAt: iso(s.lastRunAt), lastError: s.lastError, cursor: s.cursor ? s.cursor.slice(0, 40) : null })),
  }
}
