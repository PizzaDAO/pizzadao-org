/**
 * Get the spoken updates ready before the call (plans/garlic-48812.md, phase 4). Shortly before a crew
 * call the cron builds the crew's script (same filter and privacy rules, same seed as the live run) and
 * renders its clips into the call's day folder. The "play updates" button then finds every clip cached.
 *
 * The script is rebuilt when the button is pressed, so a redaction, a filter change or a newly
 * published call since this ran is respected: only a section whose text changed is synthesized again.
 * Idempotent without a table: a clip that exists is not rendered again. Production only (previews never
 * spend text-to-speech money). Logs the hash and counts, never the text.
 */
import { loadSettings, type Settings } from '@/app/lib/settings'
import { resolveToggle } from '@/app/lib/settings/toggles'
import { fetchUpcomingEvents, type ScheduledEvent } from '@/app/lib/call-agenda/run'
import { getCrewMappings } from '@/app/lib/crew-mappings'
import { resolveCrewForEvent } from '@/app/lib/calls/crew-map'
import { buildCrewScript } from './sources'
import { inspectClips, renderClips, type ClipUrl, type Voice } from './tts'
import { callDay, scriptSeed, updatesEnabled, voiceFrom } from './run'
import type { ScriptResult } from './script'

/** Crews RENDERED per cron run (the route has a 60 s budget); the next run picks up the rest. Crews already cached cost nothing and do not count. */
export const MAX_PREP_PER_RUN = 2

export interface PrepDeps {
  settings: () => Promise<Settings>
  env: Record<string, string | undefined>
  now: () => Date
  events: (now: Date, horizonMs: number) => Promise<ScheduledEvent[]>
  resolveCrew: (event: ScheduledEvent) => Promise<string | null>
  build: (crewId: string, settings: Settings, opts: { seed: string }) => Promise<ScriptResult>
  /** How many of the clips already exist (never synthesizes). */
  inspect: (sections: Array<{ label: string; text: string }>, voice: Voice, opts: { day: string }) => Promise<{ ready: number; total: number }>
  render: (sections: Array<{ label: string; text: string }>, voice: Voice, opts: { day: string }) => Promise<{ clips: ClipUrl[]; generated: number; cached: number }>
}

export type PrepOutcome =
  | { status: 'prepared'; crewId: string; hash: string; sections: number; generated: number; cached: number }
  | { status: 'skipped'; crewId: string; reason: string }
  | { status: 'failed'; crewId: string }

export interface PrepResult {
  status: 'disabled' | 'preview' | 'ran'
  outcomes: PrepOutcome[]
}

export function defaultPrepDeps(env: Record<string, string | undefined> = process.env): PrepDeps {
  return {
    settings: loadSettings,
    env,
    now: () => new Date(),
    events: (now, horizonMs) => fetchUpcomingEvents({ now, horizonMs }),
    resolveCrew: async (e) => {
      const { crews } = await getCrewMappings()
      return resolveCrewForEvent(crews.map((c) => ({ id: c.id, label: c.label, event: c.event })), { eventId: e.id, eventName: e.name })?.crewId ?? null
    },
    build: (crewId, settings, opts) => buildCrewScript(crewId, settings, undefined, opts),
    inspect: (sections, voice, opts) => inspectClips(sections, voice, undefined, opts),
    render: (sections, voice, opts) => renderClips(sections, voice, undefined, opts),
  }
}

export async function prepareUpcomingUpdates(deps: PrepDeps = defaultPrepDeps()): Promise<PrepResult> {
  const settings = await deps.settings()
  if (!resolveToggle('calls.updatesPrepEnabled', settings, deps.env) || !updatesEnabled(settings, deps.env)) return { status: 'disabled', outcomes: [] }
  // Previews share the database but must never spend text-to-speech money.
  if (deps.env.VERCEL_ENV !== 'production') return { status: 'preview', outcomes: [] }

  const now = deps.now()
  const lead = settings.get('calls.updatesPrepLeadMinutes') * 60_000
  const events = await deps.events(now, lead)
  const outcomes: PrepOutcome[] = []
  const seen = new Set<string>()
  let renders = 0
  for (const ev of events) {
    // Only renders count against the per-run cap: crews already prepared are skipped for free.
    if (renders >= MAX_PREP_PER_RUN) break
    let crewId = ''
    try {
      crewId = (await deps.resolveCrew(ev)) ?? ''
      if (!crewId) continue
      if (seen.has(crewId)) continue
      seen.add(crewId)
      const script = await deps.build(crewId, settings, { seed: scriptSeed(crewId, ev.startsAt) })
      if (script.kind === 'none') {
        outcomes.push({ status: 'skipped', crewId, reason: script.reason })
        continue
      }
      const sections = script.sections.map((s) => ({ label: s.key, text: s.lines.join(' ') }))
      const day = callDay(ev.startsAt)
      const have = await deps.inspect(sections, voiceFrom(settings), { day }).catch(() => null)
      if (have && have.total > 0 && have.ready === have.total) {
        outcomes.push({ status: 'skipped', crewId, reason: 'cached' })
        continue
      }
      renders++
      const r = await deps.render(sections, voiceFrom(settings), { day })
      console.log(`[call-updates] prepared crew=${crewId} hash=${script.hash} sections=${script.sections.length} generated=${r.generated} cached=${r.cached}`)
      outcomes.push({ status: 'prepared', crewId, hash: script.hash, sections: script.sections.length, generated: r.generated, cached: r.cached })
    } catch (err) {
      // One crew's failure (text to speech, storage) must not stop the next; the next run retries.
      console.error('[call-updates] prepare failed', crewId, err instanceof Error ? err.message : String(err))
      if (crewId) outcomes.push({ status: 'failed', crewId })
    }
  }
  return { status: 'ran', outcomes }
}
