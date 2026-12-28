// New Task's ideas: which set the blank page deals, from the tools read now and the day's picks. Ways it could fail,
// written first:
//  1. a state answers from the wrong trigger (picks shown while the tools load, the starter set with no tools, the
//     no-tools set beside a connected tool that can't be read);
//  2. Klaviyo or Stripe without Shopify get "once Shopify is connected" cards, or tools that can't be read get no fix;
//  3. Shopify alone shows its logo on every card instead of the topics;
//  4. the line under the title claims tools while the list is loading or failed;
//  5. a set breaks the fan (no card, more than 5, a connect or fix card beside readable tools);
//  6. the chips' "strongest first" isn't the fan's order read backwards, or an empty set breaks them;
//  7. the morning's picks outlive the tools they ask about (a tool paused or removed since keeps its cards, a topic
//     card or a routine included);
//  8. Shopify alone says its picks are from the store when the starter questions fill most of the set;
//  9. the sales change reads "What drove the 100.0% change": no direction, a decimal, for a drop to nothing;
// 10. a lead that joins two tools shows while one of them can't be read;
// 11. a tool connected by address gets no card of its own before the first check, or one that isn't its saved line.
import { fc, it as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import type { PickCard, Picks } from '../../shared/contract/picks'
import { STARTER_TOOLS, TOPICS, arrange, customCard, leadCard, noToolsSet, starterCard, starterSet } from '../../shared/picks'
import { ideasOf, type IdeasInput } from './new-task-ideas'
import { questionsOf, saidPlainly, setsOf } from './new-task-sets'

const named = (...keys: string[]) => keys.map(key => ({ key, name: key[0]!.toUpperCase() + key.slice(1) }))
const base: IdeasInput = { list: 'ready', readable: [], custom: [], empty: null, fix: null, picks: null }
const card = (id: string, extra: Partial<PickCard> = {}): PickCard =>
  ({ id, kind: 'lead', tool: 'shopify', tag: 'Shopify', question: `Question ${id}?`, fact: 'A fact.', minutes: 1, icon: null, schedule: null, ...extra })
const picks: Picks = { sets: [[card('a'), card('b'), card('c')], [card('d')]], fromRun: 'run' }
/** The ideas with their cards dealt, as the fan shows them. */
const dealt = (i: IdeasInput) => { const out = ideasOf(i); return { ...out, sets: setsOf(out.deal) } }

describe('the six states, each from its trigger (failures 1 and 4)', () => {
  it('while the tools load: empty slots, no line, no tools in the composer', () => {
    expect(dealt({ ...base, list: 'loading', picks })).toEqual({ kind: 'loading', deal: { from: 'nothing' }, sets: [], label: '', note: '', sub: null, tools: 'none' })
  })

  it('no tools connected: the no-tools set and "Connect tools"', () => {
    const i = dealt({ ...base, empty: 'none' })
    expect(i).toMatchObject({ kind: 'none', label: 'To get started', note: 'No tools needed for these', tools: 'none' })
    expect(i.sets).toEqual([noToolsSet()])
    expect(i.sub).toEqual({ lead: 'No tools are connected yet. ', link: 'Connect tools', tail: '' })
  })

  it('readable tools and the day\'s picks: the picks, every set for Shuffle, and the tools line', () => {
    const i = dealt({ ...base, readable: named('shopify', 'stripe', 'klaviyo', 'slack', 'gorgias'), picks })
    expect(i).toMatchObject({ kind: 'picks', label: 'For you', note: 'Picked from your tools this week', tools: 'all' })
    expect(i.sets).toEqual(picks.sets)
    expect(i.sub).toEqual({ lead: 'I can work in Shopify, Stripe, Klaviyo and ', link: '2 more', tail: ' of your tools.' })
  })

  it('readable tools before the first check: the starter set, each fact saying what it reads', () => {
    const i = dealt({ ...base, readable: named(...STARTER_TOOLS) })
    expect(i).toMatchObject({ kind: 'starter', note: 'Your own picks come after the first check', tools: 'all' })
    expect(i.sets).toEqual([starterSet(STARTER_TOOLS)])
    const set = i.sets[0]!
    expect(set.at(-1)!.kind).toBe('routine')
    for (const c of set.slice(0, -1)) expect(c.fact).toMatch(/^(Reads|Compares|Searches) /)
  })

  it('the list failed: the starter set with no line under the title', () => {
    const i = dealt({ ...base, list: 'error' })
    expect(i).toMatchObject({ kind: 'starter', sub: null })
    expect(i.sets).toEqual([starterSet(STARTER_TOOLS)])
    // The picks it already holds still show.
    expect(dealt({ ...base, list: 'error', picks }).sets).toEqual(picks.sets)
  })

  it('tools connected and none readable: the fix first (Reconnect, or Resume when paused), "Manage tools", no routine', () => {
    const lost = dealt({ ...base, empty: 'unreadable', fix: { tool: 'shopify', name: 'Shopify', paused: false, fact: 'The login expired on Dec 12.' } })
    expect(lost).toMatchObject({ kind: 'unreadable', label: 'While your tools are off', note: 'These work without them', tools: 'none' })
    expect(lost.sub).toEqual({ lead: "I can't read any of your tools right now. ", link: 'Manage tools', tail: '' })
    const set = lost.sets[0]!
    expect(set.filter(c => c.kind === 'fix')).toEqual([expect.objectContaining({ id: 'fix:shopify', question: 'Shopify stopped connecting. Reconnect it to ask about your store.', fact: 'The login expired on Dec 12.' })])
    expect(set.some(c => c.kind === 'routine' || c.kind === 'connect')).toBe(false)
    const paused = dealt({ ...base, empty: 'unreadable', fix: { tool: 'klaviyo', name: 'Klaviyo', paused: true, fact: 'An Admin paused it in Connectors.' } })
    expect(paused.sets[0]!.find(c => c.kind === 'fix')!.question).toBe('Klaviyo is paused. Resume it to ask about your store.')
    // No built-in tool to fix (a connection by address that went down): what still works, still no connect card.
    expect(dealt({ ...base, empty: 'unreadable' }).sets).toEqual([[TOPICS.brand, TOPICS.returnsPolicy, TOPICS.description]])
  })
})

describe('the mismatches the redesign fixes (failure 2)', () => {
  it('Klaviyo or Stripe without Shopify get their own cards, never "once Shopify is connected"', () => {
    for (const tools of [['klaviyo'], ['stripe'], ['stripe', 'klaviyo']]) {
      const set = dealt({ ...base, readable: named(...tools) }).sets[0]!
      expect(set.filter(c => c.kind === 'lead').map(c => c.tool).every(t => tools.includes(t!)), tools.join()).toBe(true)
      expect(set.map(c => c.question).join(' ')).not.toContain('once Shopify is connected')
    }
  })

  it('a readable tool with no starter questions gets what works without tools, not the no-tools set', () => {
    const set = dealt({ ...base, readable: named('xero') }).sets[0]!
    expect(set.some(c => c.kind === 'connect')).toBe(false)
    expect(set).toContainEqual(TOPICS.brand)
  })
})

describe('Shopify alone (failure 3)', () => {
  it('shows the topics, the store note and the store\'s logo alone in the composer', () => {
    const starter = dealt({ ...base, readable: named('shopify') })
    expect(starter).toMatchObject({ kind: 'shopify', tools: 'shopify', note: 'Your own picks come after the first check' })
    expect(starter.sets[0]!.filter(c => c.kind !== 'routine').every(c => c.kind === 'topic')).toBe(true)
    expect(starter.sub).toEqual({ lead: 'I can work in Shopify.', link: '', tail: '' })
    const topics = [card('lead:sell-out-soon', { kind: 'topic', tag: 'Stock', icon: 'box' }), card('lead:orders-waiting', { kind: 'topic', tag: 'Orders', icon: 'truck' })]
    const store = dealt({ ...base, readable: named('shopify'), picks: { sets: [topics], fromRun: 'run' } })
    expect(store).toMatchObject({ kind: 'shopify', note: 'Picked from your store this week', tools: 'shopify' })
    expect(store.sets).toEqual([topics])
  })

  it("says its picks are the store's only when the check's leads fill the set (failure 8)", () => {
    const topic = (id: string) => card(id, { kind: 'topic', tag: 'Stock', icon: 'box' })
    const found = dealt({ ...base, readable: named('shopify'), picks: { sets: [[topic('lead:sell-out-soon'), topic('lead:orders-waiting'), topic('starter:shopify:0')]], fromRun: 'run' } })
    expect(found.note).toBe('Picked from your store this week')
    const filled = dealt({ ...base, readable: named('shopify'), picks: { sets: [[topic('lead:sell-out-soon'), topic('starter:shopify:0'), topic('starter:shopify:1')]], fromRun: 'run' } })
    expect(filled).toMatchObject({ kind: 'shopify', note: 'Questions for your store' })
  })

  it('picks made with more tools show no logo set: one with the store\'s logo on two cards gives way to the topics', () => {
    const i = dealt({ ...base, readable: named('shopify'), picks })
    expect(i.sets).toEqual([[card('d')]])
    const only = dealt({ ...base, readable: named('shopify'), picks: { sets: [picks.sets[0]!], fromRun: 'run' } })
    expect(only).toMatchObject({ kind: 'shopify', note: 'Your own picks come after the first check' })
    expect(only.sets[0]!.filter(c => c.kind !== 'routine').every(c => c.kind === 'topic')).toBe(true)
  })
})

describe('picks that outlive their tools (failure 7)', () => {
  const mixed: Picks = { sets: [[card('s1'), card('k1', { tool: 'klaviyo', tag: 'Klaviyo' }), card('s2')], [card('s3'), card('s4')]], fromRun: 'run' }
  it('a set asking about a tool paused or disconnected since is left out, and the rest still deal', () => {
    expect(dealt({ ...base, readable: named('shopify', 'stripe'), picks: mixed }).sets).toEqual([mixed.sets[1]])
    expect(dealt({ ...base, readable: named('shopify', 'stripe', 'klaviyo'), picks: mixed }).sets).toEqual(mixed.sets)
  })
  it('a topic card keeps its tool, and a routine needs every tool it reads', () => {
    const topic = card('t1', { kind: 'topic', tag: 'Stock', icon: 'box' })
    const routine = (id: string) => card(`routine:${id}`, { kind: 'routine', tool: null, tag: 'Routine', minutes: null, schedule: 'Every day, 9:00 AM' })
    const sets: Picks = { sets: [[topic, card('k1', { tool: 'klaviyo', kind: 'topic' })], [card('k2', { tool: 'klaviyo' }), routine('sell-out-daily')], [card('k3', { tool: 'klaviyo' }), routine('friday-refunds')], [card('k4', { tool: 'klaviyo' }), routine('gone')]], fromRun: 'run' }
    // The store disconnected: its topic and its routine go; Stripe's routine needs the store too; an unknown routine never fits.
    expect(dealt({ ...base, readable: named('klaviyo'), picks: sets }).kind).toBe('starter')
    expect(dealt({ ...base, readable: named('shopify', 'klaviyo'), picks: sets }).sets).toEqual([sets.sets[0], sets.sets[1]])
    expect(dealt({ ...base, readable: named('shopify', 'stripe', 'klaviyo'), picks: sets }).sets).toEqual(sets.sets.slice(0, 3))
  })
  it('no set fits: the starter set for the tools read now, never an empty fan', () => {
    const i = dealt({ ...base, readable: named('stripe'), picks: mixed })
    expect(i).toMatchObject({ kind: 'starter', note: 'Your own picks come after the first check' })
    expect(i.sets).toEqual([starterSet(['stripe'])])
    expect(dealt({ ...base, readable: named('stripe'), picks: { sets: [], fromRun: 'run' } }).sets).toEqual([starterSet(['stripe'])])
  })
})

describe('every answer fits the fan (failure 5)', () => {
  const tool = fc.constantFrom('shopify', 'stripe', 'klaviyo', 'slack', 'gorgias', 'mcp:desk')
  const input = fc.record({
    list: fc.constantFrom('loading', 'ready', 'error'),
    readable: fc.uniqueArray(tool, { maxLength: 6 }).map(keys => named(...keys)),
    empty: fc.constantFrom('none', 'unreadable', null),
    fix: fc.option(fc.record({ tool, name: fc.constant('Tool'), paused: fc.boolean(), fact: fc.constant('Why.') }), { nil: null }),
    picks: fc.option(fc.constant(picks), { nil: null }),
    custom: fc.constantFrom([], [{ tool: 'mcp:desk', name: 'Desk', about: 'Tickets and customers' }]),
  // As `ideasInput` reads them: the note only once the list is read and only with no readable tool.
  }).map(i => (i.list !== 'ready' || i.readable.length > 0 ? { ...i, empty: null } : i)) as fc.Arbitrary<IdeasInput>
  prop.prop([input])('sets of 1 to 5 cards, connect and fix only with no readable tool, a line only once the list is read', i => {
    const out = dealt(i)
    if (out.kind === 'loading') { expect(out.sets).toEqual([]); return }
    expect(out.sets.length).toBeGreaterThan(0)
    for (const set of out.sets) expect(set.length >= 1 && set.length <= 5).toBe(true)
    expect(out.label).not.toBe('')
    if (out.kind !== 'none' && out.kind !== 'unreadable') for (const set of out.sets) expect(set.some(c => c.kind === 'connect' || c.kind === 'fix')).toBe(false)
    if (i.list === 'error') expect(out.sub).toBeNull()
  })
})

describe('strongest first (failure 6)', () => {
  const ask = fc.integer({ min: 0, max: 99 }).map(n => starterCard('shopify', n % 4))
  prop.prop([fc.uniqueArray(ask, { minLength: 0, maxLength: 4, selector: c => c.id }), fc.boolean()])('reads `arrange` backwards, the routine left out', (questions, withRoutine) => {
    const routine = withRoutine ? card('r', { kind: 'routine', tool: null, tag: 'Routine', minutes: null, schedule: 'Every day, 9:00 AM' }) : null
    expect(questionsOf(arrange(questions, routine))).toEqual(questions)
  })
  it('an empty set (nothing dealt yet) has no questions', () => {
    expect(questionsOf([])).toEqual([])
  })
  it('leaves out connect and fix cards', () => {
    expect(questionsOf(noToolsSet()).some(c => c.kind === 'connect')).toBe(false)
  })
})

describe('the sales change said plainly (failure 9)', () => {
  const sales = (fact: string, value: string | null) => leadCard({ kind: 'sales-change', tool: 'shopify', fact, value })

  it('a drop to nothing: the direction and a whole percent, never "100.0% change"', () => {
    const c = saidPlainly(sales('$0 this week against $4,210 last week.', '100.0%'))
    expect(c).toMatchObject({ question: 'Why did sales drop 100% this week?', fact: 'Sales dropped 100%: $0 against $4,210.' })
  })

  it('a rise and a fall, each rounded from the two figures the fact gives', () => {
    expect(saidPlainly(sales('$18,420 this week against $16,390 last week.', '12.4%'))).toMatchObject({ question: 'Why did sales rise 12% this week?', fact: 'Sales rose 12%: $18,420 against $16,390.' })
    expect(saidPlainly(sales('$16,210 this week against $18,420 last week.', '12.0%'))).toMatchObject({ question: 'Why did sales drop 12% this week?', fact: 'Sales dropped 12%: $16,210 against $18,420.' })
    expect(saidPlainly(sales('$1,204.50 this week, $1,000 last week', '20.5%')).fact).toBe('Sales rose 20%: $1,204.50 against $1,000.')
  })

  it('a fact without two figures keeps its words; the question still loses its decimal', () => {
    const c = saidPlainly(sales('Sales fell sharply after the sale ended.', '12.4%'))
    expect(c).toMatchObject({ question: 'What drove the 12% change in sales this week?', fact: 'Sales fell sharply after the sale ended.' })
    // Reversed dollar order ("from $16,390 last week to $18,420 this week"): never flips a rise into a drop.
    const rev = saidPlainly(sales('Sales rose from $16,390 last week to $18,420 this week.', '12.4%'))
    expect(rev).toMatchObject({ question: 'What drove the 12% change in sales this week?', fact: 'Sales rose from $16,390 last week to $18,420 this week.' })
    // Nothing before to compare with: no percent to claim.
    expect(saidPlainly(sales('$1,200 this week against $0 last week.', null)).fact).toBe('$1,200 this week against $0 last week.')
  })

  it('touches no other card, and the dealt picks show it said plainly', () => {
    const other = card('lead:orders-waiting')
    expect(saidPlainly(other)).toBe(other)
    const plain = dealt({ ...base, readable: named('shopify', 'stripe'), picks: { sets: [[card('a'), sales('$0 this week against $900 last week.', '100.0%')]], fromRun: 'run' } })
    expect(plain.sets[0]![1]!.question).toBe('Why did sales drop 100% this week?')
  })
})

describe('a lead that joins two tools (failure 10)', () => {
  const joined = card('lead:joined', { tool: 'gorgias', also: 'loopreturns', tag: 'Gorgias and Loop', question: 'Is something wrong with the Summit Fleece zip?' })
  const sets: Picks = { sets: [[card('a'), joined], [card('b')]], fromRun: 'run' }
  it('shows only while both its tools are readable', () => {
    expect(dealt({ ...base, readable: named('shopify', 'gorgias', 'loopreturns'), picks: sets }).sets).toEqual(sets.sets)
    expect(dealt({ ...base, readable: named('shopify', 'gorgias'), picks: sets }).sets).toEqual([sets.sets[1]])
    expect(dealt({ ...base, readable: named('shopify', 'loopreturns'), picks: sets }).sets).toEqual([sets.sets[1]])
  })
})

describe('a tool connected by address (failure 11)', () => {
  const notion = { tool: 'mcp:notion', name: 'Notion', about: 'Our playbooks and how we work' }
  it('before the first check, it has its own card built from its saved about line', () => {
    const i = dealt({ ...base, readable: [...named('shopify', 'stripe'), { key: 'mcp:notion', name: 'Notion' }], custom: [notion] })
    expect(i.deal).toEqual({ from: 'starter', tools: ['shopify', 'stripe', 'mcp:notion'], custom: [notion] })
    const own = i.sets[0]!.filter(c => c.tool === 'mcp:notion')
    expect(own).toEqual([expect.objectContaining({ tag: 'Notion', fact: 'Our playbooks and how we work', question: "What's new in Notion this week that I should know about?" })])
    // The routine stays last.
    expect(i.sets[0]!.at(-1)!.kind).toBe('routine')
  })
  it('a connection of a vendor the tables name asks the named questions, not a second card', () => {
    const i = dealt({ ...base, readable: named('shopify', 'stripe'), custom: [{ tool: 'stripe', name: 'Payments', about: 'Our payments' }] })
    expect(i.sets).toEqual([starterSet(['shopify', 'stripe'])])
  })
  it("the check's picks keep its card while it reads", () => {
    const own = customCard(notion)!
    const picksWith: Picks = { sets: [[card('a'), own]], fromRun: 'run' }
    expect(dealt({ ...base, readable: [...named('shopify', 'stripe'), { key: 'mcp:notion', name: 'Notion' }], picks: picksWith }).sets).toEqual(picksWith.sets)
    expect(dealt({ ...base, readable: named('shopify', 'stripe'), picks: picksWith }).kind).toBe('starter')
  })
})
