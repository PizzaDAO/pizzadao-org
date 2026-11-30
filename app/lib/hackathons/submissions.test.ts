// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/app/lib/db')
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: vi.fn((fn: () => unknown) => void fn()) }))
const emit = vi.hoisted(() => vi.fn(async () => null))
vi.mock('@/app/lib/mission-verify/events', () => ({ emitMissionEvent: emit }))

import { prisma } from '@/app/lib/db'
import { confirmSubmission } from './submissions'

const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>
const A = '111111111111111111'
const B = '222222222222222222'
const input = { hackathonId: 'h1', teamName: 'Slice Squad', memberDiscordIds: [A, B], projectName: 'Pizza Agent', submissionUrl: 'https://example.devpost.com/software/pizza-agent', repoUrl: 'https://github.com/x/y' }

beforeEach(() => {
  vi.clearAllMocks()
  p.hackathon.findUnique.mockResolvedValue({ id: 'h1', status: 'APPROVED' })
  p.hackathonTeamMember.findFirst.mockResolvedValue(null)
  p.hackathonTeam.create.mockResolvedValue({ id: 't1' })
  p.hackathonEvent.create.mockResolvedValue({})
})

describe('confirmSubmission', () => {
  it('records a confirmed team, makes the first member captain, and emits the mission event for everyone', async () => {
    const r = await confirmSubmission(input, 'rev1')
    expect(r).toEqual({ ok: true, teamId: 't1' })
    const data = p.hackathonTeam.create.mock.calls[0][0].data
    expect(data).toMatchObject({ hackathonId: 'h1', captainDiscordId: A, status: 'SUBMITTED', confirmedBy: 'rev1', projectName: 'Pizza Agent', demoUrl: null })
    expect(data.confirmedAt).toBeInstanceOf(Date)
    expect(data.members.create).toEqual([
      { discordId: A, hackathonId: 'h1', status: 'ACTIVE', role: 'captain' },
      { discordId: B, hackathonId: 'h1', status: 'ACTIVE', role: null },
    ])
    expect(emit.mock.calls).toEqual([[A, 'hackathon_submitted'], [B, 'hackathon_submitted']])
    expect(p.hackathonEvent.create.mock.calls[0][0].data).toMatchObject({ kind: 'submission_confirmed', actor: 'rev1' })
  })

  it('a reviewer cannot confirm a submission that lists their own Discord id', async () => {
    expect(await confirmSubmission(input, A)).toMatchObject({ ok: false, status: 403 })
    expect(p.hackathonTeam.create).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
  })

  it('validates members, names and https links before anything is written', async () => {
    for (const bad of [
      { ...input, memberDiscordIds: [] },
      { ...input, memberDiscordIds: ['abc'] },
      { ...input, teamName: ' ' },
      { ...input, projectName: '' },
      { ...input, submissionUrl: 'http://example.com/x' },
      { ...input, repoUrl: 'javascript:alert(1)' },
    ]) {
      expect(await confirmSubmission(bad, 'rev1')).toMatchObject({ ok: false, status: 400 })
    }
    expect(p.hackathonTeam.create).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
  })

  it('needs an approved hackathon and refuses a member already on a live team', async () => {
    p.hackathon.findUnique.mockResolvedValue({ id: 'h1', status: 'CANDIDATE' })
    expect(await confirmSubmission(input, 'rev1')).toMatchObject({ ok: false, status: 404 })
    p.hackathon.findUnique.mockResolvedValue({ id: 'h1', status: 'APPROVED' })
    p.hackathonTeamMember.findFirst.mockResolvedValue({ discordId: B })
    expect(await confirmSubmission(input, 'rev1')).toMatchObject({ ok: false, status: 409 })
    expect(emit).not.toHaveBeenCalled()
  })

  it('a concurrent duplicate (unique index) is a 409, not a crash', async () => {
    p.hackathonTeam.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }))
    expect(await confirmSubmission(input, 'rev1')).toMatchObject({ ok: false, status: 409 })
  })
})
