// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/app/lib/db')

import { prisma } from '@/app/lib/db'
import { recordCandidate } from './ingest'
import type { CandidateFields, SightingInput } from './types'

const fields: CandidateFields = { title: 'Example Agent Arena', url: 'https://dorahacks.io/hackathon/example-agent-arena', kind: 'HACKATHON', confidence: 'high', tags: ['ai'] }
const sighting: SightingInput = { source: 'TELEGRAM', sourceRef: 'tg:examplewire/102', excerpt: 'Build onchain agents', byDiscordId: null }
const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>

beforeEach(() => {
  vi.clearAllMocks()
  p.hackathonSighting.findUnique.mockResolvedValue(null)
  p.hackathon.findUnique.mockResolvedValue(null)
  p.hackathon.create.mockResolvedValue({ id: 'h1' })
})

describe('recordCandidate and failure markers', () => {
  it('a marker that only counted model failures is replaced by the real sighting when the post finally works', async () => {
    p.hackathonSighting.findUnique.mockResolvedValue({ id: 'marker', extracted: { errors: 2 } })
    expect((await recordCandidate(fields, sighting)).outcome).toBe('created')
    expect(p.hackathonSighting.delete).toHaveBeenCalledWith({ where: { id: 'marker' } })
  })

  it('a given-up marker still counts as seen', async () => {
    p.hackathonSighting.findUnique.mockResolvedValue({ id: 'm', extracted: { errors: 3, noHackathon: true } })
    expect((await recordCandidate(fields, sighting)).outcome).toBe('duplicate_sighting')
    expect(p.hackathonSighting.delete).not.toHaveBeenCalled()
  })
})

describe('recordCandidate', () => {
  it('creates a CANDIDATE with its sighting and an audit event', async () => {
    const r = await recordCandidate(fields, sighting)
    expect(r).toEqual({ outcome: 'created', hackathonId: 'h1' })
    const data = p.hackathon.create.mock.calls[0][0].data
    expect(data).toMatchObject({ urlKey: 'dorahacks.io/hackathon/example-agent-arena', kind: 'HACKATHON', aiConfidence: 'high' })
    expect(data.status).toBeUndefined() // defaults to CANDIDATE in the schema
    expect(data.sightings.create[0]).toMatchObject({ source: 'TELEGRAM', sourceRef: 'tg:examplewire/102' })
    expect(p.hackathonEvent.create.mock.calls[0][0].data).toMatchObject({ hackathonId: 'h1', kind: 'candidate' })
  })

  it('is idempotent on (source, sourceRef)', async () => {
    p.hackathonSighting.findUnique.mockResolvedValue({ id: 's1' })
    expect(await recordCandidate(fields, sighting)).toEqual({ outcome: 'duplicate_sighting' })
    expect(p.hackathon.create).not.toHaveBeenCalled()
  })

  it('a known link only attaches evidence and never changes the decision', async () => {
    p.hackathon.findUnique.mockResolvedValue({ id: 'h9', status: 'APPROVED', mergedIntoId: null })
    expect(await recordCandidate(fields, sighting)).toEqual({ outcome: 'attached', hackathonId: 'h9' })
    expect(p.hackathon.create).not.toHaveBeenCalled()
    expect(p.hackathon.update).not.toHaveBeenCalled()
    expect(p.hackathon.updateMany).not.toHaveBeenCalled()
    expect(p.hackathonSighting.create.mock.calls[0][0].data).toMatchObject({ hackathonId: 'h9' })
  })

  it('a rejected hackathon is not re-queued', async () => {
    p.hackathon.findUnique.mockResolvedValue({ id: 'h8', status: 'REJECTED', mergedIntoId: null })
    expect((await recordCandidate(fields, sighting)).outcome).toBe('attached')
    expect(p.hackathon.create).not.toHaveBeenCalled()
  })

  it('follows a merge to the surviving row', async () => {
    p.hackathon.findUnique.mockImplementation(async ({ where }: { where: { urlKey?: string; id?: string } }) =>
      where.urlKey ? { id: 'dupe', status: 'REJECTED', mergedIntoId: 'keep' } : where.id === 'dupe' ? { mergedIntoId: 'keep' } : { mergedIntoId: null })
    expect(await recordCandidate(fields, sighting)).toEqual({ outcome: 'attached', hackathonId: 'keep' })
  })

  it('a link-less mention gets a needs-link key unique to its sighting', async () => {
    await recordCandidate({ ...fields, url: '' }, { ...sighting, source: 'CALL', sourceRef: 'call:r1:2' })
    const data = p.hackathon.create.mock.calls[0][0].data
    expect(data.url).toBe('')
    expect(data.urlKey).toBe('needs-link:CALL:call:r1:2')
  })

  it('skips a candidate whose link is not an https address', async () => {
    expect(await recordCandidate({ ...fields, url: 'http://example.com/x' }, sighting)).toEqual({ outcome: 'skipped' })
  })

  it('a race on the unique key becomes evidence, not an error', async () => {
    p.hackathon.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }))
    p.hackathon.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'h2' })
    expect(await recordCandidate(fields, sighting)).toEqual({ outcome: 'attached', hackathonId: 'h2' })
  })

  it('a dry run writes nothing', async () => {
    expect(await recordCandidate(fields, sighting, { dryRun: true })).toEqual({ outcome: 'would_create' })
    expect(p.hackathon.create).not.toHaveBeenCalled()
    expect(p.hackathonSighting.create).not.toHaveBeenCalled()
    expect(p.hackathonEvent.create).not.toHaveBeenCalled()
  })
})
