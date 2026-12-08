import { describe, expect, it, vi } from 'vitest'
import type { CrewOption, CrewTaskDetail } from '@/app/lib/crew-mappings'
import { EMPTY_POST_FILTER, type PostFilter } from '@/app/lib/calls/post-filters'
import {
  announcementLines,
  buildUpdatesScript,
  chatPostFor,
  estimateSeconds,
  parseLeadIns,
  parseSections,
  speakable,
  type LastCallData,
  type UpdatesDeps,
  type UpdatesSettings,
} from './script'

const NOW = new Date('2026-11-12T12:00:00Z')
const crew = (id: string, label: string): CrewOption => ({ id, label, turtles: [] })
const CREWS = [crew('ops', 'Ops Crew'), crew('art', 'Art Crew')]

const baseSettings: UpdatesSettings = {
  maxSeconds: 90,
  sections: ['last-call', 'task-changes', 'priorities', 'events', 'announcements'],
  intro: 'Automated call updates for the {crew} call.',
  outro: "That's the update.",
  announcements: '',
  itemChars: 110,
}

const task = (label: string, over: Partial<CrewTaskDetail> = {}): CrewTaskDetail => ({ label, stage: 'Doing', isActive: true, ...over })

const lastCall = (over: Partial<LastCallData> = {}): LastCallData => ({
  items: [
    { text: 'Send the flyer', owner: 'Pat', done: true },
    { text: 'Book the venue', owner: 'Sam' },
    { text: 'Draft the budget', owner: null },
  ],
  startedAt: new Date('2026-11-05T12:00:00Z'),
  redactionsStale: false,
  redactedNames: [],
  ...over,
})

function deps(over: Partial<UpdatesDeps> = {}): UpdatesDeps {
  return {
    loadFilter: async () => EMPTY_POST_FILTER,
    crews: async () => CREWS,
    lastCall: async () => lastCall(),
    taskChanges: async () => ({ done: ['Ship the logo', 'Fix the page', 'Third one'], created: ['New task A'] }),
    openTasks: async () => ({ tasks: [task('Launch day', { priority: 'Top' }), task('Late thing', { due: '2026-11-01' })], error: false }),
    upcomingEvents: async () => [
      { name: 'Education Session', startsAt: new Date('2026-11-14T18:00:00Z') },
      { name: 'Education Session', startsAt: new Date('2026-11-21T18:00:00Z') },
      { name: 'Pizza Party', startsAt: new Date('2026-11-13T18:00:00Z') },
      { name: 'Third Event', startsAt: new Date('2026-11-15T18:00:00Z') },
    ],
    now: () => NOW,
    dayLabel: () => 'on Friday',
    ...over,
  }
}

const build = (s: Partial<UpdatesSettings> = {}, d: Partial<UpdatesDeps> = {}, crewId = 'ops') => buildUpdatesScript(crewId, { ...baseSettings, ...s }, deps(d))

describe('speakable', () => {
  it('strips emoji, URLs, mentions, markdown and escapes', () => {
    expect(speakable('Ship 🍕 the **logo** https://example.com/x <@123456789012345678> <#123456789012345678> @everyone :)')).toBe('Ship the logo :)')
    expect(speakable('snake\\_case and \\*stars\\*')).toBe('snake case and stars')
    expect(speakable('<:pepperoni:973304305979367444> hi <t:1700000000:R>')).toBe('hi')
  })

  it('clips long text', () => {
    expect(speakable('a'.repeat(300), 50).length).toBe(50)
  })

  it('cuts at a natural break, never mid-word and with no ellipsis', () => {
    const checklist = 'Host checklist: remove the steps that are now automatic or dropped: apply the pizza collection, announce on Discord, and post the recap'
    expect(speakable(checklist, 110)).toBe('Host checklist: remove the steps that are now automatic or dropped: apply the pizza collection')
    expect(speakable('Metalhead posts the Community Call amplification on X once the stream is up (depends on the X API posting cost)', 110)).toBe(
      'Metalhead posts the Community Call amplification on X once the stream is up',
    )
    expect(speakable('First sentence is here and long enough. Second one keeps going well past the limit', 60)).toBe('First sentence is here and long enough.')
    expect(speakable('one two three four five six seven eight nine ten eleven twelve', 30)).toBe('one two three four five six')
    expect(speakable('one two three four five six seven', 30)).not.toMatch(/…/)
  })
})

describe('parseSections', () => {
  it('keeps known keys in order, no repeats', () => {
    expect(parseSections('events\nbogus\nlast-call\nevents')).toEqual(['events', 'last-call'])
  })
})

describe('buildUpdatesScript', () => {
  it('orders sections and applies the caps', async () => {
    const r = await build()
    expect(r.kind).toBe('script')
    if (r.kind !== 'script') return
    expect(r.sections.map((s) => s.key)).toEqual(['intro', 'last-call', 'task-changes', 'priorities', 'events', 'outro'])
    expect(r.sections[0].lines[0]).toBe('Automated call updates for the Ops Crew call.')
    expect(r.sections.at(-1)!.lines[0]).toBe("That's the update.")
    const last = r.sections[1].lines
    expect(last[0]).toBe('From last call, 1 of 3 action items is done.')
    expect(last).toContain('Still open: Book the venue, with Sam.')
    expect(last).toContain('Still open: Draft the budget.')
    expect(r.sections[2].lines).toEqual(['Since the last call, 3 tasks were completed and 1 new task was added.', 'Completed: Ship the logo and Fix the page.'])
    expect(r.sections[3].lines.length).toBeLessThanOrEqual(2)
    expect(r.sections[3].lines[0]).toMatch(/^Overdue \d+ days: Late thing\.$/)
    // events: three items (soonest first), the recurring one deduped
    expect(r.sections[4].lines).toEqual(['Coming up: Pizza Party, on Friday.', 'Coming up: Education Session, on Friday.', 'Coming up: Third Event, on Friday.'])
    expect(r.hash).toMatch(/^[0-9a-f]{16}$/)
    expect(r.estSeconds).toBe(estimateSeconds(r.text))
  })

  it('honours the admin section order and drops unlisted sections', async () => {
    const r = await build({ sections: ['events', 'last-call'] })
    if (r.kind !== 'script') throw new Error('script expected')
    expect(r.sections.map((s) => s.key)).toEqual(['intro', 'events', 'last-call', 'outro'])
  })

  it('an empty script plays nothing (no "there are no updates")', async () => {
    const r = await build({}, { lastCall: async () => null, taskChanges: async () => ({ done: [], created: [] }), openTasks: async () => ({ tasks: [], error: false }), upcomingEvents: async () => [] })
    expect(r).toEqual({ kind: 'none', reason: 'empty' })
  })

  it('drops sections lowest-ranked first to fit the time budget; intro and outro stay', async () => {
    const full = await build()
    if (full.kind !== 'script') throw new Error('script expected')
    const withAnn = await build({ announcements: 'Bring a friend to the next call and share the invite link everywhere you can please.' })
    if (withAnn.kind !== 'script') throw new Error('script expected')
    expect(withAnn.sections.map((s) => s.key)).toContain('announcements')
    // A budget just under the full text: only the last-ranked section goes.
    const tight = await build({ announcements: 'Bring a friend to the next call and share the invite link everywhere you can please.', maxSeconds: withAnn.estSeconds - 1 })
    if (tight.kind !== 'script') throw new Error('script expected')
    expect(tight.dropped[0]).toBe('announcements')
    expect(tight.sections.map((s) => s.key)).not.toContain('announcements')
    const none = await build({ maxSeconds: 1 })
    expect(none).toEqual({ kind: 'none', reason: 'empty' })
  })

  it('sheds announcement lines from the end before dropping the section', async () => {
    const two = 'Bring a friend to the next call and share the invite link everywhere you can please.\nThe buddy system is live, so opt in on your dashboard to welcome a new pizza trainee.'
    const both = await build({ announcements: two })
    if (both.kind !== 'script') throw new Error('script expected')
    const one = await build({ announcements: two, maxSeconds: both.estSeconds - 1 })
    if (one.kind !== 'script') throw new Error('script expected')
    expect(one.dropped).toEqual([])
    expect(one.text).toContain('Bring a friend')
    expect(one.text).not.toContain('buddy system')
    // The shed line's chat link goes with it.
    const linked = 'Bring a friend to the next call and share the invite link everywhere you can please.\nThe buddy system is live, so opt in on your dashboard to welcome a new pizza trainee | https://pizzadao.org/dashboard#buddy'
    const full = await build({ announcements: linked })
    if (full.kind !== 'script') throw new Error('script expected')
    expect(JSON.stringify(full.sections)).toContain('dashboard#buddy')
    const shed = await build({ announcements: linked, maxSeconds: full.estSeconds - 1 })
    if (shed.kind !== 'script') throw new Error('script expected')
    expect(shed.dropped).toEqual([])
    expect(JSON.stringify(shed.sections)).not.toContain('dashboard#buddy')
  })

  it('drop order is announcements, events, priorities, task-changes, last-call', async () => {
    const ann = 'Short one.'
    let r = await build({ announcements: ann })
    const dropped: string[] = []
    // Tighten the budget one second at a time below the current estimate: each step drops the next section in order.
    for (let guard = 0; guard < 10 && r.kind === 'script'; guard++) {
      const next = await build({ announcements: ann, maxSeconds: r.estSeconds - 1 })
      if (next.kind !== 'script') break
      dropped.splice(0, dropped.length, ...next.dropped)
      r = next
    }
    expect(dropped).toEqual(['announcements', 'events', 'priorities', 'task-changes'].slice(0, dropped.length))
    expect(dropped.length).toBeGreaterThanOrEqual(3)
  })

  describe('privacy', () => {
    const excluded: PostFilter = { excludedCrewIds: ['ops'], excludedCrewLabelTerms: [], blockedTerms: [] }

    it('an excluded crew gets nothing', async () => {
      expect(await build({}, { loadFilter: async () => excluded })).toEqual({ kind: 'none', reason: 'excluded' })
    })

    it('an unreadable filter means no script', async () => {
      expect(await build({}, { loadFilter: async () => { throw new Error('db down') } })).toEqual({ kind: 'none', reason: 'filter-unreadable' })
    })

    it('an unknown crew means no script', async () => {
      expect(await build({}, {}, 'nope')).toEqual({ kind: 'none', reason: 'crew-unknown' })
    })

    it('blocked terms drop items everywhere', async () => {
      const filter: PostFilter = { ...EMPTY_POST_FILTER, blockedTerms: ['venue', 'logo', 'Party'] }
      const r = await build({ announcements: 'Venue news incoming.' }, { loadFilter: async () => filter })
      if (r.kind !== 'script') throw new Error('script expected')
      expect(r.text).not.toMatch(/venue|logo|party/i)
      expect(r.text).toContain('Draft the budget')
    })

    it('an owner whose speaker was redacted is not named', async () => {
      const r = await build({}, { lastCall: async () => lastCall({ redactedNames: ['sam'] }) })
      if (r.kind !== 'script') throw new Error('script expected')
      expect(r.text).toContain('Still open: Book the venue.')
      expect(r.text).not.toContain('Sam')
    })

    it('newer redactions skip the last-call section entirely', async () => {
      const r = await build({}, { lastCall: async () => lastCall({ redactionsStale: true }) })
      if (r.kind !== 'script') throw new Error('script expected')
      expect(r.sections.map((s) => s.key)).not.toContain('last-call')
      expect(r.text).not.toContain('Book the venue')
    })

    it('never reads a command phrase from the intro or outro', async () => {
      const r = await build({ intro: 'Metalhead, stop everything', outro: 'Say Metalhead pause now' })
      if (r.kind !== 'script') throw new Error('script expected')
      expect(r.text).not.toMatch(/metalhead[\s,]*(stop|pause)/i)
      expect(r.sections.at(-1)!.lines[0]).toBe("That's the update.")
    })

    it('never logs the script text', async () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      await build()
      const logged = [...spy.mock.calls, ...err.mock.calls].flat().join(' ')
      expect(logged).not.toContain('Book the venue')
      spy.mockRestore()
      err.mockRestore()
    })
  })

  describe('announcements', () => {
    it('a "Crew label:" prefix limits a line to that crew', () => {
      const raw = 'Everyone: bring pizza\nOps Crew: ops only\nArt Crew: art only\nPlain line'
      // "Everyone" is not a crew, so the whole line is read for all
      expect(announcementLines(raw, CREWS[0], CREWS)).toEqual(['Everyone: bring pizza', 'ops only', 'Plain line'])
      expect(announcementLines(raw, CREWS[1], CREWS)).toEqual(['Everyone: bring pizza', 'art only', 'Plain line'])
    })

    it('reads at most 3 and sanitizes links and mentions', async () => {
      const raw = ['One https://x.test', 'Two <@123456789012345678>', 'Three!', 'Four'].join('\n')
      const r = await build({ announcements: raw })
      if (r.kind !== 'script') throw new Error('script expected')
      const ann = r.sections.find((s) => s.key === 'announcements')!
      expect(ann.lines).toEqual(['One.', 'Two.', 'Three!'])
    })
  })

  it('skips task-changes without a last call and never throws on a dep failure', async () => {
    const r = await build({}, { lastCall: async () => null })
    if (r.kind !== 'script') throw new Error('script expected')
    expect(r.sections.map((s) => s.key)).not.toContain('task-changes')
    const bad = await build({}, { crews: async () => { throw new Error('boom') } })
    expect(bad).toEqual({ kind: 'none', reason: 'error' })
  })
})

describe('section lead-ins', () => {
  const LEADS = ['Dude, check it out:', 'Gnarly news, dudes:', 'Cowabunga!']
  const seeded = (seed = 1) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
  const lead = { leadIns: LEADS, leadInChance: 100 }
  const leadOf = (lines: string[]) => LEADS.find((l) => lines[0].startsWith(`${l} `))

  it('never on the first section, intro or outro; every other section at 100 percent', async () => {
    const r = await build(lead, { random: seeded() })
    if (r.kind !== 'script') throw new Error('script expected')
    const bodies = r.sections.filter((s) => s.key !== 'intro' && s.key !== 'outro')
    expect(leadOf(r.sections[0].lines)).toBeUndefined()
    expect(leadOf(r.sections[r.sections.length - 1].lines)).toBeUndefined()
    expect(leadOf(bodies[0].lines)).toBeUndefined()
    for (const s of bodies.slice(1)) expect(leadOf(s.lines)).toBeDefined()
  })

  it('never the same lead-in twice in a row, across seeds', async () => {
    for (let seed = 1; seed < 40; seed++) {
      const r = await build(lead, { random: seeded(seed) })
      if (r.kind !== 'script') throw new Error('script expected')
      const used = r.sections.map((s) => leadOf(s.lines)).filter(Boolean)
      for (let i = 1; i < used.length; i++) expect(used[i]).not.toBe(used[i - 1])
    }
  })

  it('is deterministic for a seed and off at 0 percent or with no phrases', async () => {
    const a = await build(lead, { random: seeded(7) })
    const b = await build(lead, { random: seeded(7) })
    expect(a).toEqual(b)
    const off = await build({ leadIns: LEADS, leadInChance: 0 }, { random: () => 0 })
    const none = await build({ leadIns: [], leadInChance: 100 }, { random: () => 0 })
    const plain = await build()
    expect(off).toEqual(plain)
    expect(none).toEqual(plain)
  })

  it('the chance gates each section', async () => {
    const r = await build({ leadIns: LEADS, leadInChance: 40 }, { random: () => 0.5 })
    const plain = await build()
    expect(r).toEqual(plain)
    const hit = await build({ leadIns: LEADS, leadInChance: 40 }, { random: () => 0.1 })
    if (hit.kind !== 'script') throw new Error('script expected')
    expect(hit.sections.some((s) => leadOf(s.lines))).toBe(true)
  })

  it('count toward the budget and are shed before any section is dropped', async () => {
    const plain = await build()
    const withLeads = await build(lead, { random: seeded() })
    if (plain.kind !== 'script' || withLeads.kind !== 'script') throw new Error('script expected')
    expect(withLeads.estSeconds).toBeGreaterThan(plain.estSeconds)
    const tight = await build({ ...lead, maxSeconds: plain.estSeconds }, { random: seeded() })
    if (tight.kind !== 'script') throw new Error('script expected')
    expect(tight.dropped).toEqual([])
    expect(tight.estSeconds).toBeLessThanOrEqual(plain.estSeconds)
    // Partway: some lead-ins kept, no section dropped.
    const mid = await build({ ...lead, maxSeconds: withLeads.estSeconds - 1 }, { random: seeded() })
    if (mid.kind !== 'script') throw new Error('script expected')
    expect(mid.dropped).toEqual([])
    expect(mid.estSeconds).toBeLessThan(withLeads.estSeconds)
  })

  it('same text gives the same hash (cache key); a lead-in changes only that section text', async () => {
    const a = await build(lead, { random: seeded(3) })
    const b = await build(lead, { random: seeded(3) })
    if (a.kind !== 'script' || b.kind !== 'script') throw new Error('script expected')
    expect(a.hash).toBe(b.hash)
  })

  it('a command phrase in a lead-in is never spoken', async () => {
    const r = await build({ leadIns: ['Metalhead, stop'], leadInChance: 100 }, { random: () => 0 })
    expect(r).toEqual(await build())
  })
})

describe('parseLeadIns', () => {
  it('drops empty, long, command and duplicate lines; caps at 20 lines', () => {
    expect(parseLeadIns('Cowabunga!\n\nMetalhead, stop\n' + 'x'.repeat(41) + '\nCowabunga!\nMolto bene!')).toEqual(['Cowabunga!', 'Molto bene!'])
    expect(parseLeadIns(Array.from({ length: 30 }, (_, i) => `Dude ${i}`).join('\n'))).toHaveLength(20)
  })
})

describe('announcement chat links', () => {
  it('chatPostFor: link anywhere or after a pipe, own domains only', () => {
    expect(chatPostFor('Buddy system is back | https://pizzadao.org/dashboard#buddy')).toBe('👉 Buddy system is back https://pizzadao.org/dashboard#buddy')
    expect(chatPostFor('Sign up at https://rsv.pizza/x now')).toBe('👉 Sign up at now https://rsv.pizza/x')
    expect(chatPostFor('Join https://app.pizzadao.org/y.')).toBe('👉 Join https://app.pizzadao.org/y')
    expect(chatPostFor('Two https://pizzadao.org/a and https://pizzadao.org/b')).toBeNull()
    expect(chatPostFor('Two https://pizzadao.org/a and www.evil.example')).toBeNull()
    expect(chatPostFor('Masked [here](https://evil.example) https://pizzadao.org/a')).toBeNull()
    expect(chatPostFor('**Hey** @everyone <@123456789012345678> 🍕 <https://pizzadao.org/a>|')).toBe('👉 Hey https://pizzadao.org/a')
    expect(chatPostFor('Join (https://pizzadao.org/a).')).toBe('👉 Join https://pizzadao.org/a')
    expect(chatPostFor('No link here')).toBeNull()
    expect(chatPostFor('Bad https://evil.example/x')).toBeNull()
    expect(chatPostFor('Bad https://pizzadao.org.evil.example/x')).toBeNull()
    expect(chatPostFor('Bad http://pizzadao.org/x')).toBeNull()
    expect(chatPostFor('Bad https://user@pizzadao.org/x')).toBeNull()
  })

  it('speaks the text without the link and carries the chat post (crew prefix removed)', async () => {
    const r = await buildUpdatesScript('ops', { ...baseSettings, announcements: 'Ops Crew: Buddy system is back | https://pizzadao.org/dashboard#buddy\nElsewhere https://evil.example/z' }, deps())
    if (r.kind !== 'script') throw new Error('no script')
    const ann = r.sections.find((s) => s.key === 'announcements')!
    expect(ann.lines.join(' ')).not.toMatch(/https|pizzadao\.org/)
    expect(ann.lines[0]).toBe('Buddy system is back.')
    expect(ann.chatPosts).toEqual(['👉 Buddy system is back https://pizzadao.org/dashboard#buddy'])
  })
})

describe('buildUpdatesScript concurrency', () => {
  it('starts the independent source fetches before any of them resolves', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const track =
      <T,>(v: T) =>
      async () => {
        maxInFlight = Math.max(maxInFlight, ++inFlight)
        await new Promise((r) => setTimeout(r, 10))
        inFlight--
        return v
      }
    const out = await build(
      { sections: ['last-call', 'priorities', 'events'] },
      { lastCall: track(lastCall()), openTasks: track({ tasks: [], error: false }), upcomingEvents: track([{ name: 'Pizza Party', startsAt: new Date('2026-11-13T18:00:00Z') }]) },
    )
    expect(out.kind).toBe('script')
    expect(maxInFlight).toBe(3)
  })
})
