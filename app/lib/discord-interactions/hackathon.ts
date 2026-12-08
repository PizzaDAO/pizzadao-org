/**
 * Hackathon team buttons, the "Start a team" modal and /hackathon (plans/done/pepperoni-60431.md, P4).
 * Pure apart from the injected deps, like the rest of handle.ts.
 *
 * Discord allows 3 s to answer and every action here reads or writes the database, so the handler does
 * no I/O at all: it parses the id or the options, then either opens a modal (Start a team) or answers with
 * a deferred EPHEMERAL reply (type 5, flags 64) and hands the job to `deps.defer` (route: after()). The job
 * (app/lib/hackathons/discord-actions.ts) checks the switches, the rate limit and the rules (the same team
 * service as the website) and edits the reply in.
 *
 * Custom ids (hackathon and team ids are cuids, users are snowflakes):
 *   hk:in:<hackathon>     "I'm in"                   hk:lft:<hackathon>    "Looking for a team"
 *   hk:new:<hackathon>    "Start a team" (modal)     hk:newm:<hackathon>   the modal's submit
 *   hk:teams:<hackathon>  the team list, with Join   hk:join:<team>        join / ask to join
 *   hk:leave:<team>       leave the team             hk:acc|dec:<team>:<user>  captain answers a request
 */
import { EPHEMERAL, InteractionType, ResponseType } from './commands'
import type { EmbedAuthor } from './embeds'
import type { Interaction, InteractionResponse } from './handle'

const ID = '[a-z0-9]{10,40}'
const USER = '\\d{15,25}'
const BUTTON = new RegExp(`^hk:(in|lft|new|teams|join|leave):(${ID})$`)
const ANSWER = new RegExp(`^hk:(acc|dec):(${ID}):(${USER})$`)
const MODAL = new RegExp(`^hk:newm:(${ID})$`)

export const TEAM_NAME_INPUT = 'name'
export const TEAM_PITCH_INPUT = 'pitch'

export const HACKATHON_SUBCOMMANDS = ['list', 'in', 'teams'] as const
export const HACKATHON_TEAM_SUBCOMMANDS = ['create', 'join', 'leave'] as const

export type HackathonAction =
  | { kind: 'interest'; hackathonId: string; looking: boolean }
  | { kind: 'teams'; hackathonId: string }
  | { kind: 'join'; teamId: string }
  | { kind: 'leave'; teamId: string }
  | { kind: 'leaveOn'; hackathonId: string }
  | { kind: 'answer'; teamId: string; discordId: string; accept: boolean }
  | { kind: 'create'; hackathonId: string; name: string; pitch: string | null }
  | { kind: 'list' }

export interface HackathonJob {
  action: HackathonAction
  /** Who pressed or typed it. */
  discordId: string
  /** Came from /hackathon (needs hackathons.commandEnabled too), not a button. */
  command: boolean
  applicationId: string
  token: string
  author?: EmbedAuthor
}

export interface HackathonInteractionDeps {
  /** Schedule the job after the response (route: after()). Must not block. */
  defer: (job: HackathonJob) => void
  /** Autocomplete: upcoming hackathons, or teams taking members, matching the query. */
  choices?: (kind: 'hackathon' | 'team', query: string) => Promise<Array<{ name: string; value: string }>>
}

export const isHackathonInteraction = (i: Interaction): boolean => (i.data?.custom_id ?? '').startsWith('hk:')

const say = (content: string): InteractionResponse => ({
  type: ResponseType.CHANNEL_MESSAGE,
  data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } },
})

/** Parse a button id. Null for anything malformed. */
export function parseHackathonButton(customId: string): HackathonAction | { kind: 'new'; hackathonId: string } | null {
  const a = ANSWER.exec(customId)
  if (a) return { kind: 'answer', teamId: a[2], discordId: a[3], accept: a[1] === 'acc' }
  const m = BUTTON.exec(customId)
  if (!m) return null
  switch (m[1]) {
    case 'in':
      return { kind: 'interest', hackathonId: m[2], looking: false }
    case 'lft':
      return { kind: 'interest', hackathonId: m[2], looking: true }
    case 'new':
      return { kind: 'new', hackathonId: m[2] }
    case 'teams':
      return { kind: 'teams', hackathonId: m[2] }
    case 'join':
      return { kind: 'join', teamId: m[2] }
    default:
      return { kind: 'leave', teamId: m[2] }
  }
}

/** The "Start a team" form. */
export function startTeamModal(hackathonId: string): InteractionResponse {
  return {
    type: ResponseType.MODAL,
    data: {
      custom_id: `hk:newm:${hackathonId}`,
      title: 'Start a hackathon team',
      components: [
        { type: 1, components: [{ type: 4, custom_id: TEAM_NAME_INPUT, style: 1, label: 'Team name', min_length: 2, max_length: 60, required: true }] },
        { type: 1, components: [{ type: 4, custom_id: TEAM_PITCH_INPUT, style: 2, label: 'What will you build? Who do you need?', max_length: 500, required: false }] },
      ],
    },
  }
}

function deferJob(i: Interaction, userId: string, action: HackathonAction, command: boolean, deps: HackathonInteractionDeps, author?: EmbedAuthor): InteractionResponse {
  if (!i.application_id || !i.token) return say('Could not start that. Please try again.')
  deps.defer({ action, discordId: userId, command, applicationId: i.application_id, token: i.token, ...(author ? { author } : {}) })
  // "Thinking..." (only you see it); the answer is edited in.
  return { type: ResponseType.DEFERRED_CHANNEL_MESSAGE, data: { flags: EPHEMERAL } }
}

export function handleHackathonButton(i: Interaction, userId: string, deps: HackathonInteractionDeps, author?: EmbedAuthor): InteractionResponse {
  const parsed = parseHackathonButton(i.data?.custom_id ?? '')
  if (!parsed) return say('That button is out of date.')
  // The form needs no lookup: the checks run when it is sent.
  if (parsed.kind === 'new') return startTeamModal(parsed.hackathonId)
  return deferJob(i, userId, parsed, false, deps, author)
}

const inputValue = (i: Interaction, id: string) => i.data?.components?.flatMap((r) => r.components ?? []).find((c) => c.custom_id === id)?.value

export function handleHackathonModal(i: Interaction, userId: string, deps: HackathonInteractionDeps, author?: EmbedAuthor): InteractionResponse {
  const m = MODAL.exec(i.data?.custom_id ?? '')
  if (!m) return say('That form is out of date.')
  const name = String(inputValue(i, TEAM_NAME_INPUT) ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
  if (name.length < 2) return say('Give the team a name (2 to 60 characters).')
  const pitch = String(inputValue(i, TEAM_PITCH_INPUT) ?? '').replace(/\s+/g, ' ').trim().slice(0, 500)
  return deferJob(i, userId, { kind: 'create', hackathonId: m[1], name, pitch: pitch || null }, false, deps, author)
}

type Option = { name: string; type: number; value?: unknown; focused?: boolean; options?: Option[] }

const idOpt = (opts: Option[] | undefined, name: string) => {
  const v = opts?.find((o) => o.name === name)?.value
  return typeof v === 'string' && new RegExp(`^${ID}$`).test(v) ? v : null
}

/** /hackathon list | in | teams, /hackathon team create | join | leave. */
export function handleHackathonCommand(i: Interaction, userId: string, deps: HackathonInteractionDeps, author?: EmbedAuthor): InteractionResponse {
  const top = i.data?.options?.[0] as Option | undefined
  const pickHackathon = 'Pick a hackathon from the list.'
  if (top?.name === 'team') {
    const sub = top.options?.[0]
    const opts = sub?.options
    if (sub?.name === 'create') {
      const hackathonId = idOpt(opts, 'hackathon')
      if (!hackathonId) return say(pickHackathon)
      const name = String(opts?.find((o) => o.name === 'name')?.value ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
      if (name.length < 2) return say('Give the team a name (2 to 60 characters).')
      const pitchRaw = opts?.find((o) => o.name === 'pitch')?.value
      const pitch = typeof pitchRaw === 'string' ? pitchRaw.replace(/\s+/g, ' ').trim().slice(0, 500) : ''
      return deferJob(i, userId, { kind: 'create', hackathonId, name, pitch: pitch || null }, true, deps, author)
    }
    if (sub?.name === 'join') {
      const teamId = idOpt(opts, 'team')
      if (!teamId) return say('Pick a team from the list.')
      return deferJob(i, userId, { kind: 'join', teamId }, true, deps, author)
    }
    if (sub?.name === 'leave') {
      const hackathonId = idOpt(opts, 'hackathon')
      if (!hackathonId) return say(pickHackathon)
      return deferJob(i, userId, { kind: 'leaveOn', hackathonId }, true, deps, author)
    }
    return say('Pick one of: team create, team join, team leave.')
  }
  if (top?.name === 'list') return deferJob(i, userId, { kind: 'list' }, true, deps, author)
  if (top?.name === 'in' || top?.name === 'teams') {
    const hackathonId = idOpt(top.options, 'hackathon')
    if (!hackathonId) return say(pickHackathon)
    if (top.name === 'teams') return deferJob(i, userId, { kind: 'teams', hackathonId }, true, deps, author)
    const looking = top.options?.find((o) => o.name === 'looking')?.value === true
    return deferJob(i, userId, { kind: 'interest', hackathonId, looking }, true, deps, author)
  }
  return say('Pick one of: list, in, teams, team create, team join, team leave.')
}

/** Autocomplete for the `hackathon` and `team` options (inside a subcommand or a subcommand group). */
export async function hackathonAutocomplete(i: Interaction, deps: HackathonInteractionDeps): Promise<InteractionResponse> {
  const empty = { type: ResponseType.AUTOCOMPLETE_RESULT, data: { choices: [] } }
  if (i.type !== InteractionType.AUTOCOMPLETE || !deps.choices) return empty
  const top = i.data?.options?.[0] as Option | undefined
  const opts = top?.name === 'team' ? top.options?.[0]?.options : top?.options
  const f = opts?.find((o) => o.focused)
  if (!f || (f.name !== 'hackathon' && f.name !== 'team')) return empty
  const choices = await deps.choices(f.name, String(f.value ?? '').slice(0, 100))
  return { type: ResponseType.AUTOCOMPLETE_RESULT, data: { choices: choices.slice(0, 25) } }
}
