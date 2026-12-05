// @vitest-environment node
// Mission review card buttons + Reject modal (Phase 3), through handleInteraction
// with the real canReviewMission and injected data. Never reaches Discord or a DB.
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../discord', () => ({ getUserRoles: vi.fn(async () => []) }))
vi.mock('../../db', () => ({ prisma: { appSetting: { findMany: vi.fn(async () => []) } } }))

import { handleInteraction, type HandlerDeps, type Interaction } from '../handle'
import { checkReview, type MissionReviewDeps, type ReviewDecisionJob, type ReviewTarget } from '../mission-review'
import { canReviewMission } from '../../mission-review-access'

const GUILD = '812097286003359764'
const REVIEWER = '100000000000000001'
const MEMBER = '100000000000000002'
const LEONARDO = '815269418305191946'
const DPR = '812131585327235113'
const CAPO = '839206162837798945'
const MAFIA = '823266914834841610'
const RANDOM = '999999999999999999'
const CARD = { id: '300000000000000001', channel_id: '200000000000000001' }

const target = (over: Partial<ReviewTarget> = {}): ReviewTarget => ({
  discordId: MEMBER,
  level: 3,
  status: 'PENDING',
  holdReason: null,
  reviewedBy: null,
  reviewedAt: null,
  ...over,
})

let current: ReviewTarget | null
let review: MissionReviewDeps
const decide = vi.fn<MissionReviewDeps['decide']>()
const refresh = vi.fn<NonNullable<MissionReviewDeps['refresh']>>()

beforeEach(() => {
  current = target()
  decide.mockReset()
  refresh.mockReset()
  review = {
    enabled: () => true,
    target: vi.fn(async () => current),
    canReview: (roles, level) => canReviewMission(roles, level),
    decide,
    refresh,
    appUrl: 'https://app.pizzadao.org',
  }
})

// Only what the review paths touch; everything else would throw if reached.
const deps = (): HandlerDeps => ({ guildId: GUILD, missionReview: review }) as unknown as HandlerDeps

const click = (customId: string, roles: string[], user = REVIEWER): Interaction => ({
  type: 3,
  application_id: 'app-1',
  token: 'tok-1',
  guild_id: GUILD,
  channel_id: CARD.channel_id,
  message: CARD,
  member: { user: { id: user }, roles },
  data: { custom_id: customId, component_type: 2 },
})

const modal = (customId: string, reason: string, roles: string[], user = REVIEWER): Interaction => ({
  type: 5,
  application_id: 'app-1',
  token: 'tok-1',
  guild_id: GUILD,
  message: CARD,
  member: { user: { id: user }, roles },
  data: { custom_id: customId, components: [{ type: 1, components: [{ type: 4, custom_id: 'reason', value: reason }] }] },
})

const text = (r: { data?: { embeds?: Array<{ description: string }> } }) => r.data?.embeds?.[0]?.description ?? ''

/** The interaction is answered with a deferred update, then the deferred job's check runs. */
async function deferred(i: Interaction) {
  expect(await handleInteraction(i, deps())).toEqual({ type: 6 })
  expect(decide).toHaveBeenCalledTimes(1)
  const j = decide.mock.calls[0][0] as ReviewDecisionJob
  return { job: j, check: await checkReview(j, review) }
}
const refusal = (c: Awaited<ReturnType<typeof checkReview>>) => (c.ok ? '' : `${c.headline} ${c.detail ?? ''}`)

describe('review buttons and modal submits answer before any I/O', () => {
  it('a modal submit defers without awaiting target / canReview / enabled', async () => {
    review.enabled = vi.fn(async () => true)
    review.canReview = vi.fn(async () => true)
    const res = await handleInteraction(modal('mr:reject-modal:42', 'Link is not your post', [CAPO]), deps())
    expect(res).toEqual({ type: 6 })
    expect(review.target).not.toHaveBeenCalled()
    expect(review.canReview).not.toHaveBeenCalled()
    expect(review.enabled).not.toHaveBeenCalled()
  })

  it('Release and the approve-note modal defer without a DB read', async () => {
    expect(await handleInteraction(click('mr:release:42', [CAPO]), deps())).toEqual({ type: 6 })
    const note = modal('mr:approve-modal:42', '', [CAPO])
    note.data!.components = [{ type: 1, components: [{ type: 4, custom_id: 'note', value: 'invited @friend' }] }]
    expect(await handleInteraction(note, deps())).toEqual({ type: 6 })
    expect(review.target).not.toHaveBeenCalled()
    expect(decide).toHaveBeenCalledTimes(2)
  })

  it('Approve defers even when the lookup fails (the job reports it)', async () => {
    review.target = vi.fn(async () => {
      throw new Error('db down')
    })
    expect(await handleInteraction(click('mr:approve:42', [CAPO]), deps())).toEqual({ type: 6 })
    expect(decide).toHaveBeenCalledTimes(1)
  })

  it('Approve on an already-decided card answers "Already handled" at once', async () => {
    current = target({ status: 'APPROVED', reviewedBy: '100000000000000077', reviewedAt: new Date() })
    const res = await handleInteraction(click('mr:approve:42', [CAPO]), deps())
    expect(text(res)).toMatch(/Already handled/)
    expect(refresh).toHaveBeenCalled()
    expect(decide).not.toHaveBeenCalled()
  })

  it('a failed Approve lookup on a note-required mission defers, and the job refuses without a note', async () => {
    current = target({ noteRequired: true })
    const real = review.target
    review.target = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockImplementation(real)
    const { job, check } = await deferred(click('mr:approve:42', [CAPO]))
    expect(job.reason).toBeUndefined()
    expect(refusal(check)).toMatch(/needs a note/)
  })

  it('a note-required approve with a note passes the check', async () => {
    current = target({ noteRequired: true })
    expect((await checkReview({ action: 'approve', completionId: 42, reviewerId: REVIEWER, roles: [CAPO], reason: 'invited @friend' }, review)).ok).toBe(true)
  })

  it('Reject opens the modal with no I/O at all, even for a non-reviewer', async () => {
    review.enabled = vi.fn(async () => true)
    const res = await handleInteraction(click('mr:reject:42', [RANDOM]), deps())
    expect(res.type).toBe(9)
    expect(review.target).not.toHaveBeenCalled()
    expect(review.enabled).not.toHaveBeenCalled()
  })

  it('a note-required Approve still opens the approve modal', async () => {
    current = target({ noteRequired: true })
    const res = await handleInteraction(click('mr:approve:42', [CAPO]), deps())
    expect(res.type).toBe(9)
    expect(res.data?.custom_id).toBe('mr:approve-modal:42')
    expect(decide).not.toHaveBeenCalled()
  })
})

describe('deferred check: who may review (canReviewMission with the job roles)', () => {
  const cases: Array<[string, string[], number, boolean]> = [
    ['Leonardo', [LEONARDO], 1, true],
    ['Leonardo', [LEONARDO], 7, true],
    ['Leonardo', [LEONARDO], 8, false],
    ['Dread Pizza Roberts', [DPR], 1, true],
    ['Dread Pizza Roberts', [DPR], 7, true],
    ['Dread Pizza Roberts', [DPR], 8, true],
    ['Pizza Capo', [CAPO], 3, true],
    ['Pizza Capo', [CAPO], 8, false],
    ['Pepperoni Mafia', [MAFIA], 6, true],
    ['Pepperoni Mafia', [MAFIA], 8, false],
    ['a random role', [RANDOM], 1, false],
    ['no roles', [], 1, false],
  ]

  it.each(cases)('%s on a Level %i card: %s', async (_name, roles, level, allowed) => {
    current = target({ level })
    const { job, check } = await deferred(click('mr:approve:42', roles))
    expect(job).toEqual({
      action: 'approve',
      completionId: 42,
      reviewerId: REVIEWER,
      roles,
      reason: undefined,
      applicationId: 'app-1',
      token: 'tok-1',
      card: { channelId: CARD.channel_id, messageId: CARD.id },
    })
    expect(check.ok).toBe(allowed)
    if (!allowed) {
      expect(refusal(check)).toMatch(new RegExp(`can't review Level ${level}`))
      if (level >= 8) expect(refusal(check)).toMatch(/Only Dread Pizza Roberts/)
    }
  })

  it('the same gate guards Reject (at modal submit) and Release', async () => {
    current = target({ level: 8 })
    const rej = await deferred(modal('mr:reject-modal:42', 'not valid', [CAPO]))
    expect(rej.check.ok).toBe(false)
    decide.mockReset()
    current = target({ level: 6, holdReason: 'HIGH_LEVEL' })
    const rel = await deferred(click('mr:release:42', [RANDOM]))
    expect(rel.job.action).toBe('release')
    expect(rel.check.ok).toBe(false)
  })

  it('Release on a held card by a reviewer passes the check', async () => {
    current = target({ level: 6, holdReason: 'HIGH_LEVEL' })
    const { job, check } = await deferred(click('mr:release:42', [CAPO]))
    expect(job).toMatchObject({ action: 'release', completionId: 42 })
    expect(check.ok).toBe(true)
  })
})

describe('deferred check: refusals', () => {
  it('nobody reviews their own submission, whatever their roles', async () => {
    current = target({ discordId: REVIEWER })
    for (const i of [click('mr:approve:42', [LEONARDO, DPR]), click('mr:release:42', [LEONARDO, DPR]), modal('mr:reject-modal:42', 'not good enough', [DPR])]) {
      decide.mockReset()
      expect(refusal((await deferred(i)).check)).toMatch(/your own submission/)
    }
  })

  it('a card already decided is "already handled by X" and refreshes the card', async () => {
    current = target({ status: 'APPROVED', reviewedBy: '100000000000000077', reviewedAt: new Date(1_800_000_000_000) })
    const { check } = await deferred(click('mr:release:42', [DPR]))
    expect(refusal(check)).toMatch(/Already handled/)
    expect(refusal(check)).toMatch(/already approved by <@100000000000000077>/)
    expect(refresh).toHaveBeenCalledWith(42, { channelId: CARD.channel_id, messageId: CARD.id })
  })

  it('a rejected card seen at modal submit is "already rejected by X"', async () => {
    current = target({ status: 'REJECTED', reviewedBy: '100000000000000088', reviewedAt: new Date() })
    expect(refusal((await deferred(modal('mr:reject-modal:42', 'not valid', [CAPO]))).check)).toMatch(/already rejected by <@100000000000000088>/)
  })

  it('a missing submission and a disabled feature are refused', async () => {
    current = null
    expect(refusal((await deferred(click('mr:approve:42', [DPR]))).check)).toMatch(/no longer exists/)
    decide.mockReset()
    current = target()
    review.enabled = () => false
    expect(refusal((await deferred(click('mr:approve:42', [DPR]))).check)).toMatch(/turned off/)
  })

  it('a foreign guild is refused synchronously', async () => {
    const foreign = { ...click('mr:approve:42', [DPR]), guild_id: '1' }
    expect(text(await handleInteraction(foreign, deps()))).toMatch(/only work in the PizzaDAO server/)
    expect(decide).not.toHaveBeenCalled()
  })

  it('malformed custom ids are unknown buttons', async () => {
    for (const id of ['mr:approve:x', 'mr:nuke:1', 'mr:approve:12345678901']) {
      expect(text(await handleInteraction(click(id, [DPR]), deps()))).toMatch(/Unknown button/)
    }
  })

  it('without the review deps wired, review buttons and modals are unknown', async () => {
    const bare = { guildId: GUILD } as unknown as HandlerDeps
    expect(text(await handleInteraction(click('mr:approve:42', [DPR]), bare))).toMatch(/Unknown button/)
    expect(text(await handleInteraction(modal('mr:reject-modal:42', 'nope nope', [DPR]), bare))).toMatch(/Unknown form/)
  })
})

describe('reject: modal flow', () => {
  it('Reject opens a modal asking for a reason (3 to 500 characters)', async () => {
    const res = await handleInteraction(click('mr:reject:42', [CAPO]), deps())
    expect(res.type).toBe(9)
    expect(res.data?.custom_id).toBe('mr:reject-modal:42')
    const input = (res.data?.components as Array<{ components: Array<Record<string, unknown>> }>)[0].components[0]
    expect(input).toMatchObject({ type: 4, custom_id: 'reason', min_length: 3, max_length: 500, required: true })
    expect(decide).not.toHaveBeenCalled()
  })

  it('submitting the modal defers an update and rejects with the reason', async () => {
    const res = await handleInteraction(modal('mr:reject-modal:42', '  Link is not your post  ', [CAPO]), deps())
    expect(res).toEqual({ type: 6 })
    expect(decide).toHaveBeenCalledWith({
      action: 'reject',
      completionId: 42,
      reviewerId: REVIEWER,
      roles: [CAPO],
      reason: 'Link is not your post',
      applicationId: 'app-1',
      token: 'tok-1',
      card: { channelId: CARD.channel_id, messageId: CARD.id },
    })
  })

  it('a too-short reason is refused synchronously', async () => {
    const res = await handleInteraction(modal('mr:reject-modal:42', ' no ', [CAPO]), deps())
    expect(text(res)).toMatch(/at least 3 characters/)
    expect(decide).not.toHaveBeenCalled()
  })
})
