import { describe, expect, it } from 'vitest'
import { SETTINGS, SETTING_KEYS, parseSetting } from './registry'
import { TOGGLES, resolveToggle } from './toggles'
import type { Settings } from './index'

const none = { get: () => undefined, isSet: () => false, readFailed: false, invalidKeys: [] } as unknown as Settings
const on = { get: () => true, isSet: () => true, readFailed: false, invalidKeys: [] } as unknown as Settings
const SWITCHES = SETTING_KEYS.filter((k) => k.startsWith('hackathons.') && SETTINGS[k].input.type === 'bool')

describe('hackathon settings', () => {
  it('has the expected switches, each off by default with an env kill switch', () => {
    expect([...SWITCHES].sort()).toEqual([
      'hackathons.commandEnabled',
      'hackathons.enabled',
      'hackathons.postEnabled',
      'hackathons.source.callsEnabled',
      'hackathons.source.devfolioEnabled',
      'hackathons.source.devpostEnabled',
      'hackathons.source.discordEnabled',
      'hackathons.source.ethglobalEnabled',
      'hackathons.source.telegramEnabled',
      'hackathons.teamThreadsEnabled',
      'hackathons.teamsEnabled',
    ])
    for (const key of SWITCHES) {
      expect(SETTINGS[key].default).toBe(false)
      expect(SETTINGS[key].onReadFailure).toEqual({ value: false })
      const t = TOGGLES[key as keyof typeof TOGGLES]
      expect(t.legacy(undefined)).toBe(false)
      expect(resolveToggle(key as keyof typeof TOGGLES, none, { VERCEL_ENV: 'production' })).toBe(false)
      expect(resolveToggle(key as keyof typeof TOGGLES, on, { VERCEL_ENV: 'production' })).toBe(true)
      // The env kill switch beats a saved ON, and a preview ignores saved ON.
      expect(resolveToggle(key as keyof typeof TOGGLES, on, { VERCEL_ENV: 'production', [t.env]: 'off' })).toBe(false)
      expect(resolveToggle(key as keyof typeof TOGGLES, on, { VERCEL_ENV: 'preview' })).toBe(false)
    }
  })

  it('posting has its documented env var and asks for confirmation when turned on', () => {
    expect(TOGGLES['hackathons.postEnabled'].env).toBe('HACKATHON_POST_ENABLED')
    expect(SETTINGS['hackathons.postEnabled'].confirm?.(false, true)).toMatch(/post approved hackathons/)
    expect(SETTINGS['hackathons.postEnabled'].confirm?.(true, false)).toBeNull()
  })

  it('nothing is watched, tagged or posted by default', () => {
    expect(SETTINGS['hackathons.watchChannelIds'].default).toEqual([])
    expect(SETTINGS['hackathons.privateWatchChannelIds'].default).toEqual([])
    expect(SETTINGS['hackathons.pingRoleAllowlist'].default).toEqual([])
    expect(SETTINGS['discord.hackathonsChannelId'].default).toBe('')
    expect(SETTINGS['hackathons.approverCrewId'].default).toBe('biz_dev')
    expect(SETTINGS['hackathons.maxRolePingsPerWeek'].default).toBe(3)
    expect(SETTINGS['discord.hackathonTeamsChannelId'].default).toBe('')
    expect(SETTINGS['hackathons.maxTeamSize'].default).toBe(6)
  })

  it('the team switches have their documented env vars and ask before turning on', () => {
    expect(TOGGLES['hackathons.teamsEnabled'].env).toBe('HACKATHON_TEAMS_ENABLED')
    expect(TOGGLES['hackathons.teamThreadsEnabled'].env).toBe('HACKATHON_TEAM_THREADS_ENABLED')
    expect(TOGGLES['hackathons.commandEnabled'].env).toBe('HACKATHON_COMMAND_ENABLED')
    expect(SETTINGS['hackathons.teamThreadsEnabled'].confirm?.(false, true)).toMatch(/private Discord thread/)
    expect(parseSetting('discord.hackathonTeamsChannelId', 'general').ok).toBe(false)
    expect(parseSetting('hackathons.maxTeamSize', 1).ok).toBe(false)
  })

  it('validates ids, channel names, feeds and the crew id', () => {
    expect(parseSetting('hackathons.watchChannelIds', ['123456789012345678']).ok).toBe(true)
    expect(parseSetting('hackathons.watchChannelIds', ['general']).ok).toBe(false)
    expect(parseSetting('hackathons.privateWatchChannelIds', ['123456789012345678']).ok).toBe(true)
    expect(parseSetting('hackathons.privateWatchChannelIds', ['general']).ok).toBe(false)
    expect(parseSetting('hackathons.pingRoleAllowlist', ['@everyone']).ok).toBe(false)
    expect(parseSetting('hackathons.telegramChannels', ['cryptograntwire']).ok).toBe(true)
    expect(parseSetting('hackathons.telegramChannels', ['no spaces']).ok).toBe(false)
    expect(parseSetting('hackathons.rssFeeds', ['https://a.example/feed']).ok).toBe(true)
    expect(parseSetting('hackathons.rssFeeds', ['http://a.example/feed']).ok).toBe(false)
    expect(parseSetting('hackathons.approverCrewId', 'biz_dev').ok).toBe(true)
    expect(parseSetting('hackathons.approverCrewId', 'Biz Dev').ok).toBe(false)
  })
})
