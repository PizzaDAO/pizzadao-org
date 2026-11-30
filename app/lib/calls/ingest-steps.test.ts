// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { runIngestSummarySteps, type IngestStepDeps } from './ingest-steps'

function deps(o: { v2?: 'off' | 'written' | 'kept' | 'skipped'; costs?: Partial<Record<'summary' | 'extract' | 'followUps' | 'proposals', number>>; ok?: boolean } = {}) {
  let t = 0
  const log: string[] = []
  const step = (name: keyof NonNullable<typeof o.costs>, value?: unknown) => async () => {
    log.push(name)
    t += o.costs?.[name] ?? 0
    return value
  }
  const d: IngestStepDeps = {
    summarize: step('summary', o.ok ?? true) as () => Promise<boolean>,
    extract: (async () => (await step('extract')(), o.v2 ?? 'off')) as IngestStepDeps['extract'],
    followUps: step('followUps'),
    proposals: step('proposals'),
    now: () => t,
  }
  return { d, log }
}

describe('ingest steps order', () => {
  it('the action items come right after the summary, before anything that stores action keys', async () => {
    const { d, log } = deps({ v2: 'written' })
    await runIngestSummarySteps(d)
    expect(log).toEqual(['summary', 'extract', 'followUps', 'proposals'])
  })

  it('with v2 off every step runs as before, whatever the clock says', async () => {
    const { d, log } = deps({ v2: 'off', costs: { summary: 200_000, followUps: 80_000 } })
    await runIngestSummarySteps(d)
    expect(log).toEqual(['summary', 'extract', 'followUps', 'proposals'])
  })

  it('with v2 on and too little time left, follow-ups and proposals are left to their cron', async () => {
    const { d, log } = deps({ v2: 'written', costs: { summary: 100_000, extract: 120_000 } })
    const r = await runIngestSummarySteps(d)
    expect(log).toEqual(['summary', 'extract'])
    expect(r.ran).toEqual(['summary', 'extract'])
  })

  it('with v2 on, a step that still fits runs and the next one that does not is skipped', async () => {
    const { d, log } = deps({ v2: 'written', costs: { summary: 20_000, extract: 60_000, followUps: 120_000 } })
    await runIngestSummarySteps(d)
    expect(log).toEqual(['summary', 'extract', 'followUps'])
  })

  it('a failed summary runs nothing else', async () => {
    const { d, log } = deps({ ok: false })
    await runIngestSummarySteps(d)
    expect(log).toEqual(['summary'])
  })
})
