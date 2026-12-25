// What the demo agent says to a request for a routine, a question, an off-script question and a seeded one, as a unit test.
// e2e/mock-behaviour.spec.ts proved these through the browser, a page load and a
// 15 s wait per answer; the words are chosen in `buildScript`, so they are checked there. What the spec also proved and
// stays in a browser (Regenerate updating the routine, the take-back and its Undo, Try again, a chip's click) is listed in
// FEATURE_MAP.md's demo coverage map. Ways it can fail, written down first:
//  1. a question ("How much did we refund each customer last week?", "Any new skill ideas?") makes a routine or a skill;
//  2. a schedule and a time reads wrong: "morning" as PM, a polite request not counted, "o'clock" kept in the name, a
//     part of the day or a later weekday in the task taken for the schedule, a count ("at 3 orders") taken for an hour;
//  3. a schedule with no usable time makes a routine at a guessed hour instead of asking;
//  4. the off-script answer says "demo", "mock" or "sample data", loses the tools' names or its chips;
//  5. a seeded question gets the off-script answer; 6. a copied "9 AM" keeps its no-break space;
//  7. the product shots' tool link isn't stamped, isn't exactly in the text, isn't a link the product could stamp, or has
//     text touching it (which the product's check would remove), or the saved files aren't named as the product names a tool's.
import { describe, expect, it, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')
await (await import('./testing/warm-engine')).warmMockEngine()
const { buildScript, askFor } = await import('./mock-script')
const { plainSpaces } = await import('./clock')
const { whenOf } = await import('../state/derive')
const { SHOPIFY_POOL } = await import('../state/sample-questions')
const { toolLinkShape } = await import('../../shared/protocol/tool-links')
const { stepLabel } = await import('../../shared/step-label')
import type { ScriptHost } from './mock-script'
import type { MessagePart, RoutineCard } from './types'

const hostOf = (a: InstanceType<typeof MockAgent>, scenario = 'Normal'): ScriptHost => {
  const priv = a as unknown as { state: ScriptHost['state'] }
  return {
    demo: { scenario }, get state() { return priv.state }, startedAt: 0, runInfo: new Map(),
    k: { chats: a.k.chats, tools: a.read().tools, traceKey: a.k.traceKey, meName: () => 'Sam Mercer', changeSkill: () => {} },
    read: () => a.read(), commit: () => true,
  } as unknown as ScriptHost
}
const fresh = () => { store.clear(); return new MockAgent() }
const script = (q: string, scenario?: string, chatId = 'c1') => buildScript(hostOf(fresh(), scenario), q, chatId)
const textOf = (parts: MessagePart[]) => parts.map(p => (p.type === 'text' ? p.text : '')).join('\n')
const routineOf = (q: string): RoutineCard | undefined => {
  const p = script(q).parts.find((x): x is Extract<MessagePart, { type: 'routine' }> => x.type === 'routine')
  return p?.routine
}
/** The time a routine card shows, as the Routines page and the card write it ("6:00 AM"), plain spaces. */
const when = (q: string) => { const r = routineOf(q); return r ? plainSpaces(whenOf(r)) : null }

describe('a question is not a request to make a routine or a skill', () => {
  it.each([
    'How much did we refund each customer last week?',
    'Can you explain how routines run every morning at 7?',
    'Any new skill ideas?',
    // A question with a schedule's words in it is still a question, with or without its question mark.
    'What sold every morning at 6?',
    'How much did we refund every Friday at 4pm',
    'Which products sell out each weekday',
  ])('%j makes neither', q => {
    const s = script(q)
    expect(s.parts.filter(p => p.type === 'routine' || p.type === 'skill')).toEqual([])
    expect(s.after).toBeUndefined()
  })
  it('the refund question is answered without the word "routine"', () => {
    expect(textOf(script('How much did we refund each customer last week?').parts)).not.toMatch(/routine/i)
  })
})

describe('a schedule and a time make one routine, read like a person would', () => {
  it('a request for a Friday at 4pm', () => {
    const r = routineOf('Every Friday at 4pm, send me the refund totals')!
    expect([r.freq, r.day, r.time.hour, r.time.minute]).toEqual(['Weekly', 'Friday', 16, 0])
    expect(r.name).toContain('Send me the refund')
  })
  it('morning is AM and night is PM, whatever the hour; the name keeps the capitals', () => {
    expect(when('Every morning at 6, list late orders')).toContain('6:00 AM')
    expect(routineOf('Every morning at 6, list late orders')!.name).toBe('List late orders')
    expect(when('Every night at 11, check Gorgias for new tickets')).toContain('11:00 PM')
    expect(routineOf('Every night at 11, check Gorgias for new tickets')!.name).toContain('Check Gorgias for new')
  })
  it('"Can you ... ?" with a schedule is a request, not a question', () => {
    const r = routineOf('Can you send me the refund totals every Friday at 4pm?')!
    expect([r.time.hour, r.time.minute]).toEqual([16, 0])
    expect(r.name).toContain('Send me the refund')
  })
  it.each([
    // [request, time, what the name holds (it is cut to a few words)]: with no comma, a bare "at N" right after the schedule is the time.
    ['Every morning at 6 summarize refunds', '6:00 AM', 'Summarize refunds'],
    ['every night at 11 check stock', '11:00 PM', 'Check stock'],
    ['Each weekday at 8 check ShipBob stuck orders', '8:00 AM', 'Check ShipBob stuck orders'],
    ['every Monday at 9 send the weekly report', '9:00 AM', 'Send the report'],
    ['Every Monday at 7 list products under 3 weeks of stock', '7:00 AM', 'List products under'],
    // "o'clock" belongs to the time, not the name.
    ["Every day at 5 o'clock send the numbers", '5:00 PM', 'Send the numbers'],
    // A weekday the task names isn't a second schedule day; a later time doesn't win over the schedule's.
    ['every Monday at 9am send the Friday numbers', '9:00 AM', 'Send the numbers'],
    ['every day at 7 tell me what sold at 6 the night before', '7:00 AM', 'Tell me what sold'],
    // A part of the day may sit between the schedule and its time.
    ['every Monday morning at 6 run the numbers', '6:00 AM', 'Run the numbers'],
  ])('%j: %s, named %j', (q, time, name) => {
    expect(when(q)).toContain(time)
    expect(routineOf(q)!.name).toContain(name)
  })
  it('only the schedule\'s weekday counts: a weekday in the task is not a second one', () => {
    expect(routineOf('every Monday at 9am send the Friday numbers')!.day).toBe('Monday')
    expect(routineOf('every Monday at 9 send the weekly report')!.day).toBe('Monday')
  })
  it('several times a day and a day of the month read as the card and the Routines page say them', () => {
    expect(when('Every day at 8am and 2pm check the stock levels')).toBe('Every day at 8:00 AM and 2:00 PM')
    expect(when("On the 1st of every month at 9am send last month's numbers")).toBe('On the 1st of every month at 9:00 AM')
    expect(when('On the last day of every month at 5pm close the books')).toBe('On the last day of every month at 5:00 PM')
  })
})

describe('a schedule that is not clear enough is asked about, and nothing is made', () => {
  it.each([
    ['Remind me every Friday to check the refund totals', 'What time should it run?'],
    ['Every Monday at 25, check stock', 'What time should it run?'],
    // A unit or a count after the number is not an hour.
    ['Every Monday at 3 weeks of stock reorder Ridge', 'What time should it run?'],
    ['every Monday at 3 orders late email Mei', 'What time should it run?'],
    ['every Monday at 2 SKUs low reorder', 'What time should it run?'],
    // Two weekdays: a routine runs on one day of the week.
    ['every Tuesday and Thursday at 9am check payouts', 'What time should it run?'],
    ['Every day at 8am and 8:30am check the stock levels', 'at least an hour apart'],
    ['Monthly on the 29th at 9am send the numbers', 'any day from 1 to 28, or the last day'],
  ])('%j asks: %s', (q, asked) => {
    const s = script(q)
    expect(s.parts.map(p => p.type)).toEqual(['text'])
    expect(textOf(s.parts)).toContain(asked)
    expect(textOf(s.parts)).toBe(askFor(q))
  })
  it('the ask names its example with a no-break space on the screen and a plain one in a copy', () => {
    const ask = textOf(script('Remind me every Friday to check payouts').parts)
    expect(ask).toContain('"every Friday at 9\u00a0AM"')
    expect(plainSpaces(ask)).toContain('like "every Friday at 9 AM"')
    expect(plainSpaces(ask)).not.toContain('\u00a0')
  })
})

describe('an off-script question gets the answer that says what the agent can\'t read, never "sample data"', () => {
  const parts = script('What is the weather like in Lisbon?').parts
  it('one answer: the D8 words and the six tools by name', () => {
    const text = textOf(parts)
    expect(text).toContain("can't answer that from your tools yet")
    expect(text).toContain('Shopify, Amazon, ShipBob, Xero, Gorgias and Meta Ads')
    expect(text).not.toMatch(/\bdemo\b|\bmock\b|sample data/i)
  })
  it('offers three of the Shopify sample questions as chips, in the same card', () => {
    const chips = parts.find((p): p is Extract<MessagePart, { type: 'suggestions' }> => p.type === 'suggestions')
    expect(chips?.questions).toHaveLength(3)
    for (const q of chips!.questions) expect(SHOPIFY_POOL.map(x => x.text), `a chip that isn't a sample question: ${q}`).toContain(q)
  })
  it('each sample question has its own answer, never the off-script one again', () => {
    for (const { text } of SHOPIFY_POOL) {
      const answer = textOf(script(text).parts)
      expect(answer.length, text).toBeGreaterThan(20)
      expect(answer, text).not.toContain("can't answer that from your tools yet")
    }
  })
})

describe('a seeded question gets that chat\'s own answer', () => {
  it('Regenerate on the weekly numbers chat answers with its report', () => {
    const a = fresh()
    const s = buildScript(hostOf(a), "Summarize this week's numbers", 'numbers')
    expect(textOf(s.parts)).toContain('$61,840')
    expect(textOf(s.parts)).not.toMatch(/sample data|can't answer that from your tools yet/i)
  })
})

// The demo's slides ask (e2e/file-download.spec.ts) saves the deck. "weekly" in an ask is a schedule word, so the ask says
// "this week's numbers": "Make the weekly numbers into slides" asks what time a routine should run.
describe("the demo's slides ask saves a deck", () => {
  it("\"Make this week's numbers into slides\" saves weekly-numbers.pptx and asks nothing", () => {
    const s = script("Make this week's numbers into slides")
    expect(s.files?.map(f => f.name)).toEqual(['weekly-numbers.pptx'])
    expect(textOf(s.parts)).not.toContain('What time should it run?')
  })
})

describe('the product shots: what a connected media tool made, and its link', () => {
  it('stamps the one tool link it gives, spelled exactly in its text with nothing touching it, and saves the files under tool names', () => {
    const s = script('Make product shots of the Trail Shell Jacket')
    const part = s.parts[0] as Extract<MessagePart, { type: 'text' }>
    expect(part.toolLinks).toHaveLength(1)
    const link = part.toolLinks![0]!
    expect(toolLinkShape(link)).toBe(link)
    const at = part.text.indexOf(link)
    expect(at).toBeGreaterThan(0)
    expect(part.text.indexOf(link, at + 1)).toBe(-1)
    // The address closes its link, and the link ends its line.
    expect(part.text.slice(at + link.length)).toMatch(/^\)(?:\s|$)/)
    expect(s.files?.map(f => f.name)).toEqual(['brightframe-81f17b6dcb.png', 'brightframe-455835fc45.mp4', 'brightframe-c05b82409c.webm'])
    for (const f of s.files ?? []) expect(part.text).toContain(f.name)
    // A connection by address keeps the plain words in its steps, as the product's do.
    expect(s.thinking.map(stepLabel)).toEqual(['Picking the right tool', 'Using one of your tools', 'Using one of your tools'])
  })
})
