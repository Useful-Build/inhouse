// The fixed texts behind the day's picks. Ways they could fail, written first:
//  1. a card a table makes doesn't parse as a card the client draws (a missing field, a sixth card in a set);
//  2. a lead's question takes any text from the model or the store but the sales change's unsigned percent;
//  3. a starter set repeats a question, holds more than 4 questions, puts the store anywhere but the middle, offers a
//     routine its tools can't run, or shows one tool's logo on every card;
//  4. the no-tools and unreadable sets lose their connect or fix card, or offer a routine;
//  5. a card's copy breaks the copy rules (an em dash).
import { fc, it as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { LEAD_KINDS, PickCardSchema, PicksSchema } from './contract/picks.ts'
import { LEAD_VALUE } from './contract/today-kinds.ts'
import type { PickCard } from './contract/picks.ts'
import { LEADS, ROUTINES, STARTER_TOOLS, STARTERS, TOPICS, arrange, customCard, customCards, leadCard, leadQuestion, leadValueOf, noToolsSet, routineCard, starterCard, starterSet, topicOf, unreadableSet, withTopics } from './picks.ts'

const parses = (set: readonly PickCard[]) => expect(PicksSchema.safeParse({ sets: [set], fromRun: 'run' }).success).toBe(true)
const questionOf = (c: PickCard) => c.question

describe('every card the tables make (failures 1 and 5)', () => {
  const all: PickCard[] = [
    ...LEAD_KINDS.map(kind => leadCard({ kind, tool: 'shopify', fact: 'A fact.', value: '12.4%' })),
    ...STARTER_TOOLS.flatMap(t => STARTERS[t].map((_, n) => starterCard(t, n))),
    ...ROUTINES.map(routineCard), ...Object.values(TOPICS), ...noToolsSet(), ...unreadableSet({ tool: 'shopify', name: 'Shopify', paused: false, fact: 'The login expired on Dec 12.' }),
  ]
  it('parses as a card, with no em dash in its copy', () => {
    for (const c of all) {
      expect(PickCardSchema.safeParse(c).success, c.id).toBe(true)
      expect(`${c.tag} ${c.question} ${c.fact} ${c.schedule ?? ''}`, c.id).not.toMatch(/—|–/)
    }
  })
  it('gives one id one text', () => {
    const seen = new Map<string, string>()
    for (const c of all) {
      const text = `${c.question}|${c.fact}`
      expect(seen.get(c.id) ?? text, c.id).toBe(text)
      seen.set(c.id, text)
    }
  })
})

describe('leadQuestion and leadValueOf (failure 2)', () => {
  it('names only the sales change\'s percent; every other question is the plain one, whatever value it is given', () => {
    expect(leadQuestion('sales-change', '12.4%')).toBe('What drove the 12.4% change in sales this week?')
    expect(leadQuestion('sales-change', null)).toBe('What changed in sales this week, and what drove it?')
    expect(leadQuestion('sales-change', '12.4% jump over last week')).toBe('What changed in sales this week, and what drove it?')
    expect(leadQuestion('refunds-rising', 'Summit Fleece')).toBe('Which products are being refunded more than usual?')
    expect(leadQuestion('sell-out-soon', 'Canvas Day Pack')).toBe('Which products will sell out in the next 14 days?')
  })
  it('keeps the sales change\'s percent without its sign, and nothing else, as a value', () => {
    expect(['12.4%', '+12.4%', '-8.1%', ' 3% ', '100%'].map(v => leadValueOf('sales-change', v))).toEqual(['12.4%', '12.4%', '8.1%', '3%', '100%'])
    expect(['12.45%', '1234%', '12.4', 'twelve%', '12.4% up', '', '$&%', 5].map(v => leadValueOf('sales-change', v))).toEqual(Array(8).fill(null))
    for (const kind of LEAD_KINDS.filter(k => k !== 'sales-change')) expect(leadValueOf(kind, '12.4%'), kind).toBeNull()
  })
  prop.prop([fc.constantFrom(...LEAD_KINDS), fc.option(fc.string({ maxLength: 60 }), { nil: null })])(
    'any value: the question is the plain one or the sales change\'s with an unsigned percent, and holds no other text', (kind, raw) => {
      const value = leadValueOf(kind, raw)
      const q = leadQuestion(kind, value)
      if (value === null) expect(q).toBe(LEADS[kind].plain)
      else {
        expect(kind).toBe('sales-change')
        expect(value).toMatch(LEAD_VALUE)
        expect(q).toBe(`What drove the ${value} change in sales this week?`)
      }
      // Whatever the raw value, the question with it or without is one of the kind's two fixed texts.
      expect([LEADS[kind].plain, LEADS[kind].withValue?.replace('{value}', () => value ?? '')]).toContain(leadQuestion(kind, raw))
    },
  )
})

describe('arrange', () => {
  const card = (id: string): PickCard => ({ ...TOPICS.brand, id })
  it('puts the strongest in the middle, the next leftward, the rest rightward, the routine last', () => {
    expect(arrange(['a', 'b', 'c', 'd'].map(card), card('r')).map(c => c.id)).toEqual(['c', 'b', 'a', 'd', 'r'])
    expect(arrange(['a', 'b', 'c'].map(card), null).map(c => c.id)).toEqual(['b', 'a', 'c'])
    expect(arrange(['a'].map(card), card('r')).map(c => c.id)).toEqual(['a', 'r'])
    expect(arrange([], null)).toEqual([])
  })
  prop.prop([fc.uniqueArray(fc.string({ minLength: 1, maxLength: 6 }), { maxLength: 4 })])('keeps every card, once', ids => {
    expect(arrange(ids.map(card), null).map(c => c.id).sort()).toEqual([...ids].sort())
  })
})

describe('starterSet (failure 3)', () => {
  it('four tools: one question each with the store in the middle, then the Monday review', () => {
    const set = starterSet(['slack', 'klaviyo', 'stripe', 'shopify', 'amazon'])!
    expect(set.map(c => [c.kind, c.tool])).toEqual([['lead', 'klaviyo'], ['lead', 'stripe'], ['lead', 'shopify'], ['lead', 'slack'], ['routine', null]])
    expect(set.map(questionOf)).toEqual([
      'Which Klaviyo flows bring in the most revenue?', 'Which disputes need a reply this week?', 'What changed in sales this week, and what drove it?',
      'What shipping problems did the team raise in Slack?', "Every Monday at 8, send me last week's sales and refunds.",
    ])
    parses(set)
  })
  it('Shopify alone: its four topics (Stock, Orders, Sales, Refunds) and the Monday review, no logo on every card', () => {
    const set = starterSet(['shopify', 'xero'])!
    expect(set.map(c => [c.kind, c.tag, c.icon])).toEqual([['topic', 'Stock', 'box'], ['topic', 'Orders', 'truck'], ['topic', 'Sales', 'trend'], ['topic', 'Refunds', 'return'], ['routine', 'Routine', null]])
    expect(set.every(c => c.kind === 'routine' || c.tool === 'shopify')).toBe(true)
    parses(set)
  })
  it('no tool with starter questions: none', () => {
    expect(starterSet([])).toBeNull()
    expect(starterSet(['amazon', 'xero'])).toBeNull()
  })
  prop.prop([fc.subarray([...STARTER_TOOLS, 'amazon', 'gorgias'])])('any readable tools: at most 4 questions, all different, from those tools; a routine they can run; Shopify in the middle', readable => {
    const set = starterSet(readable)
    const tools = STARTER_TOOLS.filter(t => readable.includes(t))
    if (tools.length === 0) {
      expect(set).toBeNull()
      return
    }
    parses(set!)
    const questions = set!.filter(c => c.kind !== 'routine')
    expect(questions.length).toBe(Math.min(4, tools.reduce((n, t) => n + STARTERS[t].length, 0)))
    expect(new Set(questions.map(questionOf)).size).toBe(questions.length)
    expect(questions.every(c => c.tool !== null && (tools as string[]).includes(c.tool))).toBe(true)
    const routine = set!.filter(c => c.kind === 'routine')
    expect(routine.length).toBeLessThanOrEqual(1)
    if (routine[0]) expect(ROUTINES.find(r => routineCard(r).id === routine[0]!.id)!.tools.every(t => tools.includes(t))).toBe(true)
    if (tools.includes('shopify')) expect(questions[Math.floor(questions.length / 2)]!.tool).toBe('shopify')
    // One tool's logo never sits on every question card.
    expect(questions.length < 2 || questions.some(c => c.kind === 'topic') || new Set(questions.map(c => c.tool)).size > 1).toBe(true)
  })
})

describe('withTopics and topicOf', () => {
  it("a lead's topic comes from its kind; a set with two tools keeps their logos", () => {
    expect(topicOf(leadCard({ kind: 'refunds-rising', tool: 'shopify', fact: 'f', value: null }))).toEqual({ topic: 'Refunds', icon: 'return' })
    const mixed = [starterCard('shopify', 0), starterCard('stripe', 0)]
    expect(withTopics(mixed, topicOf)).toEqual(mixed)
    expect(() => topicOf(TOPICS.brand)).toThrow(/not a lead or starter card/)
  })
})

describe('the sets with no readable tool (failure 4)', () => {
  it('no tools: Connect Shopify in the middle, no routine', () => {
    const set = noToolsSet()
    expect(set.map(c => c.kind)).toEqual(['topic', 'topic', 'connect', 'topic', 'topic'])
    expect(set[2]).toMatchObject({ tool: 'shopify', tag: 'Connect' })
    parses(set)
  })
  it('none readable: the fix (reconnect, or resume a paused tool) then what works without tools, no routine', () => {
    const set = unreadableSet({ tool: 'shopify', name: 'Shopify', paused: false, fact: 'The login expired on Dec 12.' })
    expect(set.map(c => c.kind)).toEqual(['topic', 'fix', 'topic', 'topic'])
    expect(set[1]).toMatchObject({ question: 'Shopify stopped connecting. Reconnect it to ask about your store.', fact: 'The login expired on Dec 12.', tag: 'Shopify' })
    expect(unreadableSet({ tool: 'klaviyo', name: 'Klaviyo', paused: true, fact: 'Paused in Connectors.' })[1]).toMatchObject({ id: 'fix:klaviyo', question: 'Klaviyo is paused. Resume it to ask about your store.' })
    parses(set)
  })
})

// More tools than the store. Ways it could fail, written first:
//  6. a lead names a tool its kind isn't read from, or a tool's starter or routine has no card the client can name;
//  7. a tool no table names gets a card built from anything but its saved name and about line (control characters, a
//     line too long, an empty name), a card under a key New Task can't read, or two cards for one vendor;
//  8. a card of a tool with a hyphen in its key has no topic.
describe('more tools than the store (failures 6 to 8)', () => {
  it("gives every lead kind one tool with starters, and every tool's routine only tools with starters", () => {
    for (const k of LEAD_KINDS) expect(STARTER_TOOLS, k).toContain(LEADS[k].tool)
    for (const r of ROUTINES) for (const t of r.tools) expect(STARTER_TOOLS, r.id).toContain(t)
    for (const t of STARTER_TOOLS) expect(STARTERS[t].length, t).toBeGreaterThanOrEqual(3)
    expect(leadCard({ kind: 'payout-next', tool: 'stripe', fact: 'A fact.', value: null })).toMatchObject({ tag: 'Stripe', thresholdNote: 'Next payout' })
  })
  it("builds one plain question from a saved name and about line, as one line each, cut, and never for a named tool's key", () => {
    expect(customCard({ tool: 'mcp:helpdesk', name: ' Kestrel\u0007 Desk\n', about: `A\tdesk ${'x'.repeat(200)}` })).toMatchObject({
      id: 'starter:mcp:helpdesk', kind: 'lead', tool: 'mcp:helpdesk', tag: 'Kestrel Desk', question: "What's new in Kestrel Desk this week that I should know about?",
    })
    const fact = customCard({ tool: 'mcp:helpdesk', name: 'Desk', about: `A\tdesk ${'x'.repeat(200)}` })!.fact
    expect([...fact]).toHaveLength(100)
    expect(fact.startsWith('A desk x')).toBe(true)
    expect(fact.endsWith('…')).toBe(true)
    expect(customCard({ tool: 'mcp:helpdesk', name: 'Desk', about: '' })!.fact).toBe('Reads Desk.')
    expect(customCard({ tool: 'notion', name: 'Docs', about: '' })!.id).toBe('starter:notion')
    for (const bad of [{ tool: 'stripe', name: 'Pay', about: '' }, { tool: 'mcp:Help', name: 'Desk', about: '' }, { tool: 'https://x', name: 'Desk', about: '' }, { tool: 'mcp:helpdesk', name: ' \n', about: '' }]) {
      expect(customCard(bad), JSON.stringify(bad)).toBeNull()
    }
    expect(customCards([{ tool: 'notion', name: 'A', about: '' }, { tool: 'notion', name: 'B', about: '' }]).map(c => c.tag)).toEqual(['A'])
  })
  it('a set of custom tools alone, or beside the store, holds their cards; each has a topic', () => {
    const only = starterSet([], [{ tool: 'mcp:helpdesk', name: 'Desk', about: '' }])!
    expect(only.map(c => c.id)).toEqual(['starter:mcp:helpdesk'])
    parses(only)
    const beside = starterSet(['shopify'], [{ tool: 'mcp:helpdesk', name: 'Desk', about: '' }])!
    expect(beside.filter(c => c.kind !== 'routine')).toHaveLength(4)
    expect(beside.map(c => c.id)).toContain('starter:mcp:helpdesk')
    expect(topicOf(only[0]!)).toEqual({ topic: 'Desk', icon: 'spark' })
    expect(topicOf(starterCard('triplewhale', 1))).toEqual({ topic: 'Ads', icon: 'trend' })
    expect(starterSet([], [])).toBeNull()
  })
})
