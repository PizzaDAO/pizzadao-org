/**
 * Start and control a spoken call-updates run (plans/metalhead-reads-updates.md).
 *
 * startUpdates: gate (switch, hidden session, preview) -> cap (3 runs per call) -> build the script
 * (private post filter, redactions) -> claim a CallUpdatesRun row -> render the clips (OpenAI, cached
 * in R2) -> hand them to the speaker. Every refusal is a reason string; nothing here throws for an
 * expected failure, and nothing here touches the recording.
 *
 * controlUpdates: pause / resume / skip / stop, followed by one short, non-pinging line in the voice
 * channel chat naming who did it. "Stop" means stop speaking: it never stops the recording.
 *
 * Previews never speak: the speaker is a no-op unless VERCEL_ENV is "production" (see ./speaker.ts),
 * and this module refuses before any text-to-speech call when the speaker is not live.
 */
import { prisma } from '@/app/lib/db'
import { loadSettings, type Settings } from '@/app/lib/settings'
import { resolveToggle } from '@/app/lib/settings/toggles'
import { postDiscordMessage } from '@/app/lib/discord-rest'
import { buildCrewScript, scheduledStartFor } from './sources'
import { renderClips, type ClipUrl, type Voice } from './tts'
import { defaultSpeaker, type Speaker } from './speaker'
import type { ScriptResult } from './script'

/** Non-skipped runs per call session (a replay is a run too). */
export const MAX_RUNS_PER_CALL = 3

export interface CallRef {
  sessionId: string
  eventId: string | null
  crewId: string
  /** The call's voice channel (also where its text chat lives). */
  channelId: string
  startedAt: Date
  hidden: boolean
}

export type StartReason =
  | 'disabled'
  | 'hidden'
  | 'preview'
  | 'cap'
  | 'crew-unknown'
  | 'excluded'
  | 'filter-unreadable'
  | 'empty'
  | 'script-error'
  | 'tts-failed'
  | 'speaker-error'
  | 'busy-elsewhere'
  | string

export interface StartResult {
  status: 'playing' | 'queued' | 'skipped'
  reason?: StartReason
  estSeconds?: number
  sections?: number
}

export interface RunRow {
  id: string
  sessionId: string
  seq: number
  status: string
}

export interface RunStore {
  /**
   * Atomically claim one of the call's run slots (seq 0..maxSlots-1, a unique (sessionId, seq) insert, so
   * concurrent requests cannot exceed the cap). Null when every slot is taken. A run that ends "skipped"
   * gives its slot back (update moves it to a negative seq).
   */
  claim(row: { sessionId: string; eventId: string | null; startsAt: Date; crewId: string; channelId: string; trigger: string; startedBy: string | null }, maxSlots: number): Promise<{ id: string; seq: number } | null>
  update(id: string, data: Record<string, unknown>): Promise<void>
  latest(sessionId: string): Promise<RunRow | null>
}

export interface RunDeps {
  settings: () => Promise<Settings>
  env: Record<string, string | undefined>
  build: (crewId: string, settings: Settings, opts?: { seed?: string }) => Promise<ScriptResult>
  render: (sections: Array<{ label: string; text: string }>, voice: Voice, opts?: { day?: string }) => Promise<{ clips: ClipUrl[] }>
  speaker: Speaker
  store: RunStore
  /** One line in the voice channel's chat. Must not throw. */
  announce: (channelId: string, text: string) => Promise<void>
  /** The call's scheduled start (from its Discord event), when known: the day the pre-render keyed on. */
  eventStart?: (eventId: string) => Promise<Date | null>
  /** A link post (announcement). Must not throw. Optional so older fakes keep working. */
  chatLink?: (channelId: string, text: string) => Promise<void>
}

const isUniqueViolation = (err: unknown) => typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002'

export const prismaRunStore: RunStore = {
  claim: async (row, maxSlots) => {
    for (let seq = 0; seq < maxSlots; seq++) {
      try {
        const r = await prisma.callUpdatesRun.create({ data: { ...row, seq }, select: { id: true } })
        return { id: r.id, seq }
      } catch (err) {
        if (!isUniqueViolation(err)) throw err
      }
    }
    return null
  },
  update: async (id, data) => {
    // A skipped run frees its slot: park it on a random negative seq (unique per session in practice).
    const d = data.status === 'skipped' ? { ...data, seq: -1 - Math.floor(Math.random() * 2_000_000_000) } : data
    await prisma.callUpdatesRun.update({ where: { id }, data: d })
  },
  latest: (sessionId) => prisma.callUpdatesRun.findFirst({ where: { sessionId, status: { not: 'skipped' } }, orderBy: { seq: 'desc' }, select: { id: true, sessionId: true, seq: true, status: true } }),
}

/** A line in the call's voice channel chat (text-in-voice). Never pings; failures are logged only. */
export async function announceInChannel(channelId: string, text: string, env: Record<string, string | undefined> = process.env): Promise<void> {
  const botToken = env.DISCORD_BOT_TOKEN?.trim()
  // Only production talks to Discord channels: previews never speak, in voice or in chat.
  if (!botToken || env.VERCEL_ENV !== 'production') return
  try {
    await postDiscordMessage({ kind: 'bot', channelId, botToken }, { content: text.slice(0, 300), allowed_mentions: { parse: [] }, flags: 4 })
  } catch (err) {
    console.error('[call-updates] announce failed:', err instanceof Error ? err.message : String(err))
  }
}

/** A link post in the call's chat (no length clip: the link must survive). Never pings; failures are logged only. */
export async function postChatLink(channelId: string, text: string, env: Record<string, string | undefined> = process.env): Promise<void> {
  const botToken = env.DISCORD_BOT_TOKEN?.trim()
  if (!botToken || env.VERCEL_ENV !== 'production') return
  try {
    // One attempt: no long retry waits, and a 5xx retry cannot double-post.
    await postDiscordMessage({ kind: 'bot', channelId, botToken }, { content: text, allowed_mentions: { parse: [] } }, { maxAttempts: 1 })
  } catch (err) {
    console.error('[call-updates] chat link failed:', err instanceof Error ? err.message : String(err))
  }
}

/**
 * Like postChatLink, but says whether it landed: 'ok', 'no-token' (not configured) or 'failed'. Previews
 * never post ('preview'). The schedule button reports this to the host instead of claiming success.
 */
export async function postChatLinkChecked(channelId: string, text: string, env: Record<string, string | undefined> = process.env): Promise<'ok' | 'no-token' | 'preview' | 'failed'> {
  const botToken = env.DISCORD_BOT_TOKEN?.trim()
  if (env.VERCEL_ENV !== 'production') return 'preview'
  if (!botToken) return 'no-token'
  try {
    await postDiscordMessage({ kind: 'bot', channelId, botToken }, { content: text, allowed_mentions: { parse: [] } }, { maxAttempts: 1 })
    return 'ok'
  } catch (err) {
    console.error('[call-updates] chat post failed:', err instanceof Error ? err.message : String(err))
    return 'failed'
  }
}

export function defaultRunDeps(env: Record<string, string | undefined> = process.env): RunDeps {
  return {
    settings: loadSettings,
    env,
    build: (crewId, settings, opts) => buildCrewScript(crewId, settings, undefined, opts),
    render: (sections, voice, opts) => renderClips(sections, voice, undefined, opts),
    speaker: defaultSpeaker(env),
    store: prismaRunStore,
    announce: (channelId, text) => announceInChannel(channelId, text, env),
    chatLink: (channelId, text) => postChatLink(channelId, text, env),
    eventStart: scheduledStartFor,
  }
}

export function voiceFrom(settings: Settings): Voice {
  return { voice: settings.get('calls.updatesVoice'), instructions: settings.get('calls.updatesVoiceInstructions') }
}

export function updatesEnabled(settings: Settings, env: Record<string, string | undefined>): boolean {
  return resolveToggle('calls.updatesEnabled', settings, env)
}

/** An event start this close to the call's real start is the same call. */
const EVENT_MATCH_MS = 12 * 3_600_000

/**
 * The date a call is keyed on, for the pre-render, the live play and the preview alike: the scheduled
 * event's start when the call belongs to an event (so a late start across midnight UTC still finds the
 * pre-rendered clips), else the call's own start.
 */
export async function callStartFor(eventId: string | null, startedAt: Date, eventStart?: (eventId: string) => Promise<Date | null>): Promise<Date> {
  if (!eventId || !eventStart) return startedAt
  const s = await eventStart(eventId).catch(() => null)
  return s && Math.abs(s.getTime() - startedAt.getTime()) <= EVENT_MATCH_MS ? s : startedAt
}

/** The UTC day a call's clips and lead-ins are keyed on: the same value the pre-render uses for the scheduled start. */
export const callDay = (startsAt: Date): string => startsAt.toISOString().slice(0, 10)
/** The seed that makes a call's lead-ins (and so its script and clip hashes) the same on every build. */
export const scriptSeed = (crewId: string, startsAt: Date): string => `${crewId}:${callDay(startsAt)}`

/** Build, render and play the updates for a live call. */
export async function startUpdates(call: CallRef, o: { trigger: 'command' | 'auto' | 'voice' | 'button'; startedBy: string | null }, deps: RunDeps = defaultRunDeps()): Promise<StartResult> {
  const skip = (reason: StartReason): StartResult => ({ status: 'skipped', reason })
  const settings = await deps.settings()
  if (!updatesEnabled(settings, deps.env)) return skip('disabled')
  if (call.hidden) return skip('hidden')
  // Previews never speak: refuse before any text-to-speech spend.
  if (!deps.speaker.live) {
    await deps.speaker.play({ channelId: call.channelId, clips: [], pauseMaxMs: 0 }) // logs "preview, not speaking"
    return skip('preview')
  }

  const keyed = await callStartFor(call.eventId, call.startedAt, deps.eventStart)
  const day = callDay(keyed)
  const script = await deps.build(call.crewId, settings, { seed: scriptSeed(call.crewId, keyed) })
  if (script.kind === 'none') return skip(script.reason === 'error' ? 'script-error' : script.reason)

  // Claim a slot before any paid work. The claim is atomic, so concurrent requests cannot exceed the cap.
  const claimed = await deps.store.claim(
    { sessionId: call.sessionId, eventId: call.eventId, startsAt: call.startedAt, crewId: call.crewId, channelId: call.channelId, trigger: o.trigger, startedBy: o.startedBy },
    MAX_RUNS_PER_CALL,
  )
  if (!claimed) return skip('cap')
  const runId = claimed.id
  const finish = async (status: string, reason?: string) => {
    await deps.store.update(runId, { status, reason: reason ?? null, scriptHash: script.hash, sectionCount: script.sections.length, estSeconds: script.estSeconds }).catch(() => undefined)
  }

  let clips: ClipUrl[]
  try {
    clips = (await deps.render(script.sections.map((s) => ({ label: s.key, text: s.lines.join(' ') })), voiceFrom(settings), { day })).clips
  } catch (err) {
    console.error('[call-updates] tts failed:', err instanceof Error ? err.message : String(err))
    await finish('skipped', 'tts-failed')
    return skip('tts-failed')
  }

  try {
    const r = await deps.speaker.play({ channelId: call.channelId, clips, ifBusy: 'queue', pauseMaxMs: settings.get('calls.updatesPauseMaxMinutes') * 60_000 })
    await finish(r.status === 'skipped' ? 'skipped' : r.status, r.reason)
    // Announcement links go to the call's chat once: only on the first run of the call (seq 0, so a
    // replay does not repeat them), only when playback was accepted, and a failed post is silent.
    if (r.status !== 'skipped' && claimed.seq === 0 && deps.chatLink) {
      for (const text of script.sections.flatMap((s) => s.chatPosts ?? [])) {
        await deps.chatLink(call.channelId, text).catch(() => undefined)
      }
    }
    // Log the hash and counts only, never the text.
    console.log(`[call-updates] ${r.status} crew=${call.crewId} hash=${script.hash} sections=${script.sections.length} est=${script.estSeconds}s dropped=${script.dropped.length}`)
    return { status: r.status, ...(r.reason ? { reason: r.reason } : {}), estSeconds: script.estSeconds, sections: script.sections.length }
  } catch (err) {
    console.error('[call-updates] speaker failed:', err instanceof Error ? err.message : String(err))
    await finish('skipped', 'speaker-error')
    return skip('speaker-error')
  }
}

export type ControlAction = 'pause' | 'resume' | 'skip' | 'stop'

export interface ControlResult {
  ok: boolean
  reason?: string
}

const CONTROL_TEXT: Record<ControlAction, (who: string) => string> = {
  pause: (w) => `Updates paused by ${w}.`,
  resume: (w) => `Updates resumed by ${w}.`,
  skip: (w) => `Updates skipped ahead by ${w}.`,
  stop: (w) => `Playback stopped by ${w}.`,
}

const NEXT_STATUS: Record<ControlAction, string> = { pause: 'paused', resume: 'playing', skip: 'playing', stop: 'stopped' }

/** A display name that cannot ping or format: for the one-line notice. */
export const safeName = (s: string) => s.replace(/[@<>*_~`|\\\n\r]/g, '').trim().slice(0, 40) || 'a member'

export async function controlUpdates(action: ControlAction, call: Pick<CallRef, 'sessionId' | 'channelId'>, actor: { discordId: string; displayName: string }, deps: RunDeps = defaultRunDeps()): Promise<ControlResult> {
  const settings = await deps.settings()
  let r: { ok: boolean; reason?: string }
  try {
    switch (action) {
      case 'pause':
        r = await deps.speaker.pause({ channelId: call.channelId, pauseMaxMs: settings.get('calls.updatesPauseMaxMinutes') * 60_000 })
        break
      case 'resume':
        r = await deps.speaker.resume({ channelId: call.channelId })
        break
      case 'skip':
        r = await deps.speaker.skip({ channelId: call.channelId })
        break
      case 'stop':
        r = await deps.speaker.stop({ channelId: call.channelId })
        break
    }
  } catch (err) {
    console.error(`[call-updates] ${action} failed:`, err instanceof Error ? err.message : String(err))
    return { ok: false, reason: 'speaker-error' }
  }
  if (!r.ok) return r
  const latest = await deps.store.latest(call.sessionId).catch(() => null)
  if (latest) await deps.store.update(latest.id, { status: NEXT_STATUS[action], controlledBy: actor.discordId }).catch(() => undefined)
  console.log(`[call-updates] ${action} by ${actor.discordId} session=${call.sessionId}`)
  await deps.announce(call.channelId, CONTROL_TEXT[action](safeName(actor.displayName)))
  return { ok: true }
}
