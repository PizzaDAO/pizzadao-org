// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { CALL_AUTOMATION_SETTINGS, KITCHEN_POST_DEFAULT, HOSTS_CHAT_TEMPLATE_DEFAULT, parseCityTimezones } from './call-automation-settings'
import { TOGGLES } from './toggles'
import { SETTINGS } from './registry'

describe('call automation settings', () => {
  it('every new behaviour is off by default and has an env kill switch', () => {
    for (const k of ['calls.xIntentButtonsEnabled', 'calls.kitchenButtonEnabled', 'calls.liveHostsChatWaitEnabled', 'calls.liveAwakeCitiesEnabled'] as const) {
      expect(CALL_AUTOMATION_SETTINGS[k].default).toBe(false)
      expect(TOGGLES[k].env).toMatch(/^CALL_/)
      expect(TOGGLES[k].legacy(undefined)).toBe(false)
      expect(SETTINGS[k]).toBe(CALL_AUTOMATION_SETTINGS[k])
    }
  })
  it('has the documented defaults', () => {
    expect(CALL_AUTOMATION_SETTINGS['calls.kitchenChannelId'].default).toBe('')
    expect(CALL_AUTOMATION_SETTINGS['calls.kitchenPostTemplate'].default).toBe(KITCHEN_POST_DEFAULT)
    expect(CALL_AUTOMATION_SETTINGS['calls.liveHostsChatTemplate'].default).toBe(HOSTS_CHAT_TEMPLATE_DEFAULT)
    expect(CALL_AUTOMATION_SETTINGS['calls.liveHostsChatWaitMinutes'].default).toBe(15)
    expect(CALL_AUTOMATION_SETTINGS['calls.liveHostsChatWithoutTweet'].default).toBe(true)
    expect(CALL_AUTOMATION_SETTINGS['calls.liveAwakeFromHour'].default).toBe(9)
    expect(CALL_AUTOMATION_SETTINGS['calls.liveAwakeToHour'].default).toBe(22)
    expect(CALL_AUTOMATION_SETTINGS['calls.liveAwakeCityCount'].default).toBe(3)
    expect(CALL_AUTOMATION_SETTINGS['calls.liveCityTimezones'].default).toBe('')
  })
  it('rejects a bad time zone override line and accepts good ones', () => {
    const schema = CALL_AUTOMATION_SETTINGS['calls.liveCityTimezones'].schema
    expect(schema.safeParse('lisbon = Europe/Lisbon\ntokyo = Asia/Tokyo').success).toBe(true)
    expect(schema.safeParse('').success).toBe(true)
    expect(schema.safeParse('lisbon = Nope/Zone').success).toBe(false)
    expect(schema.safeParse('lisbon').success).toBe(false)
    expect([...parseCityTimezones('Lisbon = Europe/Lisbon')]).toEqual([['lisbon', 'Europe/Lisbon']])
  })
  it('bounds the window and city count', () => {
    expect(CALL_AUTOMATION_SETTINGS['calls.liveAwakeCityCount'].schema.safeParse(11).success).toBe(false)
    expect(CALL_AUTOMATION_SETTINGS['calls.liveAwakeFromHour'].schema.safeParse(24).success).toBe(false)
    expect(CALL_AUTOMATION_SETTINGS['calls.liveAwakeToHour'].schema.safeParse(24).success).toBe(true)
  })
})
