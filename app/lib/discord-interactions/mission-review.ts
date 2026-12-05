/**
 * Review-card buttons and the Reject modal (plans/mission-verification.md
 * §5.2). Pure apart from the injected deps, like the rest of handle.ts.
 *
 *   mr:approve:<id> / mr:release:<id>   a deferred update (type 6) at once; the checks
 *                                       and the decision run in after() (deps.decide)
 *   mr:reject:<id>                      open a modal asking for a reason (no I/O)
 *   mr:reject-modal:<id> (modal submit) a deferred update at once; checks and
 *                                       rejection in after()
 *
 * Discord allows 3 s to answer, so the interaction response never waits on the
 * DB or settings (a cold start once tripped "Something went wrong" on a
 * decision that was saved). The one exception is Approve, which reads the
 * target to see whether the mission needs a note (then it opens that modal).
 * The deferred job (checkReview) checks, in order: the feature flag (missions.reviewCardsEnabled),
 * that the completion exists, canReviewMission(member.roles, level) (L1–L7:
 * Leonardo, Dread Pizza Roberts, Pizza Capo, Pepperoni Mafia; L8: Dread Pizza
 * Roberts only), not your own submission, and still PENDING. Refusals are
 * ephemeral follow-ups. The final race (two reviewers at once) is settled by the
 * conditional update in approveMission / rejectMission (./mission-verify/review-decision.ts).
 */
import type { MissionHold } from '@prisma/client'
import { InteractionType, ResponseType } from './commands'
import type { Interaction, InteractionResponse } from './handle'
import {
  APPROVE_MODAL_ID,
  APPROVE_NOTE_INPUT,
  approveModalId,
  handledText,
  REJECT_MODAL_ID,
  REJECT_REASON_INPUT,
  REVIEW_BUTTON_ID,
  rejectModalId,
  type CardRef,
  type ReviewButton,
} from '../mission-verify/review-ids'

/** What the deferred decision (../mission-verify/review-decision.ts) needs. */
export interface ReviewDecisionJob {
  action: ReviewButton
  completionId: number
  reviewerId: string
  /** Reject: the modal's reason. Approve (a note-required mission): the reviewer's note. */
  reason?: string
  /** The reviewer's guild roles at click time, for the deferred canReview check. */
  roles: string[]
  applicationId: string
  token: string
  /** The card message the interaction came from. */
  card?: CardRef
}

export interface ReviewTarget {
  discordId: string
  level: number
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  holdReason: MissionHold | null
  reviewedBy: string | null
  reviewedAt: Date | null
  /** Approving needs a note (a manual L3.1 referral): Approve opens a modal. */
  noteRequired?: boolean
}

export interface MissionReviewDeps {
  /** missions.reviewCardsEnabled (env MISSION_REVIEW_CARDS_ENABLED as fallback and kill switch). */
  enabled: () => boolean | Promise<boolean>
  target: (completionId: number) => Promise<ReviewTarget | null>
  /** canReviewMission(roles, level). */
  canReview: (roles: string[], level: number) => Promise<boolean>
  /** The level from which only Dread Pizza Roberts reviews (setting missions.dprOnlyMinLevel); omitted: 8. */
  dprOnlyMinLevel?: () => Promise<number>
  /** Schedule the decision after the response (route: after()). Must not block. */
  decide: (job: ReviewDecisionJob) => void
  /** Schedule a card refresh (a stale card was clicked). Must not block. */
  refresh?: (completionId: number, card?: CardRef) => void
  appUrl?: string
}

type Refuse = (headline: string, body?: string) => InteractionResponse

const DEFAULT_DPR_ONLY_LEVEL = 8
const TOP_LEVEL = 8

/** Refusal copy built from the setting, never a literal level. */
export function dprOnlyText(from: number): string {
  return `Only Dread Pizza Roberts reviews ${from >= TOP_LEVEL ? `Level ${TOP_LEVEL}` : `Levels ${from}-${TOP_LEVEL}`} missions.`
}

export const REJECT_REASON_MIN = 3
export const REJECT_REASON_MAX = 500

function cardOf(i: Interaction): CardRef | undefined {
  const messageId = i.message?.id
  const channelId = i.message?.channel_id ?? i.channel_id
  return messageId && channelId ? { channelId, messageId } : undefined
}

/** A refusal, as the text of an ephemeral error embed. */
export interface ReviewRefusal {
  headline: string
  detail?: string
}

/**
 * The shared checks, run in the deferred job (the interaction was already
 * answered with a type 6, because they hit the DB and settings and Discord
 * gives 3 s). Returns the target, or the refusal to send as an ephemeral follow-up.
 */
export async function checkReview(
  job: Pick<ReviewDecisionJob, 'action' | 'completionId' | 'reviewerId' | 'roles' | 'reason' | 'card'>,
  deps: Pick<MissionReviewDeps, 'enabled' | 'target' | 'canReview' | 'dprOnlyMinLevel' | 'refresh' | 'appUrl'>,
): Promise<{ ok: true; target: ReviewTarget } | ({ ok: false } & ReviewRefusal)> {
  if (!(await deps.enabled())) {
    const where = deps.appUrl ? ` Review at [${deps.appUrl.replace(/^https?:\/\//, '')}/missions](<${deps.appUrl}/missions>).` : ''
    return { ok: false, headline: 'Discord mission review is turned off.', detail: where.trim() || undefined }
  }
  const target = await deps.target(job.completionId)
  if (!target) return { ok: false, headline: 'That submission no longer exists.' }
  if (!(await deps.canReview(job.roles, target.level))) {
    const dprFrom = await (deps.dprOnlyMinLevel?.() ?? Promise.resolve(DEFAULT_DPR_ONLY_LEVEL))
    const who = target.level >= dprFrom ? dprOnlyText(dprFrom) : 'Mission reviewers are Leonardo, Dread Pizza Roberts, Pizza Capo and Pepperoni Mafia.'
    return { ok: false, headline: `You can't review Level ${target.level} missions.`, detail: who }
  }
  if (target.discordId === job.reviewerId) return { ok: false, headline: "You can't review your own submission." }
  if (target.status !== 'PENDING') {
    deps.refresh?.(job.completionId, job.card)
    return { ok: false, headline: 'Already handled.', detail: handledText(target) }
  }
  // Fail closed: the Approve button's lookup may have timed out and deferred a plain approve.
  if (job.action === 'approve' && target.noteRequired && (job.reason?.trim().length ?? 0) < REJECT_REASON_MIN) {
    return { ok: false, headline: 'This mission needs a note.', detail: 'Press Approve again.' }
  }
  return { ok: true, target }
}

const LOOKUP_TIMEOUT_MS = 1500

/** The target, or null if it is missing, throws or takes longer than the timeout. */
async function lookup(deps: MissionReviewDeps, completionId: number): Promise<ReviewTarget | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), LOOKUP_TIMEOUT_MS)
  })
  try {
    return await Promise.race([deps.target(completionId).catch(() => null), timeout])
  } finally {
    clearTimeout(timer)
  }
}

function job(i: Interaction, userId: string, completionId: number, action: ReviewDecisionJob['action'], reason?: string): ReviewDecisionJob | null {
  if (!i.application_id || !i.token) return null
  return { action, completionId, reviewerId: userId, roles: i.member?.roles ?? [], reason, applicationId: i.application_id, token: i.token, card: cardOf(i) }
}

/** A click on a review card button. */
export async function handleReviewButton(i: Interaction, userId: string, deps: MissionReviewDeps, refuse: Refuse): Promise<InteractionResponse> {
  const m = REVIEW_BUTTON_ID.exec(i.data?.custom_id ?? '')
  if (!m) return refuse('Unknown button.')
  const action = m[1] as ReviewDecisionJob['action']
  const completionId = Number(m[2])

  // Discord gives 3 s to answer, so no DB or settings read before a type 6/9
  // response; the checks run in the deferred job (checkReview). Reject opens its
  // modal at once (a non-reviewer is refused privately on submit).
  if (action === 'reject') {
    return {
      type: ResponseType.MODAL,
      data: {
        custom_id: rejectModalId(completionId),
        title: 'Reject this submission',
        components: [
          {
            type: 1,
            components: [
              {
                type: 4, // text input
                custom_id: REJECT_REASON_INPUT,
                style: 2, // paragraph
                label: 'Reason (the member sees this)',
                min_length: REJECT_REASON_MIN,
                max_length: REJECT_REASON_MAX,
                required: true,
                placeholder: 'e.g. The link is not your post.',
              },
            ],
          },
        ],
      },
    }
  }

  // The one lookup left here: a note-required mission turns Approve into a modal.
  // If it fails, times out or finds nothing, defer; the job re-checks (incl. noteRequired).
  const looked = action === 'approve' ? await lookup(deps, completionId) : null
  if (looked && looked.status !== 'PENDING') {
    deps.refresh?.(completionId, cardOf(i))
    return refuse('Already handled.', handledText(looked))
  }
  if (looked?.noteRequired) {
    return {
      type: ResponseType.MODAL,
      data: {
        custom_id: approveModalId(completionId),
        title: 'Approve: who did they invite?',
        components: [
          {
            type: 1,
            components: [
              {
                type: 4,
                custom_id: APPROVE_NOTE_INPUT,
                style: 2,
                label: 'Note (who they invited, how you checked)',
                min_length: REJECT_REASON_MIN,
                max_length: REJECT_REASON_MAX,
                required: true,
                placeholder: 'e.g. Invited @friend in March; confirmed on the community call.',
              },
            ],
          },
        ],
      },
    }
  }

  const j = job(i, userId, completionId, action)
  if (!j) return refuse('Could not record that. Please try again.')
  deps.decide(j)
  return { type: ResponseType.DEFERRED_UPDATE_MESSAGE }
}

/** The submitted Reject modal, or the Approve-with-a-note modal. */
export async function handleReviewModal(i: Interaction, userId: string, deps: MissionReviewDeps, refuse: Refuse): Promise<InteractionResponse> {
  if (i.type !== InteractionType.MODAL_SUBMIT) return refuse('Unsupported interaction.')
  const a = APPROVE_MODAL_ID.exec(i.data?.custom_id ?? '')
  if (a) {
    const completionId = Number(a[1])
    const note = modalValue(i, APPROVE_NOTE_INPUT).trim()
    if (note.length < REJECT_REASON_MIN) return refuse(`Write a note of at least ${REJECT_REASON_MIN} characters.`)
    const j = job(i, userId, completionId, 'approve', note.slice(0, REJECT_REASON_MAX))
    if (!j) return refuse('Could not record that. Please try again.')
    deps.decide(j)
    return { type: ResponseType.DEFERRED_UPDATE_MESSAGE }
  }
  const m = REJECT_MODAL_ID.exec(i.data?.custom_id ?? '')
  if (!m) return refuse('Unknown form.')
  const completionId = Number(m[1])
  const reason = modalValue(i, REJECT_REASON_INPUT).trim()
  if (reason.length < REJECT_REASON_MIN) return refuse(`Give a reason of at least ${REJECT_REASON_MIN} characters.`)
  const j = job(i, userId, completionId, 'reject', reason.slice(0, REJECT_REASON_MAX))
  if (!j) return refuse('Could not record that. Please try again.')
  deps.decide(j)
  return { type: ResponseType.DEFERRED_UPDATE_MESSAGE }
}

function modalValue(i: Interaction, customId: string): string {
  for (const row of i.data?.components ?? []) {
    for (const c of row.components ?? []) if (c.custom_id === customId && typeof c.value === 'string') return c.value
  }
  return ''
}
