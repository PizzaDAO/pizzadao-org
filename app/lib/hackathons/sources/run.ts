/**
 * Runs the hackathon sources. Each source is independent: its own switch, its own time budget and its
 * own try/catch, so one failing source never blocks the others. Sources only READ and only create review
 * candidates. Real runs happen only in production (the cron); on a preview the admin "run now" is a dry
 * run that writes nothing.
 */
import { loadSettings } from '@/app/lib/settings'
import { resolveToggle } from '@/app/lib/settings/toggles'
import { summaryModel } from '@/app/lib/calls/summarize'
import { runCallsSource } from './calls'
import { runDevfolioSource } from './devfolio'
import { runDevpostSource } from './devpost'
import { runDiscordSource } from './discord'
import { runEthglobalSource } from './ethglobal'
import { runTelegramChannel } from './telegram-preview'
import type { SourceCtx } from './shared'
import type { SourceResult } from '../types'

export const SOURCE_NAMES = ['discord', 'calls', 'telegram', 'ethglobal', 'devfolio', 'devpost'] as const
export type SourceName = (typeof SOURCE_NAMES)[number]

const SWITCH = {
  discord: 'hackathons.source.discordEnabled',
  calls: 'hackathons.source.callsEnabled',
  telegram: 'hackathons.source.telegramEnabled',
  ethglobal: 'hackathons.source.ethglobalEnabled',
  devfolio: 'hackathons.source.devfolioEnabled',
  devpost: 'hackathons.source.devpostEnabled',
} as const

/** The cron route allows 120 s; this leaves 20 s for startup, the last write and the response. */
export const DEFAULT_BUDGET_MS = 100_000
/** The sources that call the model, and the time one of them needs to be able to make a call. */
const MODEL_SOURCES: ReadonlySet<SourceName> = new Set(['discord', 'calls', 'telegram'])
const MODEL_SOURCE_MIN_MS = 35_000
/** Below this a source is not started at all. */
const MIN_START_MS = 3_000

export interface RunOptions {
  only?: readonly SourceName[]
  /** Admin "run now": run even a source whose switch is off, but only as a dry run. */
  force?: boolean
  dryRun?: boolean
  now?: Date
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  /** Total time budget in ms (a serverless function has 60 s). */
  budgetMs?: number
  extract?: SourceCtx['extract']
}

export async function runHackathonSources(opts: RunOptions = {}): Promise<SourceResult[]> {
  const env = opts.env ?? process.env
  const settings = await loadSettings()
  const production = env.VERCEL_ENV === 'production'
  // Only production writes, and never an admin "run now" (force): anywhere else a run is a dry run.
  const dryRun = opts.dryRun === true || opts.force === true || !production
  const names = (opts.only?.length ? opts.only : SOURCE_NAMES).filter((n) => SOURCE_NAMES.includes(n))
  const started = Date.now()
  const budget = opts.budgetMs ?? DEFAULT_BUDGET_MS
  const results: SourceResult[] = []
  // The structured sources (no model call) go first: they are quick and hand their unused time to the rest.
  const ORDER: SourceName[] = ['devfolio', 'devpost', 'ethglobal', 'discord', 'calls', 'telegram']
  const list = [...names].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)).filter((n) => opts.force || (!settings.readFailed && resolveToggle(SWITCH[n], settings, env)))
  for (const [i, name] of list.entries()) {
    const remaining = budget - (Date.now() - started)
    if (remaining < MIN_START_MS) {
      results.push({ key: name, ok: true, seen: 0, matched: 0, queued: 0, attached: 0, skipped: 0, notes: ['skipped: out of time'] })
      continue
    }
    // A real share of what is left between the sources still to run: the first cannot starve the rest, and time a
    // quick source does not use flows to the later ones. The source's own margins are relative to this deadline.
    // A source that calls the model also needs room for one call (its fetches, a call, the margin): it gets that
    // much when the run has it, or everything that is left when it does not.
    const slice = Math.max(remaining / (list.length - i), MODEL_SOURCES.has(name) ? Math.min(remaining, MODEL_SOURCE_MIN_MS) : 0)
    const ctx: SourceCtx = {
      now: opts.now ?? new Date(),
      dryRun,
      fetchImpl: opts.fetchImpl ?? fetch,
      model: settings.get('hackathons.model').trim() || summaryModel(env as NodeJS.ProcessEnv),
      maxNew: settings.get('hackathons.maxNewCandidatesPerRun'),
      deadline: Date.now() + slice,
      ...(opts.extract ? { extract: opts.extract } : {}),
    }
    try {
      if (name === 'discord') results.push(await runDiscordSource(ctx, settings.get('hackathons.watchChannelIds'), env.DISCORD_BOT_TOKEN, settings.get('hackathons.privateWatchChannelIds')))
      else if (name === 'calls') results.push(await runCallsSource(ctx))
      else if (name === 'ethglobal') results.push(await runEthglobalSource(ctx))
      else if (name === 'devfolio') results.push(await runDevfolioSource(ctx))
      else if (name === 'devpost') results.push(await runDevpostSource(ctx))
      else {
        const feeds = settings.get('hackathons.rssFeeds')
        const channels = settings.get('hackathons.telegramChannels')
        const merged: SourceResult = { key: 'telegram', ok: true, seen: 0, matched: 0, queued: 0, attached: 0, skipped: 0 }
        for (const ch of channels) {
          if (Date.now() > ctx.deadline - 3_000) {
            merged.notes = [...(merged.notes ?? []), `${ch}: skipped, out of time`]
            merged.ok = false
            merged.error = [merged.error, `${ch}: out of time`].filter(Boolean).join('; ')
            continue
          }
          const r = await runTelegramChannel(ctx, ch, feeds)
          merged.seen += r.seen
          merged.matched += r.matched
          merged.queued += r.queued
          merged.attached += r.attached
          merged.skipped += r.skipped
          merged.wouldQueue = [...(merged.wouldQueue ?? []), ...(r.wouldQueue ?? [])]
          merged.notes = [...(merged.notes ?? []), ...(r.notes ?? [])]
          if (!r.ok) {
            merged.ok = false
            merged.error = [merged.error, r.error].filter(Boolean).join('; ')
          }
        }
        results.push(merged)
      }
    } catch (e) {
      // A bug or an outage in one source: report it, carry on with the others.
      results.push({ key: name, ok: false, seen: 0, matched: 0, queued: 0, attached: 0, skipped: 0, error: e instanceof Error ? e.message.slice(0, 200) : 'failed' })
    }
  }
  return results
}
