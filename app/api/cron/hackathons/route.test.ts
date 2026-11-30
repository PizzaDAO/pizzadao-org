// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const run = vi.hoisted(() => vi.fn())
vi.mock('@/app/lib/hackathons/sources/run', () => ({ runHackathonSources: run }))

import { GET } from './route'

const req = (auth?: string) => new NextRequest('http://localhost/api/cron/hackathons', { headers: auth ? { authorization: auth } : {} })

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = 'secret'
  run.mockResolvedValue([{ key: 'devfolio', ok: true, seen: 1, matched: 1, queued: 1, attached: 0, skipped: 0 }])
})

describe('GET /api/cron/hackathons', () => {
  it('needs the cron secret', async () => {
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req('Bearer wrong'))).status).toBe(401)
    expect(run).not.toHaveBeenCalled()
  })

  it('runs the sources and returns their results', async () => {
    const res = await GET(req('Bearer secret'))
    expect(res.status).toBe(200)
    expect((await res.json()).results[0].key).toBe('devfolio')
  })

  it('a crash is a 500 without details', async () => {
    run.mockRejectedValue(new Error('secret db detail'))
    const res = await GET(req('Bearer secret'))
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain('secret db detail')
  })
})
