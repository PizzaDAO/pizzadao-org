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
import { runDiscordSource } from './discord'
import { runEthglobalSource } from './ethglobal'
import { runTelegramChannel } from './telegram-preview'
import type { SourceCtx } from './shared'
import type { SourceResult } from '../types'

export const SOURCE_NAMES = ['discord', 'calls', 'telegram', 'ethglobal', 'devfolio'] as const
export type SourceName = (typeof SOURCE_NAMES)[number]

const SWITCH = {
  discord: 'hackathons.source.discordEnabled',
  calls: 'hackathons.source.callsEnabled',
  telegram: 'hackathons.source.telegramEnabled',
  ethglobal: 'hackathons.source.ethglobalEnabled',
  devfolio: 'hackathons.source.devfolioEnabled',
} as const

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
  const budget = opts.budgetMs ?? 50_000
  const results: SourceResult[] = []
  const list = names.filter((n) => opts.force || (!settings.readFailed && resolveToggle(SWITCH[n], settings, env)))
  for (const [i, name] of list.entries()) {
    const remaining = budget - (Date.now() - started)
    if (remaining < 15_000) {
      results.push({ key: name, ok: true, seen: 0, matched: 0, queued: 0, attached: 0, skipped: 0, notes: ['skipped: out of time'] })
      continue
    }
    // Share what is left evenly between the sources still to run, so the first cannot starve the rest.
    const slice = remaining / (list.length - i)
    const ctx: SourceCtx = {
      now: opts.now ?? new Date(),
      dryRun,
      fetchImpl: opts.fetchImpl ?? fetch,
      model: settings.get('hackathons.model').trim() || summaryModel(env as NodeJS.ProcessEnv),
      maxNew: settings.get('hackathons.maxNewCandidatesPerRun'),
      deadline: Date.now() + Math.max(slice, 20_000),
      ...(opts.extract ? { extract: opts.extract } : {}),
    }
    try {
      if (name === 'discord') results.push(await runDiscordSource(ctx, settings.get('hackathons.watchChannelIds'), env.DISCORD_BOT_TOKEN))
      else if (name === 'calls') results.push(await runCallsSource(ctx))
      else if (name === 'ethglobal') results.push(await runEthglobalSource(ctx))
      else if (name === 'devfolio') results.push(await runDevfolioSource(ctx))
      else {
        const feeds = settings.get('hackathons.rssFeeds')
        const channels = settings.get('hackathons.telegramChannels')
        const merged: SourceResult = { key: 'telegram', ok: true, seen: 0, matched: 0, queued: 0, attached: 0, skipped: 0 }
        for (const ch of channels) {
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
