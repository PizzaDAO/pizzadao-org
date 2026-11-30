/**
 * Recording a finished project. In this phase a reviewer records and confirms a team's submission (the
 * members, the project and its links); that confirmation is what the "Hack with PizzaDAO" mission checks.
 * Team forming and self-serve submission come in a follow-up.
 */
import { after } from 'next/server'
import { prisma } from '@/app/lib/db'
import { parseHttpsUrl } from '@/app/lib/mission-verify/proof-links'
import { emitMissionEvent } from '@/app/lib/mission-verify/events'
import type { ServiceResult } from './service'

export interface ConfirmSubmissionInput {
  hackathonId: string
  teamName: string
  /** Discord ids of everyone on the team; the first is the captain. */
  memberDiscordIds: string[]
  projectName: string
  submissionUrl: string
  repoUrl?: string | null
  demoUrl?: string | null
  result?: string | null
}

const SNOWFLAKE = /^\d{15,25}$/
const MAX_MEMBERS = 10

function httpsOrNull(v: string | null | undefined): string | null | undefined {
  if (v === undefined || v === null || v === '') return null
  const u = parseHttpsUrl(v)
  return u ? u.toString().slice(0, 500) : undefined
}

export async function confirmSubmission(input: ConfirmSubmissionInput, actor: string): Promise<ServiceResult<{ teamId: string }>> {
  const members = [...new Set((input.memberDiscordIds ?? []).map((m) => String(m).trim()))]
  if (members.length === 0 || members.length > MAX_MEMBERS || members.some((m) => !SNOWFLAKE.test(m))) return { ok: false, status: 400, error: `Give 1 to ${MAX_MEMBERS} Discord ids` }
  // A reviewer cannot confirm their own submission (nor a team they are on).
  if (members.includes(actor)) return { ok: false, status: 403, error: 'You are on this team: another reviewer must confirm it' }
  const teamName = (input.teamName ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
  const projectName = (input.projectName ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
  if (!teamName || !projectName) return { ok: false, status: 400, error: 'A team name and a project name are required' }
  const submissionUrl = httpsOrNull(input.submissionUrl)
  const repoUrl = httpsOrNull(input.repoUrl)
  const demoUrl = httpsOrNull(input.demoUrl)
  if (!submissionUrl) return { ok: false, status: 400, error: 'The submission link must be an https address' }
  if (repoUrl === undefined || demoUrl === undefined) return { ok: false, status: 400, error: 'The repo and demo links must be https addresses' }
  const hackathon = await prisma.hackathon.findUnique({ where: { id: input.hackathonId }, select: { id: true, status: true } })
  if (!hackathon || hackathon.status !== 'APPROVED') return { ok: false, status: 404, error: 'Approved hackathon not found' }
  // Everyone may be on only one live team per hackathon (the database enforces it too).
  const busy = await prisma.hackathonTeamMember.findFirst({ where: { hackathonId: hackathon.id, discordId: { in: members }, status: { in: ['ACTIVE', 'REQUESTED'] } }, select: { discordId: true } })
  if (busy) return { ok: false, status: 409, error: `${busy.discordId} is already on a team for this hackathon` }
  const now = new Date()
  try {
    const team = await prisma.hackathonTeam.create({
      data: {
        hackathonId: hackathon.id,
        name: teamName,
        captainDiscordId: members[0],
        status: 'SUBMITTED',
        projectName,
        submissionUrl,
        repoUrl,
        demoUrl,
        result: input.result ? input.result.replace(/\s+/g, ' ').trim().slice(0, 200) : null,
        submittedAt: now,
        confirmedBy: actor,
        confirmedAt: now,
        members: { create: members.map((discordId, i) => ({ discordId, hackathonId: hackathon.id, status: 'ACTIVE', role: i === 0 ? 'captain' : null })) },
      },
      select: { id: true },
    })
    await prisma.hackathonEvent.create({ data: { hackathonId: hackathon.id, teamId: team.id, actor, kind: 'submission_confirmed', via: 'admin', data: { members: members.length } } })
    const emit = async () => {
      for (const m of members) await emitMissionEvent(m, 'hackathon_submitted')
    }
    try {
      after(emit)
    } catch {
      void emit()
    }
    return { ok: true, teamId: team.id }
  } catch (e) {
    if ((e as { code?: string })?.code === 'P2002') return { ok: false, status: 409, error: 'Someone on that list is already on a team for this hackathon' }
    throw e
  }
}
