import { json, rejectUnsafeWrite } from '@/app/lib/admin-guard'
import { internalError } from '@/app/lib/errors/error-response'
import { requireHackathonReviewer } from '@/app/lib/hackathons/access'
import { getAdminOverview } from '@/app/lib/hackathons/admin-view'
import { postHackathon, refreshPostedHackathon, resolveUncertainPost } from '@/app/lib/hackathons/discord-post'
import { addManual, approveHackathon, editHackathon, mergeHackathon, rejectHackathon, type EditPatch } from '@/app/lib/hackathons/service'
import { runHackathonSources, SOURCE_NAMES, type SourceName } from '@/app/lib/hackathons/sources/run'
import { confirmSubmission } from '@/app/lib/hackathons/submissions'
import { revalidateHackathons } from '@/app/lib/hackathons/revalidate'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 120

/** The review queue, the approved list and the sources' health. */
export async function GET() {
  const auth = await requireHackathonReviewer()
  if (!auth.ok) return auth.response
  try {
    return json(await getAdminOverview())
  } catch (err) {
    return internalError(err, 'admin/hackathons', 'The hackathon list is unavailable')
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/**
 * Review actions, one JSON body each:
 *   { action: 'add', url, title?, kind? }
 *   { action: 'edit', id, patch }
 *   { action: 'approve', id, pingRoleIds?, deadlineUnknown?, postNow? }
 *   { action: 'reject', id, reason? }
 *   { action: 'merge', id, intoId }
 *   { action: 'post', id }                       (a dry run unless posting is switched on in production)
 *   { action: 'resolvePost', id, messageId? | reset? }
 *   { action: 'confirmSubmission', hackathonId, teamName, memberDiscordIds[], projectName, submissionUrl, repoUrl?, demoUrl?, result? }
 *   { action: 'runSources', only? }              (always a dry run here: nothing is written)
 */
export async function POST(request: Request) {
  const auth = await requireHackathonReviewer()
  if (!auth.ok) return auth.response
  const unsafe = rejectUnsafeWrite(request)
  if (unsafe) return unsafe
  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return json({ error: 'Invalid JSON' }, 400)
  }
  const actor = auth.session.discordId
  try {
    switch (body.action) {
      case 'add': {
        const r = await addManual({ url: str(body.url), title: str(body.title) || undefined, kind: str(body.kind) || undefined }, actor)
        return r.ok ? json(r) : json({ error: r.error, existingId: r.existingId }, r.status)
      }
      case 'edit': {
        const r = await editHackathon(str(body.id), (body.patch ?? {}) as EditPatch, actor)
        if (r.ok) {
          const refreshed = await refreshPostedHackathon(str(body.id)).catch(() => ({ edited: false }))
          await revalidateHackathons()
          return json({ ok: true, postEdited: refreshed.edited })
        }
        return json({ error: r.error, existingId: r.existingId }, r.status)
      }
      case 'approve': {
        const roles = Array.isArray(body.pingRoleIds) ? body.pingRoleIds.filter((r): r is string => typeof r === 'string') : []
        const r = await approveHackathon(str(body.id), { pingRoleIds: roles, deadlineUnknown: body.deadlineUnknown === true }, actor)
        if (!r.ok) return json({ error: r.error }, r.status)
        await revalidateHackathons()
        const post = body.postNow === true ? await postHackathon(str(body.id), actor) : null
        return json({ ok: true, slug: r.slug, droppedRoles: r.droppedRoles, post })
      }
      case 'reject': {
        const r = await rejectHackathon(str(body.id), str(body.reason), actor)
        if (!r.ok) return json({ error: r.error }, r.status)
        await revalidateHackathons()
        return json({ ok: true })
      }
      case 'merge': {
        const r = await mergeHackathon(str(body.id), str(body.intoId), actor)
        return r.ok ? json({ ok: true }) : json({ error: r.error }, r.status)
      }
      case 'post':
        return json(await postHackathon(str(body.id), actor))
      case 'resolvePost': {
        const r = await resolveUncertainPost(str(body.id), { messageId: str(body.messageId) || undefined, channelId: str(body.channelId) || undefined, reset: body.reset === true }, actor)
        return r.ok ? json({ ok: true }) : json({ error: r.error }, 400)
      }
      case 'confirmSubmission': {
        const r = await confirmSubmission(
          {
            hackathonId: str(body.hackathonId),
            teamName: str(body.teamName),
            memberDiscordIds: Array.isArray(body.memberDiscordIds) ? body.memberDiscordIds.map(String) : [],
            projectName: str(body.projectName),
            submissionUrl: str(body.submissionUrl),
            repoUrl: str(body.repoUrl) || null,
            demoUrl: str(body.demoUrl) || null,
            result: str(body.result) || null,
          },
          actor,
        )
        return r.ok ? json(r) : json({ error: r.error }, r.status)
      }
      case 'runSources': {
        const only = Array.isArray(body.only) ? body.only.filter((n): n is SourceName => (SOURCE_NAMES as readonly string[]).includes(String(n))) : undefined
        // Always a dry run from here (even in production): the cron is the only writer.
        const results = await runHackathonSources({ only, force: true, dryRun: true, budgetMs: 100_000 })
        return json({ dryRun: true, results })
      }
      default:
        return json({ error: 'Unknown action' }, 400)
    }
  } catch (err) {
    return internalError(err, 'admin/hackathons', 'That did not work')
  }
}
