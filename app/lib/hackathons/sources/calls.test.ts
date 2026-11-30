// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/app/lib/db')

import { prisma } from '@/app/lib/db'
import { callTextUnits, runCallsSource } from './calls'
import type { SourceCtx } from './shared'

const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>
const ctx = (over: Partial<SourceCtx> = {}): SourceCtx => ({ now: new Date('2026-11-30T12:00:00Z'), dryRun: false, fetchImpl: vi.fn() as unknown as typeof fetch, model: 'm', maxNew: 15, deadline: Date.now() + 60_000, ...over })

beforeEach(() => {
  vi.clearAllMocks()
  p.hackathonSourceState.findUnique.mockResolvedValue(null)
  p.hackathonSighting.findUnique.mockResolvedValue(null)
  p.hackathon.findUnique.mockResolvedValue(null)
  p.hackathon.create.mockResolvedValue({ id: 'h1' })
})

describe('callTextUnits', () => {
  it('splits a summary into lines and adds action item texts, dropping tiny ones', () => {
    const units = callTextUnits('- We discussed the upcoming hackathon season.\n\nok\n* Budget review done.', [{ text: 'Find a team for the Sample Chain hackathon' }, { text: 'x' }, { nope: true }])
    expect(units).toEqual(['We discussed the upcoming hackathon season.', 'Budget review done.', 'Find a team for the Sample Chain hackathon'])
  })
})

describe('runCallsSource', () => {
  it('reads only published calls from the last 7 days and never the transcript', async () => {
    p.callRecording.findMany.mockResolvedValue([])
    await runCallsSource(ctx())
    const args = p.callRecording.findMany.mock.calls[0][0]
    expect(args.where.publishedAt).toEqual({ not: null })
    expect(args.where.status).toBe('PUBLISHED')
    expect(args.select.transcript).toBeUndefined()
    expect(Object.keys(args.select).sort()).toEqual(['actionItems', 'id', 'summary'])
  })

  it('queues a spoken mention without a link as a needs-link candidate and marks the call read', async () => {
    p.callRecording.findMany.mockResolvedValue([{ id: 'rec1', summary: 'A member suggested we track the Sample Chain hackathon next month.', actionItems: [] }])
    const extract = vi.fn(async () => ({ title: 'Sample Chain hackathon', url: '', kind: 'HACKATHON' as const }))
    const r = await runCallsSource(ctx({ extract: extract as never }))
    expect(r.queued).toBe(1)
    expect(p.hackathon.create.mock.calls[0][0].data.urlKey).toBe('needs-link:CALL:call:rec1:0')
    expect(p.hackathonSourceState.upsert.mock.calls.at(-1)![0].where.key).toBe('call:rec1')
  })

  it('skips a call that was already read', async () => {
    p.callRecording.findMany.mockResolvedValue([{ id: 'rec1', summary: 'Track the Sample Chain hackathon.', actionItems: [] }])
    p.hackathonSourceState.findUnique.mockResolvedValue({ key: 'call:rec1' })
    const extract = vi.fn()
    await runCallsSource(ctx({ extract: extract as never }))
    expect(extract).not.toHaveBeenCalled()
  })
})
