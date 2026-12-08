// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { handleHackathonButton, handleHackathonCommand, handleHackathonModal, hackathonAutocomplete, isHackathonInteraction, parseHackathonButton, TEAM_NAME_INPUT, TEAM_PITCH_INPUT } from '../hackathon'
import { handleInteraction, type HandlerDeps, type Interaction } from '../handle'
import { HACKATHON_COMMAND, PEP_COMMANDS } from '../commands'

const H = 'hackathon0000000001'
const T = 'team00000000000001'
const U = '111111111111111111'
const V = '222222222222222222'
const base = { application_id: 'app', token: 'tok', guild_id: 'g1', member: { user: { id: U }, roles: [] } }
const click = (custom_id: string) => ({ ...base, type: 3, data: { custom_id } }) as unknown as Interaction
const deps = () => ({ defer: vi.fn(), choices: vi.fn(async () => [{ name: 'Pizza Hack', value: H }]) })
const flags = (r: { data?: { flags?: number } }) => r.data?.flags

describe('hk: buttons', () => {
  it('parses every button id and nothing else', () => {
    expect(parseHackathonButton(`hk:in:${H}`)).toEqual({ kind: 'interest', hackathonId: H, looking: false })
    expect(parseHackathonButton(`hk:lft:${H}`)).toEqual({ kind: 'interest', hackathonId: H, looking: true })
    expect(parseHackathonButton(`hk:new:${H}`)).toEqual({ kind: 'new', hackathonId: H })
    expect(parseHackathonButton(`hk:teams:${H}`)).toEqual({ kind: 'teams', hackathonId: H })
    expect(parseHackathonButton(`hk:join:${T}`)).toEqual({ kind: 'join', teamId: T })
    expect(parseHackathonButton(`hk:leave:${T}`)).toEqual({ kind: 'leave', teamId: T })
    expect(parseHackathonButton(`hk:acc:${T}:${V}`)).toEqual({ kind: 'answer', teamId: T, discordId: V, accept: true })
    expect(parseHackathonButton(`hk:dec:${T}:${V}`)).toEqual({ kind: 'answer', teamId: T, discordId: V, accept: false })
    for (const bad of ['hk:in:', 'hk:in:BAD-ID!', 'hk:acc:x:1', `hk:zap:${H}`, `mr:approve:1`]) expect(parseHackathonButton(bad)).toBeNull()
    expect(isHackathonInteraction(click(`hk:in:${H}`))).toBe(true)
    expect(isHackathonInteraction(click('sv:abcdefgh12:0'))).toBe(false)
  })

  it('defers at once (ephemeral, no I/O) and hands the job over', () => {
    const d = deps()
    const r = handleHackathonButton(click(`hk:lft:${H}`), U, d)
    expect(r).toEqual({ type: 5, data: { flags: 64 } })
    expect(d.defer).toHaveBeenCalledWith(expect.objectContaining({ action: { kind: 'interest', hackathonId: H, looking: true }, discordId: U, command: false, applicationId: 'app', token: 'tok' }))
  })

  it('Start a team opens the form without deferring anything', () => {
    const d = deps()
    const r = handleHackathonButton(click(`hk:new:${H}`), U, d)
    expect(r.type).toBe(9)
    expect(r.data?.custom_id).toBe(`hk:newm:${H}`)
    expect(d.defer).not.toHaveBeenCalled()
  })

  it('a stale or malformed button answers privately and schedules nothing', () => {
    const d = deps()
    const r = handleHackathonButton(click('hk:in:nope'), U, d)
    expect(r.type).toBe(4)
    expect(flags(r)).toBe(64)
    expect(d.defer).not.toHaveBeenCalled()
  })

  it('the form submit checks the name, then defers the create', () => {
    const modal = (name: string, pitch = '') =>
      ({ ...base, type: 5, data: { custom_id: `hk:newm:${H}`, components: [{ type: 1, components: [{ type: 4, custom_id: TEAM_NAME_INPUT, value: name }] }, { type: 1, components: [{ type: 4, custom_id: TEAM_PITCH_INPUT, value: pitch }] }] } }) as unknown as Interaction
    const d = deps()
    expect(handleHackathonModal(modal(' x '), U, d).type).toBe(4)
    expect(d.defer).not.toHaveBeenCalled()
    expect(handleHackathonModal(modal('  Slice  Squad ', 'agents'), U, d)).toEqual({ type: 5, data: { flags: 64 } })
    expect(d.defer.mock.calls[0][0].action).toEqual({ kind: 'create', hackathonId: H, name: 'Slice Squad', pitch: 'agents' })
  })
})

describe('/hackathon', () => {
  const cmd = (options: unknown[]) => ({ ...base, type: 2, data: { name: 'hackathon', options } }) as unknown as Interaction
  it('maps each subcommand to a deferred job marked as a command', () => {
    const d = deps()
    handleHackathonCommand(cmd([{ name: 'list', type: 1 }]), U, d)
    handleHackathonCommand(cmd([{ name: 'in', type: 1, options: [{ name: 'hackathon', type: 3, value: H }, { name: 'looking', type: 5, value: true }] }]), U, d)
    handleHackathonCommand(cmd([{ name: 'teams', type: 1, options: [{ name: 'hackathon', type: 3, value: H }] }]), U, d)
    handleHackathonCommand(cmd([{ name: 'team', type: 2, options: [{ name: 'create', type: 1, options: [{ name: 'hackathon', type: 3, value: H }, { name: 'name', type: 3, value: 'Slice Squad' }] }] }]), U, d)
    handleHackathonCommand(cmd([{ name: 'team', type: 2, options: [{ name: 'join', type: 1, options: [{ name: 'team', type: 3, value: T }] }] }]), U, d)
    handleHackathonCommand(cmd([{ name: 'team', type: 2, options: [{ name: 'leave', type: 1, options: [{ name: 'hackathon', type: 3, value: H }] }] }]), U, d)
    expect(d.defer.mock.calls.map((c) => c[0].action)).toEqual([
      { kind: 'list' },
      { kind: 'interest', hackathonId: H, looking: true },
      { kind: 'teams', hackathonId: H },
      { kind: 'create', hackathonId: H, name: 'Slice Squad', pitch: null },
      { kind: 'join', teamId: T },
      { kind: 'leaveOn', hackathonId: H },
    ])
    expect(d.defer.mock.calls.every((c) => c[0].command === true)).toBe(true)
  })

  it('a typed (not picked) hackathon is refused without deferring', () => {
    const d = deps()
    const r = handleHackathonCommand(cmd([{ name: 'teams', type: 1, options: [{ name: 'hackathon', type: 3, value: 'Pizza Hack' }] }]), U, d)
    expect(r.type).toBe(4)
    expect(d.defer).not.toHaveBeenCalled()
  })

  it('autocomplete finds the focused option inside a subcommand group', async () => {
    const d = deps()
    const i = { ...base, type: 4, data: { name: 'hackathon', options: [{ name: 'team', type: 2, options: [{ name: 'join', type: 1, options: [{ name: 'team', type: 3, value: 'sli', focused: true }] }] }] } } as unknown as Interaction
    const r = await hackathonAutocomplete(i, d)
    expect(d.choices).toHaveBeenCalledWith('team', 'sli')
    expect(r.data?.choices).toEqual([{ name: 'Pizza Hack', value: H }])
  })

  it('is defined but not registered yet (registering is a separate rollout step)', () => {
    expect(HACKATHON_COMMAND.name).toBe('hackathon')
    expect(PEP_COMMANDS.map((c) => c.name as string)).not.toContain('hackathon')
  })
})

describe('routing through handleInteraction', () => {
  const hd = (hackathon?: ReturnType<typeof deps>) => ({ guildId: 'g1', hackathon }) as unknown as HandlerDeps
  it('hk: buttons, the form and /hackathon reach the hackathon handler', async () => {
    const d = deps()
    expect(await handleInteraction(click(`hk:teams:${H}`), hd(d))).toEqual({ type: 5, data: { flags: 64 } })
    const modal = { ...base, type: 5, data: { custom_id: `hk:newm:${H}`, components: [{ type: 1, components: [{ type: 4, custom_id: TEAM_NAME_INPUT, value: 'Crust' }] }] } } as unknown as Interaction
    expect((await handleInteraction(modal, hd(d))).type).toBe(5)
    const command = { ...base, type: 2, data: { name: 'hackathon', options: [{ name: 'list', type: 1 }] } } as unknown as Interaction
    expect((await handleInteraction(command, hd(d))).type).toBe(5)
    expect(d.defer).toHaveBeenCalledTimes(3)
  })

  it('without the deps (feature not wired) the button is unknown', async () => {
    const r = await handleInteraction(click(`hk:teams:${H}`), hd(undefined))
    expect(r.type).toBe(4)
    expect(JSON.stringify(r.data)).toContain('Unknown button.')
  })
})
