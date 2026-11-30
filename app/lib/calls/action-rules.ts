/**
 * Action item rules for the call summary (plans/olive-55290.md, phase 1): the pure parts. Nothing
 * here calls a model. Everything is off unless `calls.actionItemsRulesEnabled` or `calls.actionExtractEnabled`
 * is on (see actionRulesConfigFrom).
 */
import type { Settings } from '@/app/lib/settings'
import { resolveToggle } from '@/app/lib/settings/toggles'
import { publicChatText } from './chat'
import type { TranscriptSegment } from './ingest-schema'

export interface ActionRulesConfig {
  /** Phase 1: stricter prompt, owner/suggestedBy checked against the people on the call, bot-mention labels. */
  rules: boolean
  /** Phase 2: the two-pass extraction (action-extract.ts). */
  v2: boolean
  /** Drop a speech line that only echoes another speaker's words (model input only). */
  echo: boolean
  /** Lower-case names of the bot(s): never an owner, and a chat line that mentions one is a request to the bot. */
  botNames: string[]
  /** '' = the summary model. */
  model: string
  chunkMinutes: number
}

export const ACTION_RULES_OFF: ActionRulesConfig = { rules: false, v2: false, echo: false, botNames: [], model: '', chunkMinutes: 12 }

/** The fixed owner value of a group ask ("everyone on the call"); rendered through i18n, never a member mention. */
export const EVERYONE_OWNER = 'everyone on the call'

export function parseBotNames(raw: string): string[] {
  return [...new Set(raw.split(',').map((s) => s.trim().toLowerCase()).filter((s) => s.length >= 2))]
}

/** The settings of this feature. Unreadable settings: everything off. */
export function actionRulesConfigFrom(settings: Settings | undefined, env: Record<string, string | undefined> = process.env): ActionRulesConfig {
  if (!settings || settings.readFailed || typeof settings.isSet !== 'function') return ACTION_RULES_OFF
  const v2 = resolveToggle('calls.actionExtractEnabled', settings, env)
  const rules = v2 || resolveToggle('calls.actionItemsRulesEnabled', settings, env)
  if (!rules) return ACTION_RULES_OFF
  return {
    rules,
    v2,
    echo: resolveToggle('calls.actionExtractEchoFilter', settings, env),
    botNames: parseBotNames(String(settings.get('calls.botNames') ?? '')),
    model: String(settings.get('calls.actionExtractModel') ?? '').trim(),
    chunkMinutes: Number(settings.get('calls.actionExtractChunkMinutes')) || 12,
  }
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** Status words a recorder bot may append to its display name ("Metalhead 🔴 REC"). */
const BOT_STATUS_WORDS = new Set(['rec', 'recording', 'live', 'bot'])

/**
 * Is this display name one of the bots? The whole name must match after normalizing (case, emoji and
 * punctuation ignored, a trailing status word like REC allowed); a person whose name merely contains a
 * bot's name ("Metalhead Mike") is not the bot.
 */
export function isBotName(name: string | null | undefined, botNames: readonly string[]): boolean {
  if (!name || botNames.length === 0) return false
  const words = norm(name.replace(/[^\p{L}\p{N}\s]/gu, ' ')).split(' ').filter(Boolean)
  while (words.length > 1 && BOT_STATUS_WORDS.has(words[words.length - 1])) words.pop()
  const n = words.join(' ')
  return botNames.some((b) => n === b)
}

/** Does a chat/speech line talk to a bot ("@Metalhead ...", "Metalhead, please ...")? */
export function mentionsBot(text: string, botNames: readonly string[]): boolean {
  const t = text.toLowerCase()
  return botNames.some((b) => t.includes(`@${b}`) || new RegExp(`(^|[^\\p{L}\\p{N}])${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}\\p{N}]|$)`, 'u').test(t))
}

const STOP = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'and', 'or', 'on', 'in', 'at', 'by', 'with', 'is', 'are', 'it', 'this', 'that', 'so', 'but', 'i', 'we', 'you', 'be', 'do', 'if', 'as', 'um', 'uh', 'yeah', 'yes', 'ok', 'okay'])

export function contentWords(s: string): string[] {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w))
}

export const ECHO_WINDOW_MS = 3_000
/** An echo line needs at least this many content words (a shared "yes, exactly" is agreement, not an echo). */
export const ECHO_MIN_WORDS = 4

/**
 * Speech lines that only repeat what another speaker said at the same moment (a track that bleeds
 * another speaker's voice): a line starting within 3 s of another speaker's line, with at least 4
 * content words, where 70% of its words appear in that line (or word-Jaccard is 0.5 or more), is
 * dropped. Chat is never dropped. The stored transcript is untouched; this only trims the model input.
 */
export function markEcho(segments: readonly TranscriptSegment[]): TranscriptSegment[] {
  const speech = segments.filter((s) => s.kind !== 'chat').map((s) => ({ s, words: contentWords(s.text) }))
  const drop = new Set<TranscriptSegment>()
  for (const b of speech) {
    if (b.words.length < ECHO_MIN_WORDS) continue
    const mine = new Set(b.words)
    for (const a of speech) {
      if (a === b || a.s.discordId === b.s.discordId || drop.has(a.s)) continue
      if (Math.abs(a.s.startMs - b.s.startMs) > ECHO_WINDOW_MS) continue
      // The earlier line is the original; on a tie the one with more words is.
      if (a.s.startMs > b.s.startMs || (a.s.startMs === b.s.startMs && a.words.length < b.words.length)) continue
      const theirs = new Set(a.words)
      let both = 0
      for (const w of mine) if (theirs.has(w)) both++
      const jaccard = both / (mine.size + theirs.size - both)
      if (both / mine.size >= 0.7 || jaccard >= 0.5) {
        drop.add(b.s)
        break
      }
    }
  }
  return segments.filter((s) => !drop.has(s))
}

/** The rules appended to the summary prompt when `calls.actionItemsRulesEnabled` is on. */
export function actionRulesPrompt(botNames: readonly string[]): string {
  const bots = botNames.length ? botNames.join(', ') : 'the bot'
  return [
    'Action item rules:',
    '- Each item text is one short line of plain text. When someone walks through a list (a checklist, an agenda, a document review), write one item for the list as a whole; do not make one item per step and do not put the steps into the text.',
    `- owner is only a person on the call who took it on or was directly asked. ${bots} is a bot, never an owner: a request to the bot, or "should do X" said about the bot, has owner null.`,
    '- suggestedBy is whoever first raised the need or the idea, including someone who only typed in the chat. It is not the person who talked the most. If one person raised the need and another proposed the solution, name the first.',
    '- Lines marked (chat, to the bot) are requests from their author.',
    '- Skip ideas that were declined. Do not output the same item twice in different words.',
  ].join('\n')
}

/**
 * Owner and suggestedBy must be people on the call: a name that is not a participant, or a bot, becomes
 * null. Everything else about the item is kept.
 */
export function applyRosterRules<T extends { owner: string | null; suggestedBy?: string | null }>(
  items: T[],
  names: Readonly<Record<string, string>>,
  botNames: readonly string[],
): T[] {
  const people = new Set(Object.values(names).filter((n) => !isBotName(n, botNames)).map(norm))
  const person = (v: string | null | undefined): string | null => {
    const s = (v ?? '').trim()
    if (!s || isBotName(s, botNames) || !people.has(norm(s))) return null
    return s
  }
  return items.map((it) => ({ ...it, owner: person(it.owner), ...('suggestedBy' in it ? { suggestedBy: person(it.suggestedBy) } : {}) }))
}

export function transcriptLine(s: TranscriptSegment, who: string, botNames: readonly string[], clock: (ms: number) => string): string {
  const text = (s.kind === 'chat' ? publicChatText(s.text) : s.text).replace(/\s*\n\s*/g, ' ')
  const tag = s.kind === 'chat' ? (botNames.length && mentionsBot(text, botNames) ? '(chat, to the bot) ' : '(chat) ') : ''
  return `[${clock(s.startMs)}] ${tag}${who}: ${text}`
}
