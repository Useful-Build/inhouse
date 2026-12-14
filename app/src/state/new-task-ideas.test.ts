// New Task's ideas: which set the blank page deals, from the tools read now and the day's picks. Ways it could fail,
// written first:
//  1. a state answers from the wrong trigger (picks shown while the tools load, the starter set with no tools, the
//     no-tools set beside a connected tool that can't be read);
//  2. Klaviyo or Stripe without Shopify get "once Shopify is connected" cards, or tools that can't be read get no fix;
//  3. Shopify alone shows its logo on every card instead of the topics;
//  4. the line under the title claims tools while the list is loading or failed;
//  5. a set breaks the fan (no card, more than 5, a connect or fix card beside readable tools);
//  6. the chips' "strongest first" isn't the fan's order read backwards.
import { fc, it as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import type { PickCard, Picks } from '../../shared/contract/picks'
import { STARTER_TOOLS, TOPICS, arrange, noToolsSet, starterCard, starterSet } from '../../shared/picks'
import { ideasOf, questionsOf, type IdeasInput } from './new-task-ideas'

const named = (...keys: string[]) => keys.map(key => ({ key, name: key[0]!.toUpperCase() + key.slice(1) }))
const base: IdeasInput = { list: 'ready', readable: [], empty: null, fix: null, picks: null }
const card = (id: string, extra: Partial<PickCard> = {}): PickCard =>
  ({ id, kind: 'lead', tool: 'shopify', tag: 'Shopify', question: `Question ${id}?`, fact: 'A fact.', minutes: 1, icon: null, schedule: null, ...extra })
const picks: Picks = { sets: [[card('a'), card('b'), card('c')], [card('d')]], fromRun: 'run' }

describe('the six states, each from its trigger (failures 1 and 4)', () => {
  it('while the tools load: empty slots, no line, no tools in the composer', () => {
    expect(ideasOf({ ...base, list: 'loading', picks })).toEqual({ kind: 'loading', sets: [], label: '', note: '', sub: null, tools: 'none' })
  })

  it('no tools connected: the no-tools set and "Connect tools"', () => {
    const i = ideasOf({ ...base, empty: 'none' })
    expect(i).toMatchObject({ kind: 'none', label: 'To get started', note: 'No tools needed for these', tools: 'none' })
    expect(i.sets).toEqual([noToolsSet()])
    expect(i.sub).toEqual({ lead: 'No tools are connected yet. ', link: 'Connect tools', tail: '' })
  })

  it('readable tools and the day\'s picks: the picks, every set for Shuffle, and the tools line', () => {
    const i = ideasOf({ ...base, readable: named('shopify', 'stripe', 'klaviyo', 'slack', 'gorgias'), picks })
    expect(i).toMatchObject({ kind: 'picks', label: 'For you', note: 'Picked from your tools this week', tools: 'all' })
    expect(i.sets).toBe(picks.sets)
    expect(i.sub).toEqual({ lead: 'I can work in Shopify, Stripe, Klaviyo and ', link: '2 more', tail: ' of your tools.' })
  })

  it('readable tools before the first check: the starter set, each fact saying what it reads', () => {
    const i = ideasOf({ ...base, readable: named(...STARTER_TOOLS) })
    expect(i).toMatchObject({ kind: 'starter', note: 'Your own picks come after the first check', tools: 'all' })
    expect(i.sets).toEqual([starterSet(STARTER_TOOLS)])
    const set = i.sets[0]!
    expect(set.at(-1)!.kind).toBe('routine')
    for (const c of set.slice(0, -1)) expect(c.fact).toMatch(/^(Reads|Compares|Searches) /)
  })

  it('the list failed: the starter set with no line under the title', () => {
    const i = ideasOf({ ...base, list: 'error' })
    expect(i).toMatchObject({ kind: 'starter', sub: null })
    expect(i.sets).toEqual([starterSet(STARTER_TOOLS)])
    // The picks it already holds still show.
    expect(ideasOf({ ...base, list: 'error', picks }).sets).toBe(picks.sets)
  })

  it('tools connected and none readable: the fix first (Reconnect, or Resume when paused), "Manage tools", no routine', () => {
    const lost = ideasOf({ ...base, empty: 'unreadable', fix: { tool: 'shopify', name: 'Shopify', paused: false, fact: 'The login expired on Dec 12.' } })
    expect(lost).toMatchObject({ kind: 'unreadable', label: 'While your tools are off', note: 'These work without them', tools: 'none' })
    expect(lost.sub).toEqual({ lead: "I can't read any of your tools right now. ", link: 'Manage tools', tail: '' })
    const set = lost.sets[0]!
    expect(set.filter(c => c.kind === 'fix')).toEqual([expect.objectContaining({ id: 'fix:shopify', question: 'Shopify stopped connecting. Reconnect it to ask about your store.', fact: 'The login expired on Dec 12.' })])
    expect(set.some(c => c.kind === 'routine' || c.kind === 'connect')).toBe(false)
    const paused = ideasOf({ ...base, empty: 'unreadable', fix: { tool: 'klaviyo', name: 'Klaviyo', paused: true, fact: 'An Admin paused it in Tools.' } })
    expect(paused.sets[0]!.find(c => c.kind === 'fix')!.question).toBe('Klaviyo is paused. Resume it to ask about your store.')
    // No built-in tool to fix (a connection by address that went down): what still works, still no connect card.
    expect(ideasOf({ ...base, empty: 'unreadable' }).sets).toEqual([[TOPICS.brand, TOPICS.returnsPolicy, TOPICS.description]])
  })
})

describe('the mismatches the redesign fixes (failure 2)', () => {
  it('Klaviyo or Stripe without Shopify get their own cards, never "once Shopify is connected"', () => {
    for (const tools of [['klaviyo'], ['stripe'], ['stripe', 'klaviyo']]) {
      const set = ideasOf({ ...base, readable: named(...tools) }).sets[0]!
      expect(set.filter(c => c.kind === 'lead').map(c => c.tool).every(t => tools.includes(t!)), tools.join()).toBe(true)
      expect(set.map(c => c.question).join(' ')).not.toContain('once Shopify is connected')
    }
  })

  it('a readable tool with no starter questions gets what works without tools, not the no-tools set', () => {
    const set = ideasOf({ ...base, readable: named('gorgias') }).sets[0]!
    expect(set.some(c => c.kind === 'connect')).toBe(false)
    expect(set).toContainEqual(TOPICS.brand)
  })
})

describe('Shopify alone (failure 3)', () => {
  it('shows the topics, the store note and the store\'s logo alone in the composer', () => {
    const starter = ideasOf({ ...base, readable: named('shopify') })
    expect(starter).toMatchObject({ kind: 'shopify', tools: 'shopify', note: 'Your own picks come after the first check' })
    expect(starter.sets[0]!.filter(c => c.kind !== 'routine').every(c => c.kind === 'topic')).toBe(true)
    expect(starter.sub).toEqual({ lead: 'I can work in Shopify.', link: '', tail: '' })
    expect(ideasOf({ ...base, readable: named('shopify'), picks })).toMatchObject({ kind: 'shopify', note: 'Picked from your store this week', tools: 'shopify' })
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
  // As `ideasInput` reads them: the note only once the list is read and only with no readable tool.
  }).map(i => (i.list !== 'ready' || i.readable.length > 0 ? { ...i, empty: null } : i)) as fc.Arbitrary<IdeasInput>
  prop.prop([input])('sets of 1 to 5 cards, connect and fix only with no readable tool, a line only once the list is read', i => {
    const out = ideasOf(i)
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
  prop.prop([fc.uniqueArray(ask, { minLength: 1, maxLength: 4, selector: c => c.id }), fc.boolean()])('reads `arrange` backwards, the routine left out', (questions, withRoutine) => {
    const routine = withRoutine ? card('r', { kind: 'routine', tool: null, tag: 'Routine', minutes: null, schedule: 'Every day, 9:00 AM' }) : null
    expect(questionsOf(arrange(questions, routine))).toEqual(questions)
  })
  it('leaves out connect and fix cards', () => {
    expect(questionsOf(noToolsSet()).some(c => c.kind === 'connect')).toBe(false)
  })
})
