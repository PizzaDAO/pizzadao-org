/**
 * What runs after an ingested call is summarized, in order (the 300 s function is shared):
 *   1. the summary
 *   2. the two-pass action items (calls.actionExtractEnabled), right after the summary
 *   3. follow-up drafts (90 s) and task proposals (90 s)
 *
 * The action items come BEFORE anything that stores action keys: follow-ups and proposals point at an
 * item's key, and the two-pass extraction re-keys the items. When v2 ran and too little time is left for a
 * later step, that step is left to its existing cron sweep (it retries by itself); with v2 off every step
 * runs exactly as before.
 */
export interface IngestStepDeps {
  summarize: () => Promise<boolean>
  extract: (budgetMs: number) => Promise<'off' | 'written' | 'kept' | 'skipped'>
  followUps: (budgetMs: number) => Promise<unknown>
  proposals: (budgetMs: number) => Promise<unknown>
  now?: () => number
}

export const INGEST_FUNCTION_MS = 285_000
const STEP_MS = 90_000

export async function runIngestSummarySteps(deps: IngestStepDeps): Promise<{ ran: string[] }> {
  const now = deps.now ?? Date.now
  const began = now()
  const left = () => INGEST_FUNCTION_MS - (now() - began)
  const ran: string[] = ['summary']
  const ok = await deps.summarize()
  if (!ok) return { ran }
  const v2 = await deps.extract(left())
  if (v2 !== 'off') ran.push('extract')
  // With v2 off the steps keep their fixed 90 s each, unconditionally (the previous behavior).
  const fits = () => v2 === 'off' || left() >= STEP_MS
  if (fits()) {
    ran.push('followups')
    await deps.followUps(STEP_MS)
  }
  if (fits()) {
    ran.push('proposals')
    await deps.proposals(STEP_MS)
  }
  return { ran }
}
