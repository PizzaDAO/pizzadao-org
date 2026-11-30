/**
 * Orchestrates one recording at a time:
 *   join -> nickname -> consent notice -> start capturing -> stop (any stop
 *   condition) -> restore nickname -> queue finalize (ffmpeg mix, R2 upload, ingest).
 *
 * Indicator rule: no audio is subscribed to until the nickname or the notice is
 * visible; if neither can be shown the session is deleted without capturing.
 * Event serialization is the caller's job (index.ts passes `serial`).
 */
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { Client, Guild, Message, PartialMessage, VoiceBasedChannel, VoiceState } from 'discord.js'
import { VoiceCapture } from './capture.js'
import { CallLimits } from './call-limits.js'
import { eventCapMinutes, maxMinutesFor, type Config } from './config.js'
import { callDisplayName, lateJoinWelcome, mentionedIds, MAX_WELCOME_MENTIONS, startNotice, welcomeBatch, welcomeOpening } from './consent.js'
import {
  decideWindowAction,
  type HandoffInput,
  eventKey,
  EventStatus,
  eventsInWindow,
  isFailureStop,
  RECOVERY_MS,
  NO_SHOW_GRACE_MS,
  StartBackoff,
  type EventInfo,
} from './event-lifecycle.js'
import { clearStarting, finalizeSession, markStarting, pendingSessions, writeSessionMeta, type FinalizeDeps } from './finalize.js'
import { appendRecord, MAX_CHAT_TEXT } from './manifest.js'
import { EndSongMarker, isEndSongStop, postPlayCrew } from './end-song.js'
import { matchesStartBand, postPlayBand, START_BAND_LATE_EXTRA_MINUTES } from './start-band.js'
import { SlotMemory } from './slots.js'
import { allowedChannels, recordableEvents } from './channels.js'
import { NicknameManager } from './nickname.js'
import { StopTracker, type StopReason } from './stop-conditions.js'
import { REMOTE_CONFIG_OFF, REMOTE_CONFIG_START_WAIT_MS, type RemoteConfig, type RemoteConfigClient } from './remote-config.js'
import type { SessionMeta } from './types.js'
import { LiveItems, postLive, type LiveRequest } from './live-items.js'
import { PlayOutListener, postPlayOut, type PlayOutAnswer } from './play-out.js'
import { LiveStatePusher, postLiveState, type LiveStateBody, type PostReply, type PostResult } from './live-state.js'
import { AfterRecordingTracker, liveContinuesAfter, occurrenceLive, occurrenceState, type AfterRecordingEnd } from './after-recording.js'

const TICK_MS = 10_000
const REMINDER_AFTER_MS = 5 * 60_000

interface WelcomeState {
  cfg: RemoteConfig['welcome']
  callName: string
  channel: VoiceBasedChannel | null
  queue: string[]
  timer: NodeJS.Timeout | null
}

interface EndSongState {
  minHumans: number
  /** The crew name pizza-radio's /play-crew expects. */
  crew: string
  /** When the call is scheduled to end (event end, else start + the crew's call length); null: only stop reasons fire. */
  endMs: number | null
  fired: boolean
}

interface ActiveSession {
  meta: SessionMeta
  dir: string
  guild: Guild
  capture: VoiceCapture
  tracker: StopTracker
  tick: NodeJS.Timeout
  reminded: Set<string>
  /** Batched welcomes (settings snapshot at session start); null: the old late-joiner welcome applies. */
  welcome: WelcomeState | null
  /** End-of-call song (settings snapshot at session start); null: off. */
  endSong: EndSongState | null
  /** Waiting for the scheduled start to play the house band (cancelled on stop). */
  bandTimer: NodeJS.Timeout | null
  /** The voice channel this session records (presence, welcomes, stop detection and radio all use it). */
  channelId: string
  stopping: boolean
  /** Scheduled start of the event being recorded (forward-only switching). */
  eventStartMs: number | null
  /** eventKey of the event being recorded (back-off bookkeeping). */
  key: string
  /** Voice-channel members already written to the manifest as present. */
  present: Set<string>
  /** Sorted member ids of the last presence record written ('' before the first). */
  presenceKey: string | null
  /** Humans in the channel when the session began (the old call's people). */
  startPresent: Set<string>
  /** Event a due switch is being held back for (stays eligible until it switches or the cap passes). */
  deferTarget: string | null
  /** Live action items (settings snapshot at session start); null: off for this call. */
  live: LiveItems | null
  /** Spoken play-out command (settings snapshot at session start); null: off. */
  playOut: PlayOutListener | null
  /** Heartbeat for the app's live call view (settings snapshot at session start); null: off. */
  liveState: LiveStatePusher | null
  /** Discord has listed this occurrence as scheduled or active during the session (event-end detection). */
  eventSeenLive: boolean
}

/**
 * The live view of a call whose recording stopped while the call goes on (see after-recording.ts). No voice
 * connection, no capture: presence comes from the gateway's voice states.
 */
interface AfterRecording {
  sessionId: string
  eventId: string | null
  /** Scheduled start of the occurrence that was recorded. */
  eventStartMs: number | null
  key: string
  channelId: string
  guild: Guild
  liveState: LiveStatePusher
  tracker: AfterRecordingTracker
  /** The recording's end-of-call song, still due at the scheduled end or when the event ends. */
  endSong: EndSongState | null
  eventSeenLive: boolean
  tick: NodeJS.Timeout
}

export class CallRecorder {
  private current: ActiveSession | null = null
  /** Live views that outlast their recording, by voice channel. */
  private readonly after = new Map<string, AfterRecording>()
  private starting: Promise<void> | null = null
  private shuttingDown = false
  private queue: Promise<unknown> = Promise.resolve()
  private readonly queued = new Set<string>()
  private readonly botCache = new Map<string, boolean>()
  private readonly backoff = new StartBackoff()
  private readonly deferLogged = new Set<string>()
  private readonly slots: SlotMemory
  private readonly limits: CallLimits
  private readonly endSongMarker: EndSongMarker
  private readonly startBandMarker: EndSongMarker
  private warnedNoRadio = false
  private readonly overlapLogged = new Set<string>()
  private warnedNoRadioBand = false
  private retryTimer: NodeJS.Timeout | null = null
  /** Sessions finalized but not yet uploaded (shown on /health). */
  pendingCount = 0

  constructor(
    private readonly client: Client,
    private readonly cfg: Config,
    private readonly nick: NicknameManager,
    private readonly finalizeDeps: FinalizeDeps,
    private readonly log: (msg: string) => void,
    /** Runs a job on the event chain (index.ts); default runs it right away. */
    private readonly serial: (fn: () => Promise<void>) => void = (fn) => void fn(),
    /** Admin settings from the app (all-off until fetched); optional so tests and the spike run without it. */
    private readonly remote: RemoteConfigClient | null = null,
    /** Live action items request (tests inject it); default POSTs to the app. */
    private readonly livePost: ((body: LiveRequest) => Promise<string[]>) | null = null,
    /** Live-state heartbeat (tests inject it); default POSTs to the app. */
    private readonly liveStatePost: ((body: LiveStateBody) => Promise<PostResult | PostReply>) | null = null,
    /** Play-out command check (tests inject it); default POSTs to the app. True = the command was given. */
    private readonly playOutCheck: ((body: LiveRequest) => Promise<PlayOutAnswer | null>) | null = null,
  ) {
    this.slots = new SlotMemory(path.join(cfg.dataDir, 'slots.json'), (ch) => ch !== null && this.allowedNow().has(ch), log)
    this.limits = new CallLimits(path.join(cfg.dataDir, 'call-limits.json'), log)
    this.endSongMarker = new EndSongMarker(path.join(cfg.dataDir, 'end-song.json'), log)
    this.startBandMarker = new EndSongMarker(path.join(cfg.dataDir, 'start-band.json'), log)
  }

  private eventLimitMs(eventName: string): number {
    return maxMinutesFor(this.cfg, eventName) * 60_000
  }

  /** Channels that may be recorded right now: the default one plus the admin allowlist. */
  private allowedNow(): Set<string> {
    return allowedChannels((this.remote?.get() ?? REMOTE_CONFIG_OFF).voiceChannels, this.cfg.callChannelId)
  }

  /** True for a channel the recorder cares about: a recordable one, or the one it is recording now. */
  isWatchedChannel(channelId: string | null): boolean {
    return channelId !== null && (this.allowedNow().has(channelId) || this.current?.channelId === channelId || this.after.has(channelId))
  }

  /** Calls whose live view outlasts the recording (shown on /health). */
  liveAfterRecording(): { sessionId: string; channelId: string }[] {
    return [...this.after.values()].map((a) => ({ sessionId: a.sessionId, channelId: a.channelId }))
  }

  get currentEventId(): string | null {
    return this.current?.meta.eventId ?? null
  }

  status() {
    const c = this.current
    return c
      ? {
          sessionId: c.meta.sessionId,
          eventName: c.meta.eventName,
          startedAt: new Date(c.meta.startedAtMs).toISOString(),
          speakersWritten: c.capture.stats.size,
          speakingNow: c.capture.speakingNow.length,
          decryptFailures: c.capture.decryptFailures,
          rejoins: c.capture.rejoins,
        }
      : null
  }

  // ---- events ----------------------------------------------------------

  /**
   * Schedule-window trigger: humans are in the call channel and an event's window covers now,
   * whatever its status. Called from voice-state changes, a periodic check and boot.
   */
  async checkSchedule(liveEvents: EventInfo[]): Promise<void> {
    // Remember every occurrence we see: Discord auto-ends an empty ACTIVE event and a recurring one
    // then jumps to next week, so the live list alone forgets today's slot.
    // The call being recorded keeps its slot even if its event was rescheduled mid-call.
    const keep = new Set(this.current ? [this.current.key] : [])
    // Every event gets its channel (its own, else the crew mapping); events in channels that may not be
    // recorded drop out here, so nothing below can start a recording in an unexpected channel.
    const vc = (this.remote?.get() ?? REMOTE_CONFIG_OFF).voiceChannels
    const recordable = (list: EventInfo[]) => recordableEvents(list, vc, this.cfg.callChannelId)
    const live = recordable(liveEvents)
    this.slots.observe(live, Date.now(), keep)
    const allEvents = recordable(this.slots.merge(live, keep))
    if (this.shuttingDown) return
    await this.observeEvents(liveEvents)
    if (this.starting) return
    if (this.current?.stopping) return
    const cur0 = this.current
    // The session's channel was taken off the allowlist mid-call: stop recording it.
    if (cur0 && !this.allowedNow().has(cur0.channelId)) {
      this.log(`channel of ${cur0.meta.sessionId} is no longer recordable; stopping`)
      await this.stop('channel-disallowed')
      return
    }
    const nowMs = Date.now()
    const maxCallMs = this.cfg.maxCallMinutes * 60_000
    const blocked = (e: EventInfo) => this.limits.blocks(e, nowMs)
    // One recording at a time. While one runs, only its channel is considered (a later call in the same
    // channel can still take over). Idle, the busy recordable channels compete: the default channel's call
    // first (a restart mid-call must resume the main call), else the channel with the most people, else the
    // earliest scheduled.
    const counts = new Map<string, number>()
    let events: EventInfo[]
    let channelId: string | undefined
    let humans: number
    let guild: Guild
    try {
      guild = await this.client.guilds.fetch(this.cfg.guildId)
      if (cur0) {
        channelId = cur0.channelId
        counts.set(channelId, await this.humanCount(guild, channelId))
        events = allEvents.filter((e) => e.channelId === channelId)
        humans = counts.get(channelId) ?? 0
      } else {
        for (const ch of new Set([this.cfg.callChannelId, ...allEvents.map((e) => e.channelId as string)])) counts.set(ch, await this.humanCount(guild, ch))
        const cands: { ch: string; n: number; first: number }[] = []
        for (const [ch, n] of counts) {
          if (n <= 0) continue
          const inWin = eventsInWindow(allEvents.filter((e) => e.channelId === ch), { maxCallMs, nowMs, blocked })
          if (inWin.length) cands.push({ ch, n, first: Math.min(...inWin.map((e) => e.scheduledStartMs ?? Infinity)) })
        }
        const isDef = (ch: string) => (ch === this.cfg.callChannelId ? 1 : 0)
        cands.sort((a, b) => isDef(b.ch) - isDef(a.ch) || b.n - a.n || a.first - b.first)
        channelId = cands[0]?.ch
        events = channelId ? allEvents.filter((e) => e.channelId === channelId) : []
        humans = cands[0]?.n ?? 0
      }
    } catch (err) {
      this.log(`schedule check failed: ${err instanceof Error ? err.message : String(err)}`)
      return
    }
    for (const [ch, n] of counts) if (n === 0) this.limits.noteChannelEmpty(nowMs, ch)
    const opts = { callChannelId: channelId, maxCallMs, nowMs, blocked }
    // Back-off bookkeeping: a session that ran long enough recovered; closed windows are forgotten.
    const cur = this.current
    if (cur && opts.nowMs - cur.meta.startedAtMs >= RECOVERY_MS) this.backoff.clear(cur.key)
    const windowKeys = new Set(eventsInWindow(allEvents, { maxCallMs, nowMs, blocked }).map(eventKey))
    this.backoff.prune(new Set([...windowKeys, ...(cur ? [cur.key] : [])]))
    for (const k of this.overlapLogged) if (!windowKeys.has(k)) this.overlapLogged.delete(k)
    const deferMaxMs = (this.remote?.get() ?? REMOTE_CONFIG_OFF).supersedeMaxDeferMinutes * 60_000
    let handoff: HandoffInput | undefined
    if (cur && deferMaxMs > 0 && humans > 0) {
      try {
        const guild = await this.client.guilds.fetch(this.cfg.guildId)
        handoff = {
          deferMaxMs,
          presentIds: await this.humanIds(guild, cur.channelId),
          lastSpokeMs: cur.capture.lastSpokeByUser(nowMs),
          firstSpokeMs: cur.capture.firstSpokeByUser(nowMs),
          startPresentIds: cur.startPresent,
          pendingTargetId: cur.deferTarget,
          liveEvents,
        }
      } catch {
        handoff = undefined // cannot tell who is here: behave as before
      }
    }
    const action = decideWindowAction({
      ...opts,
      currentEventId: this.currentEventId,
      currentStartMs: this.current?.eventStartMs ?? null,
      humans,
      events,
      handoff,
    })
    if (cur && handoff) {
      const due = action.type === 'ignore' ? action.deferredTo : undefined
      cur.deferTarget = due ? due.id : null
      // Log once per occurrence when a due switch is being held back.
      if (due && !this.deferLogged.has(eventKey(due))) {
        this.deferLogged.add(eventKey(due))
        this.log(`deferring switch to "${due.name}" (${due.id}): the current call still has people talking (up to ${this.remote?.get().supersedeMaxDeferMinutes} min)`)
      }
    }
    await this.noteOverlap(guild, allEvents, counts, cur?.channelId ?? channelId, cur?.meta.eventId ?? (action.type === 'start' ? action.event.id : null), nowMs)
    if ((action.type === 'start' || action.type === 'switch') && !this.backoff.allows(eventKey(action.event), Date.now())) return
    if (action.type === 'start' || action.type === 'switch') {
      const k = eventKey(action.event)
      const live = liveEvents.some(
        (e) => eventKey(e) === k && (e.status === EventStatus.Scheduled || e.status === EventStatus.Active),
      )
      if (!live) this.log(`slot from memory: "${action.event.name}" (${k})`)
    }
    if (action.type === 'start') {
      this.log(`humans present in the window of "${action.event.name}" (${action.event.id}); starting`)
      await this.start(action.event)
    } else if (action.type === 'switch') {
      this.log(`next event "${action.event.name}" (${action.event.id}) is starting; switching`)
      await this.stop(action.reason)
      await this.start(action.event)
    }
  }

  /**
   * Calls overlap in different channels: only one recording runs at a time, so the running call (or, idle,
   * the one chosen) keeps the recorder and a call in another channel inside its window is skipped. Logged
   * once per occurrence, and only for calls that would otherwise start (people in their channel, not backed
   * off). The skipped call starts later only if the recorder is free while its window is open.
   */
  private async noteOverlap(
    guild: Guild,
    events: EventInfo[],
    counts: Map<string, number>,
    keepChannel: string | undefined,
    keepId: string | null,
    nowMs: number,
  ): Promise<void> {
    if (!keepChannel) return
    const opts = { maxCallMs: this.cfg.maxCallMinutes * 60_000, nowMs, blocked: (e: EventInfo) => this.limits.blocks(e, nowMs) }
    for (const e of eventsInWindow(events, opts)) {
      if (e.channelId === keepChannel || e.id === keepId) continue
      const k = eventKey(e)
      if (this.overlapLogged.has(k) || !this.backoff.allows(k, nowMs)) continue
      const here = counts.get(e.channelId as string) ?? (await this.humanCount(guild, e.channelId as string).catch(() => 0))
      if (here <= 0) continue
      this.overlapLogged.add(k)
      this.log(`skipping "${e.name}" (${e.id}): it overlaps a call being recorded in another channel (one recording at a time)`)
    }
  }

  // ---- start / stop ----------------------------------------------------

  private async start(event: EventInfo): Promise<void> {
    if (this.current || this.starting) return
    this.starting = this.doStart(event).finally(() => {
      this.starting = null
    })
    await this.starting
  }

  private async doStart(event: EventInfo): Promise<void> {
    // Fresh settings for this session (5 s cap, never throws; failure keeps the last good value or all-off).
    await this.remote?.refresh(REMOTE_CONFIG_START_WAIT_MS)
    const startedAtMs = Date.now()
    const channelId = event.channelId ?? this.cfg.callChannelId
    const sessionId = `${event.id}-${startedAtMs}`
    const dir = path.join(this.cfg.dataDir, sessionId)
    mkdirSync(dir, { recursive: true })
    // Marker first: recovery must not finalize a session that is starting or live.
    markStarting(dir)
    const meta: SessionMeta = {
      sessionId,
      eventId: event.id,
      eventName: event.name,
      channelId,
      startedAtMs,
      endedAtMs: null,
      endReason: null,
      partial: false,
      ...(event.scheduledStartMs != null && event.scheduledEndMs != null && event.scheduledEndMs > event.scheduledStartMs
        ? { scheduledSec: Math.round((event.scheduledEndMs - event.scheduledStartMs) / 1000) }
        : {}),
    }
    writeSessionMeta(dir, meta)

    let capture: VoiceCapture | null = null
    let live: LiveItems | null = null
    let playOut: PlayOutListener | null = null
    const names = new Map<string, string>()
    let nickAcquired = false
    let guild: Guild | null = null
    const abort = async (why: string) => {
      this.log(`not recording ${sessionId}: ${why}`)
      if (why !== 'shutting down') this.noteFailure(eventKey(event))
      try {
        await capture?.stop()
      } catch {
        // leaving anyway
      }
      if (nickAcquired && guild) await this.nick.release(guild)
      rmSync(dir, { recursive: true, force: true }) // nothing was captured
    }

    try {
      guild = await this.client.guilds.fetch(this.cfg.guildId)
      if (!this.allowedNow().has(channelId)) return await abort(`channel ${channelId} is not in the recordable channels`)
      const channel = (await guild.channels.fetch(channelId)) as VoiceBasedChannel | null
      if (!channel?.isVoiceBased()) return await abort(`channel ${channelId} is not a voice channel`)
      const g = guild

      capture = new VoiceCapture({
        guild: g,
        channelId: channel.id,
        dir,
        t0: startedAtMs,
        isBot: (id) => this.isBot(id),
        displayName: async (id) => {
          const name = (await g.members.fetch(id)).displayName
          names.set(id, name)
          return name
        },
        log: (m) => this.log(`[${sessionId}] ${m}`),
        onFatal: (reason) => this.serial(() => this.stop(reason as StopReason)),
        onSegment: (rec) => {
          live?.onSegment(rec)
          playOut?.onSegment(rec)
        },
      })

      // 1. join (subscribes to nothing yet)
      try {
        await capture.start()
      } catch (err) {
        return await abort(`could not join the call channel: ${err instanceof Error ? err.message : String(err)}`)
      }
      if (this.shuttingDown) return await abort('shutting down')

      // 2. + 3. the recording indicators. Without at least one, do not record.
      nickAcquired = await this.nick.acquire(g)
      // With welcomes on, the opening message greets everyone already here and still carries the full notice.
      const rc = this.remote?.get() ?? REMOTE_CONFIG_OFF
      const callName = callDisplayName(rc.crews.find((c) => c.eventId === event.id)?.label, event.name)
      const endSong = this.endSongFor(event, rc)
      let present: string[] = []
      if (rc.welcome.enabled) {
        try {
          present = await this.humanIds(g, channelId)
        } catch {
          present = []
        }
      }
      // calls.startNotice (empty = nothing). With welcomes on, the greeting is posted either way.
      const notice = startNotice(rc.startNotice)
      const noticeOk = rc.welcome.enabled
        ? await this.send(channel, welcomeOpening(rc.welcome.template, present, callName, notice), mentionedIds(present))
        : notice
          ? await this.send(channel, notice)
          : false
      if (!nickAcquired && !noticeOk) return await abort('could not show a recording indicator (nickname and notice both failed)')
      if (this.shuttingDown) return await abort('shutting down')

      // 4. only now start capturing audio
      // Max duration counts from the scheduled start when the session began early. A capped event
      // keeps counting from its first session, so a redeploy or rejoin cannot reset the limit.
      const limitBaseMs = Math.max(startedAtMs, event.scheduledStartMs ?? 0)
      const limitMs = this.eventLimitMs(event.name)
      const capped = eventCapMinutes(this.cfg, event.name) !== undefined
      const tracker = new StopTracker(
        capped ? this.limits.noteStart(event.id, { baseMs: limitBaseMs, limitMs, startMs: event.scheduledStartMs ?? limitBaseMs, channelId }) : limitBaseMs,
        {
          maxCallMs: limitMs,
          emptyGraceMs: this.cfg.emptyGraceMinutes * 60_000,
        },
        event.scheduledStartMs === null ? null : event.scheduledStartMs + NO_SHOW_GRACE_MS,
      )
      tracker.observeHumans(await this.humanCount(g, channelId), Date.now())
      playOut = this.playOutFor(rc, endSong, { sessionId, eventId: event.id, eventName: event.name, dir, startedAtMs, channel })
      live = this.liveFor(event, rc, { sessionId, dir, startedAtMs, channel, names })
      capture.beginCapture()
      live?.start()

      this.current = {
        meta,
        dir,
        guild: g,
        capture,
        channelId,
        tracker,
        reminded: new Set(present),
        endSong,
        welcome: rc.welcome.enabled ? { cfg: rc.welcome, callName, channel: null, queue: [], timer: null } : null,
        bandTimer: null,
        stopping: false,
        eventStartMs: event.scheduledStartMs,
        key: eventKey(event),
        present: new Set(),
        presenceKey: null,
        startPresent: new Set(),
        deferTarget: null,
        live,
        playOut,
        liveState: this.liveStateFor(rc, { sessionId, eventId: event.id, eventName: event.name, channelId, startedAtMs, channel }),
        eventSeenLive: false,
        tick: setInterval(() => this.serial(() => this.onTick()), TICK_MS),
      }
      // A new call in this channel takes over from a live view that outlasted its recording.
      const prev = this.after.get(channelId)
      if (prev) await this.endAfter(prev, 'superseded')
      await this.notePresent(this.current)
      this.current.liveState?.start()
      this.current.startPresent = new Set(this.current.present)
      this.log(`recording "${event.name}" as ${sessionId}`)
      this.fireStartBand(this.current, event, rc, startedAtMs)
    } catch (err) {
      live?.stop()
      playOut?.stop()
      await abort(`start failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** Live-state heartbeat for this call, or null (off). */
  private liveStateFor(rc: RemoteConfig, o: { sessionId: string; eventId: string; eventName: string; channelId: string; startedAtMs: number; channel: VoiceBasedChannel }): LiveStatePusher | null {
    if (!rc.liveView.enabled) return null
    const { channel, ...rest } = o
    return new LiveStatePusher({
      ...rest,
      // The call welcome (the app decides when: once the X stream is live) goes in the voice channel chat.
      onWelcome: (content) => this.send(channel, content),
      pushSeconds: rc.liveView.pushSeconds,
      post: this.liveStatePost ?? ((body) => postLiveState(this.cfg.appBaseUrl, this.cfg.recorderApiKey, body, this.log)),
    })
  }

  /** Live action items for this call, or null (off, or the crew is not on the allowlist). */
  private liveFor(
    event: EventInfo,
    rc: RemoteConfig,
    o: { sessionId: string; dir: string; startedAtMs: number; channel: VoiceBasedChannel; names: Map<string, string> },
  ): LiveItems | null {
    const l = rc.liveItems
    if (!(l.audio || l.chat) || !l.eventIds.includes(event.id)) return null
    // Chat items need the chat capture (MessageContent intent).
    const cfg = { ...l, chat: l.chat && this.cfg.captureVoiceChat }
    if (!cfg.audio && !cfg.chat) return null
    this.log(`live action items on for "${event.name}" (speech: ${cfg.audio ? `every ${cfg.chunkSeconds}s` : 'off'}, chat: ${cfg.chat ? 'on' : 'off'})`)
    return new LiveItems({
      sessionId: o.sessionId,
      eventId: event.id,
      eventName: event.name,
      startedAtMs: o.startedAtMs,
      dir: o.dir,
      cfg,
      uploader: this.finalizeDeps.uploader,
      post: this.livePost ?? ((body) => postLive(this.cfg.appBaseUrl, this.cfg.recorderApiKey, body, this.log)),
      send: (text) => this.send(o.channel, text),
      nameOf: (id) => o.names.get(id) ?? null,
      log: (m) => this.log(`[${o.sessionId}] ${m}`),
    })
  }

  private async onTick(): Promise<void> {
    const s = this.current
    if (!s || s.stopping) return
    let humans = 0
    try {
      humans = await this.humanCount(s.guild, s.channelId)
      s.tracker.observeHumans(humans, Date.now())
    } catch (err) {
      this.log(`human count failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    await this.notePresent(s)
    const reason = s.tracker.check(Date.now())
    if (reason) await this.stop(reason)
    else if (s.endSong && !s.endSong.fired && s.endSong.endMs !== null && Date.now() >= s.endSong.endMs) {
      // The scheduled end passed and the call is still going: that is the end of the call for the song.
      this.fireEndSong(s, humans, 'scheduled end')
    }
  }

  private noteFailure(key: string): void {
    if (this.backoff.noteFailure(key, Date.now())) this.log(`giving up on event ${key} after repeated failures`)
  }

  /** Stop the current recording. Every step is isolated: a failure in one never skips the rest. */
  async stop(reason: StopReason): Promise<void> {
    const s = this.current
    if (!s || s.stopping) return
    s.stopping = true
    clearInterval(s.tick)
    if (s.bandTimer) clearTimeout(s.bandTimer)
    this.cancelWelcome(s)
    s.live?.stop()
    s.playOut?.stop()
    // The recording limit (or a lost connection) is not the end of the call: the live view stays up while people are here.
    if (s.liveState && liveContinuesAfter(reason) && !this.shuttingDown) this.beginAfter(s, s.liveState, reason)
    else void s.liveState?.stop() // the end notice is fire and forget: it never delays the recording's finish
    this.log(`stopping ${s.meta.sessionId}: ${reason}`)
    if (s.endSong && isEndSongStop(reason)) {
      // The call really ended with people possibly still here. empty / superseded / shutdown / disconnected never play.
      let humans = 0
      try {
        humans = await this.humanCount(s.guild, s.channelId)
      } catch {
        // cannot tell who is here: stay quiet
      }
      this.fireEndSong(s, humans, reason)
    }
    if (s.meta.eventId) {
      if (reason === 'max-duration') this.limits.noteHit(s.meta.eventId, Date.now())
      else this.limits.noteEndedBeforeBase(s.meta.eventId, Date.now())
    }
    if (isFailureStop(reason)) {
      if (Date.now() - s.meta.startedAtMs >= RECOVERY_MS) this.backoff.clear(s.key) // it had recovered
      this.noteFailure(s.key)
    }

    try {
      if (!(await this.step('stop capture', () => s.capture.stop()))) s.capture.degraded = true
    } finally {
      this.current = null
      await this.step('write session record', async () => {
        s.meta.endedAtMs = Date.now()
        s.meta.endReason = reason
        s.meta.partial = s.capture.degraded
        writeSessionMeta(s.dir, s.meta)
      })
      // Its own step: a failed meta write must not leave the dir marked "starting" forever.
      await this.step('clear starting marker', async () => clearStarting(s.dir))
      await this.step('restore nickname', () => this.nick.release(s.guild))
      this.enqueueFinalize(s.dir)
    }
  }

  /** Settings snapshot for the end-of-call song, or null when it is off / cannot work here. */
  private endSongFor(event: EventInfo, rc: RemoteConfig): EndSongState | null {
    if (!rc.endSong.enabled) return null
    if (!this.cfg.pizzaRadio) {
      if (!this.warnedNoRadio) {
        this.warnedNoRadio = true
        this.log('end song is on in the settings but PIZZA_RADIO_URL / PIZZA_RADIO_API_KEY are not set: not playing')
      }
      return null
    }
    const crew = rc.crews.find((c) => c.eventId === event.id)
    if (!crew) {
      this.log(`end song: no crew mapped to event ${event.id}; not playing for "${event.name}"`)
      return null
    }
    // Only crews pizza-radio knows (calls.endSongCrewMap); the radio's own name is what is sent.
    const key = (s: string) => s.trim().toLowerCase()
    const radio = rc.endSong.crewMap.find((m) => key(m.crew) === key(crew.label))?.radio
    if (!radio) {
      this.log(`end song: crew "${crew.label}" is not in the end-song crew map; not playing`)
      return null
    }
    const endMs =
      event.scheduledEndMs ??
      (event.scheduledStartMs !== null && crew.callMinutes ? event.scheduledStartMs + crew.callMinutes * 60_000 : null)
    return { minHumans: rc.endSong.minHumans, crew: radio, endMs, fired: false }
  }

  /**
   * Listener for the spoken play-out command, or null (setting off, or no end-of-call song set up for this
   * call: the command reuses that song path, crew map and radio included). Which members may give the
   * command is the app's decision (calls.playOutAnyMember).
   */
  private playOutFor(
    rc: RemoteConfig,
    endSong: EndSongState | null,
    o: { sessionId: string; eventId: string; eventName: string; dir: string; startedAtMs: number; channel: VoiceBasedChannel },
  ): PlayOutListener | null {
    if (!rc.playOut.enabled || !endSong) return null
    this.log(`play-out command on for "${o.eventName}"`)
    const listener: PlayOutListener = new PlayOutListener({
      sessionId: o.sessionId,
      eventId: o.eventId,
      eventName: o.eventName,
      startedAtMs: o.startedAtMs,
      dir: o.dir,
      uploader: this.finalizeDeps.uploader,
      post: (body) => (this.playOutCheck ?? ((b) => postPlayOut(this.cfg.appBaseUrl, this.cfg.recorderApiKey, b, this.log)))(body),
      onCommand: () => {
        const s = this.current
        if (s && s.playOut === listener && !s.stopping) this.fireEndSong(s, 0, 'voice command', true)
      },
      log: (m) => this.log(`[${o.sessionId}] ${m}`),
    })
    return listener
  }

  /** Ask pizza-radio to play the crew song, at most once per call occurrence. Never throws, never blocks. */
  private fireEndSong(s: Pick<ActiveSession, 'endSong' | 'key' | 'channelId'>, humans: number, why: string, spoken = false): void {
    const e = s.endSong
    const radio = this.cfg.pizzaRadio
    if (!e || e.fired || !radio) return
    // A member asked for it out loud: someone is clearly there, so the head count does not apply.
    if (!spoken && humans < e.minHumans) {
      if (isEndSongStop(why)) this.log(`end song skipped (${why}): ${humans} in the channel, needs ${e.minHumans}`)
      return
    }
    e.fired = true
    if (this.endSongMarker.has(s.key)) return // already played for this occurrence (restart or switch)
    this.log(`end song (${why}): asking pizza-radio to play "${e.crew}"`)
    // The "already played" marker is written only once pizza-radio answered: a 2xx, or a 4xx that retrying will
    // not fix (logged once, marked so it does not loop). A network error or 5xx after the retry leaves it unmarked.
    void postPlayCrew(radio.url, radio.apiKey, e.crew, s.channelId, this.log)
      .then((outcome) => {
        if (outcome === 'failed') {
          // Never re-armed (a timeout may have been received): no second song from the call's own end either.
          this.log('end song: pizza-radio unreachable; not marked as played')
        } else this.endSongMarker.mark(s.key, Date.now())
      })
      .catch((err) => this.log(`end song failed: ${err instanceof Error ? err.message : String(err)}`))
  }

  /**
   * House band at a listed call: plays at the scheduled start of the call, or at the start of the recording
   * if that is later (a session opens up to a quarter hour early; a previous call may have run over). Once per
   * occurrence (persisted marker, so a restart or a second recording part does not replay it). When the marker
   * file was missing at boot, a session starting long after the scheduled start is treated as a resume and
   * skipped. Never throws, never blocks. An early session waits on a timer that stop()/shutdown() cancel.
   */
  private fireStartBand(s: ActiveSession, event: EventInfo, rc: RemoteConfig, startedAtMs: number): void {
    try {
      const b = rc.startBand
      if (!b.enabled) return
      const crewLabel = rc.crews.find((c) => c.eventId === event.id)?.label
      if (!matchesStartBand(b.calls, event.name, crewLabel)) return
      const radio = this.cfg.pizzaRadio
      if (!radio) {
        if (!this.warnedNoRadioBand) {
          this.warnedNoRadioBand = true
          this.log('start band is on in the settings but PIZZA_RADIO_URL / PIZZA_RADIO_API_KEY are not set: not playing')
        }
        return
      }
      if (this.startBandMarker.has(s.key)) return
      if (this.startBandMarker.unreliable && event.scheduledStartMs !== null) {
        const capMs = (rc.supersedeMaxDeferMinutes + START_BAND_LATE_EXTRA_MINUTES) * 60_000
        if (startedAtMs - event.scheduledStartMs > capMs) {
          this.log(`start band skipped for "${event.name}": no record of earlier plays and the call began long ago`)
          return
        }
      }
      const play = async () => {
        s.bandTimer = null
        if (this.current !== s || s.stopping || this.shuttingDown) return
        if (this.startBandMarker.has(s.key)) return
        let humans = 0
        try {
          humans = await this.humanCount(s.guild, s.channelId)
        } catch {
          humans = 0
        }
        if (this.current !== s || s.stopping) return
        if (humans < 1) {
          this.log(`start band skipped for "${event.name}": nobody in the channel at the start`)
          return
        }
        this.startBandMarker.mark(s.key, Date.now()) // before the request, so a crash or restart cannot replay it
        this.log(`start band: asking pizza-radio to play the house band (${b.endless ? 'until stopped' : `${b.maxSongs} song${b.maxSongs === 1 ? '' : 's'}`}) for "${event.name}"`)
        void postPlayBand(radio.url, radio.apiKey, s.channelId, b.endless ? null : b.maxSongs, this.log)
          .then((outcome) => this.log(`start band: ${outcome === 'ok' ? 'pizza-radio accepted' : outcome === 'rejected' ? 'pizza-radio refused' : 'pizza-radio unreachable or timed out'}`))
          .catch((err) => this.log(`start band failed: ${err instanceof Error ? err.message : String(err)}`))
      }
      const delay = event.scheduledStartMs !== null ? event.scheduledStartMs - Date.now() : 0
      if (delay > 0) {
        this.log(`start band: waiting ${Math.round(delay / 1000)} s for the scheduled start of "${event.name}"`)
        s.bandTimer = setTimeout(() => void play().catch((err) => this.log(`start band failed: ${err instanceof Error ? err.message : String(err)}`)), delay)
        s.bandTimer.unref?.()
      } else {
        void play().catch((err) => this.log(`start band failed: ${err instanceof Error ? err.message : String(err)}`))
      }
    } catch (err) {
      this.log(`start band failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** Process shutdown: close the capture and leave the files for the next boot to finish. */
  async shutdown(): Promise<void> {
    this.shuttingDown = true
    if (this.starting) await this.starting.catch(() => undefined)
    for (const a of [...this.after.values()]) await this.endAfter(a, 'shutdown')
    const s = this.current
    if (!s) return
    s.stopping = true
    clearInterval(s.tick)
    if (s.bandTimer) clearTimeout(s.bandTimer)
    this.cancelWelcome(s)
    s.live?.stop()
    s.playOut?.stop()
    void s.liveState?.stop() // fire and forget: never holds up the shutdown
    try {
      await this.step('stop capture', () => s.capture.stop())
    } finally {
      this.current = null
      await this.step('write session record', async () => {
        s.meta.endedAtMs = Date.now()
        s.meta.endReason = 'shutdown'
        s.meta.partial = true
        writeSessionMeta(s.dir, s.meta)
      })
      await this.step('clear starting marker', async () => clearStarting(s.dir))
      await this.step('restore nickname', () => this.nick.release(s.guild))
    }
  }

  /** Run one cleanup step; returns whether it succeeded (never throws). */
  private async step(name: string, fn: () => Promise<unknown>): Promise<boolean> {
    try {
      await fn()
      return true
    } catch (err) {
      this.log(`${name} failed: ${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }

  // ---- finalize --------------------------------------------------------

  private enqueueFinalize(dir: string): void {
    if (this.queued.has(dir)) return
    this.queued.add(dir)
    this.pendingCount++
    this.queue = this.queue.then(async () => {
      try {
        const status = await finalizeSession(dir, { ...this.finalizeDeps, keyterms: this.remote?.get().transcriptionKeyterms ?? [] })
        if (status !== 'pending') for (const [id, d] of this.capturedChat) if (d === dir) this.capturedChat.delete(id)
      } catch (err) {
        this.log(`finalize crashed for ${dir}: ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        this.queued.delete(dir)
        this.pendingCount--
      }
    })
  }

  /** Finish sessions a crash, restart or outage left behind (live and starting ones are skipped). */
  recoverPending(): void {
    const active = this.current ? [path.basename(this.current.dir)] : []
    for (const dir of pendingSessions(this.cfg.dataDir, active)) this.enqueueFinalize(dir)
  }

  startRetryLoop(everyMs = 10 * 60_000): void {
    this.retryTimer = setInterval(() => this.recoverPending(), everyMs)
    this.retryTimer.unref()
  }

  async drain(): Promise<void> {
    await this.queue
  }

  // ---- helpers ---------------------------------------------------------

  /** Late joiners get a one-line welcome (once per person per call). */
  onVoiceState(oldState: VoiceState, newState: VoiceState): void {
    // A join or leave of a channel whose live view outlasts its recording: refresh who is there now.
    if (oldState.channelId !== newState.channelId) {
      for (const ch of new Set([oldState.channelId, newState.channelId])) {
        const a = ch ? this.after.get(ch) : undefined
        if (a) this.serial(() => this.afterTick(a))
      }
    }
    const s = this.current
    if (!s || s.stopping) return
    // A join or leave of the call channel: record the new member set now, so short visits are measured too.
    if (oldState.channelId !== newState.channelId && (oldState.channelId === s.channelId || newState.channelId === s.channelId)) {
      this.serial(() => this.notePresent(s))
    }
    if (newState.channelId !== s.channelId || oldState.channelId === newState.channelId) return
    if (s.welcome) {
      this.queueWelcome(s, s.welcome, newState)
      return
    }
    if (Date.now() - s.meta.startedAtMs < REMINDER_AFTER_MS || s.reminded.has(newState.id)) return
    s.reminded.add(newState.id)
    void (async () => {
      if (await this.isBot(newState.id)) return
      const channel = newState.channel
      if (channel) await this.send(channel, lateJoinWelcome(newState.id), [newState.id])
    })()
  }

  /** Welcomes on: a new human joiner waits for the batch window, once per member per call (rejoins are skipped). */
  private queueWelcome(s: ActiveSession, w: WelcomeState, state: VoiceState): void {
    if (s.reminded.has(state.id)) return
    s.reminded.add(state.id)
    void (async () => {
      try {
        if (await this.isBot(state.id)) return
      } catch {
        return
      }
      if (s.stopping || this.current !== s) return
      w.queue.push(state.id)
      if (state.channel) w.channel = state.channel
      if (!w.timer) {
        w.timer = setTimeout(() => void this.flushWelcome(s, w), w.cfg.batchSeconds * 1000)
        w.timer.unref?.()
      }
    })()
  }

  private async flushWelcome(s: ActiveSession, w: WelcomeState): Promise<void> {
    w.timer = null
    const ids = w.queue.splice(0)
    if (!ids.length || s.stopping || this.current !== s || !w.channel) return
    for (let i = 0; i < ids.length; i += MAX_WELCOME_MENTIONS) {
      const chunk = ids.slice(i, i + MAX_WELCOME_MENTIONS)
      // Overflow beyond one message: the last chunk of a very large batch still mentions its own ids.
      await this.send(w.channel, welcomeBatch(w.cfg.template, chunk, w.callName, w.cfg.recordingLine), mentionedIds(chunk))
    }
  }

  private cancelWelcome(s: ActiveSession): void {
    if (s.welcome?.timer) clearTimeout(s.welcome.timer)
    if (s.welcome) {
      s.welcome.timer = null
      s.welcome.queue = []
    }
  }

  // ---- voice channel text chat -----------------------------------------

  private warnedEmptyContent = false
  /**
   * Captured chat message id -> its session dir. Kept until that session is finalized, so a delete
   * that arrives after the call ended (but before ingest) is still applied. After ingest a delete
   * can no longer be reflected here; the reviewer hides the line instead.
   */
  private readonly capturedChat = new Map<string, string>()

  /** Text of a message for the transcript: its content (mentions resolved) plus attachment URLs. */
  private chatText(msg: Message | PartialMessage): string {
    const body = (msg.cleanContent ?? msg.content ?? '').trim()
    const urls = [...(msg.attachments?.values() ?? [])].map((a) => a.url).filter(Boolean)
    return [body, ...urls].filter(Boolean).join('\n').slice(0, MAX_CHAT_TEXT)
  }

  private inSession(msg: Message | PartialMessage): ActiveSession | null {
    const s = this.current
    if (!s || s.stopping || msg.channelId !== s.channelId) return null
    const at = msg.createdTimestamp
    if (typeof at !== 'number' || at < s.meta.startedAtMs || at > Date.now() + 5000) return null
    return s
  }

  /** A message posted in the call channel's chat while recording. Never throws. */
  onMessage(msg: Message): void {
    try {
      const s = this.inSession(msg)
      if (!s) return this.afterChat(msg)
      if (msg.author?.bot || msg.system) return
      const text = this.chatText(msg)
      if (!text) {
        // Without the MessageContent privileged intent Discord sends empty content.
        if (this.cfg.captureVoiceChat && !msg.attachments?.size && !this.warnedEmptyContent) {
          this.warnedEmptyContent = true
          this.log('chat message arrived with empty content: is the MessageContent intent enabled in the Discord Developer Portal? Skipping empty messages.')
        }
        return
      }
      const displayName = msg.member?.displayName ?? msg.author?.globalName ?? msg.author?.username ?? ''
      this.capturedChat.set(msg.id, s.dir)
      const atMs = Math.max(0, msg.createdTimestamp - s.meta.startedAtMs)
      appendRecord(s.dir, { t: 'chat', messageId: msg.id, userId: msg.author.id, displayName, text, atMs })
      s.liveState?.onChat(text, msg.author.id)
      s.live?.onChat({ discordId: msg.author.id, displayName: displayName || null, messageId: msg.id, text, atMs })
    } catch (err) {
      this.log(`chat capture failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** An edit of a chat message we captured: store the latest text. */
  onMessageUpdate(msg: PartialMessage | Message): void {
    try {
      const s = this.inSession(msg)
      if (!s || msg.author?.bot) return
      if (this.capturedChat.get(msg.id) !== s.dir) return
      if (msg.content == null) return // partial update without content
      const text = this.chatText(msg)
      if (text) appendRecord(s.dir, { t: 'chat-edit', messageId: msg.id, text })
    } catch (err) {
      this.log(`chat edit capture failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** A deleted chat message is dropped from the transcript (also after the call ended, until ingest). */
  onMessageDelete(msg: PartialMessage | Message): void {
    try {
      const dir = this.capturedChat.get(msg.id)
      if (!dir) return
      this.capturedChat.delete(msg.id)
      if (existsSync(dir)) appendRecord(dir, { t: 'chat-delete', messageId: msg.id })
    } catch (err) {
      this.log(`chat delete capture failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private async send(channel: VoiceBasedChannel, content: string, users: string[] = []): Promise<boolean> {
    try {
      await channel.send({ content, allowedMentions: { parse: [], users } })
      return true
    } catch (err) {
      this.log(`could not post in the voice channel chat: ${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }

  private async isBot(userId: string): Promise<boolean> {
    const hit = this.botCache.get(userId)
    if (hit !== undefined) return hit
    const user = await this.client.users.fetch(userId)
    this.botCache.set(userId, user.bot)
    return user.bot
  }

  private async humanCount(guild: Guild, channelId: string): Promise<number> {
    return (await this.humanIds(guild, channelId)).length
  }

  private async humanIds(guild: Guild, channelId: string): Promise<string[]> {
    const ids = guild.voiceStates.cache.filter((vs) => vs.channelId === channelId).map((vs) => vs.id)
    const humans: string[] = []
    for (const id of ids) if (!(await this.isBot(id))) humans.push(id)
    return humans
  }

  /**
   * The current set for the live view, right away; names are looked up in the background (a slow or
   * failing lookup never holds up presence, and a failed one is not retried for a few minutes).
   */
  private feedLiveState(s: { liveState: LiveStatePusher | null; guild: Guild }, humans: string[]): void {
    const ls = s.liveState
    if (!ls) return
    try {
      ls.setPresent(humans)
      for (const id of ls.clock.missingNames(Date.now())) {
        const cached = s.guild.members.cache?.get(id)?.displayName
        if (cached) {
          ls.clock.names.set(id, cached)
          continue
        }
        ls.clock.nameFailed(id, Date.now()) // marked first: one lookup in flight per person
        void s.guild.members
          .fetch(id)
          .then((m) => {
            if (m.displayName) ls.clock.names.set(id, m.displayName)
          })
          .catch(() => undefined)
      }
    } catch (err) {
      this.log(`live state presence failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** Record who is in the channel right now (new ids only) so silent attendees reach the app's attendance. Never throws. */
  private async notePresent(s: ActiveSession): Promise<void> {
    if (s.stopping) return
    try {
      const now = (await this.humanIds(s.guild, s.channelId)).sort()
      // Full member set, only when it changed: the time between records is what presence minutes are summed from.
      const key = now.join(',')
      if (key !== s.presenceKey) {
        appendRecord(s.dir, { t: 'presence', atMs: Date.now(), userIds: now })
        s.presenceKey = key
      }
      const fresh = now.filter((id) => !s.present.has(id))
      if (fresh.length > 0) {
        appendRecord(s.dir, { t: 'present', userIds: fresh })
        for (const id of fresh) s.present.add(id)
      }
      // After the manifest records: the live view can never get in their way.
      this.feedLiveState(s, now)
    } catch (err) {
      this.log(`could not note who is in the channel: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // ---- after the recording ---------------------------------------------

  /** The recording stopped while the call goes on: keep its live view up (same session, not recording). */
  private beginAfter(s: ActiveSession, liveState: LiveStatePusher, reason: StopReason): void {
    try {
      const prev = this.after.get(s.channelId)
      if (prev) void this.endAfter(prev, 'superseded')
      const lv = (this.remote?.get() ?? REMOTE_CONFIG_OFF).liveView
      const a: AfterRecording = {
        sessionId: s.meta.sessionId,
        eventId: s.meta.eventId,
        eventStartMs: s.eventStartMs,
        key: s.key,
        channelId: s.channelId,
        guild: s.guild,
        liveState,
        tracker: new AfterRecordingTracker(s.meta.startedAtMs, {
          emptyGraceMs: lv.afterRecordingEmptySeconds * 1000,
          capMs: lv.maxHours * 3_600_000,
        }),
        endSong: s.endSong,
        eventSeenLive: s.eventSeenLive,
        tick: setInterval(() => this.serial(() => this.afterTick(a)), TICK_MS),
      }
      a.tick.unref?.()
      this.after.set(s.channelId, a)
      liveState.markNotRecording()
      this.log(`recording of ${s.meta.sessionId} stopped (${reason}); the live view stays up while people are in the channel`)
      this.serial(() => this.afterTick(a))
    } catch (err) {
      this.log(`live view after the recording failed: ${err instanceof Error ? err.message : String(err)}`)
      void liveState.stop()
    }
  }

  /** Who is in the channel now; end the live view when it emptied for long enough or the cap passed. Never throws. */
  private async afterTick(a: AfterRecording): Promise<void> {
    if (this.after.get(a.channelId) !== a) return
    let ids: string[] | null = null
    try {
      ids = await this.humanIds(a.guild, a.channelId)
    } catch (err) {
      this.log(`human count failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (this.after.get(a.channelId) !== a) return
    const nowMs = Date.now()
    if (ids) {
      a.tracker.observeHumans(ids.length, nowMs)
      this.feedLiveState(a, ids)
    }
    const end = a.tracker.check(nowMs)
    if (end) return this.endAfter(a, end)
    if (ids && a.endSong && !a.endSong.fired && a.endSong.endMs !== null && nowMs >= a.endSong.endMs) {
      // The scheduled end passed after the recording stopped: the song still marks the end of the call.
      this.fireEndSong(a, ids.length, 'scheduled end')
    }
  }

  /** The schedule as Discord reports it now: event-end detection for the live views (and the running session). */
  private async observeEvents(liveEvents: EventInfo[]): Promise<void> {
    const cur = this.current
    if (cur && !cur.stopping && occurrenceLive(liveEvents, cur.meta.eventId, cur.eventStartMs)) cur.eventSeenLive = true
    for (const a of [...this.after.values()]) {
      if (!this.allowedNow().has(a.channelId)) {
        await this.endAfter(a, 'channel-disallowed')
        continue
      }
      const state = occurrenceState(liveEvents, a.eventId, a.eventStartMs)
      if (state === 'live') a.eventSeenLive = true
      // Only an occurrence once seen live can be seen to end (one started from slot memory is already gone).
      // Completed or rolled on: the call ended (song). Canceled or deleted: the call is off (no song).
      else if (a.eventSeenLive) await this.endAfter(a, state === 'completed' || state === 'rolled' ? 'event-ended' : 'event-canceled')
    }
  }

  /** End a live view that outlasted its recording (ended=true, fire and forget). Never throws. */
  private async endAfter(a: AfterRecording, why: AfterRecordingEnd): Promise<void> {
    if (this.after.get(a.channelId) !== a) return
    this.after.delete(a.channelId)
    clearInterval(a.tick)
    if (why === 'event-ended' && a.endSong && !a.endSong.fired) {
      let humans = 0
      try {
        humans = await this.humanCount(a.guild, a.channelId)
      } catch {
        // cannot tell who is here: stay quiet
      }
      this.fireEndSong(a, humans, 'event-ended')
    }
    void a.liveState.stop()
    this.log(`live view of ${a.sessionId} ended: ${why}`)
  }

  /** A chat message in a channel whose live view outlasts its recording: only the stream link is used. Never throws. */
  private afterChat(msg: Message): void {
    const a = this.after.get(msg.channelId)
    if (!a || msg.author?.bot || msg.system) return
    const text = this.chatText(msg)
    if (text) a.liveState.onChat(text, msg.author?.id)
  }
}
