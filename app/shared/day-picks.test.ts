// The day's picked set. Ways it could fail, written first:
//  1. a set holds more than 5 cards, a question or card shows twice across the sets, or a set doesn't parse;
//  2. a readable tool gets no card in the first set while another tool gets two, or an unreadable tool gets one;
//  3. a lead whose area has a card on Today shows anyway, or a starter of such an area shows before the tool's other
//     questions;
//  4. a short day leaves the first set short when the readable tools' starters could fill it, or a lead is lost;
//  5. the middle card isn't the strongest (the first open lead, else the store's first starter);
//  6. the same run gives different sets (a refresh would deal new cards), or the routine isn't one the tools can run.
import { fc, it as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { LEAD_KINDS, PicksSchema } from './contract/picks.ts'
import type { PickCard } from './contract/picks.ts'
import { AREAS } from './contract/today-kinds.ts'
import type { MorningCheckLead } from './contract/today.ts'
import { dayPicks } from './day-picks.ts'
import { LEADS, ROUTINES, STARTER_TOOLS, STARTERS, routineCard } from './picks.ts'

const lead = (kind: MorningCheckLead['kind'], fact = `Fact about ${kind}.`, value: string | null = null): MorningCheckLead => ({ kind, tool: 'shopify', fact, value })
const RUN = 'routine-morning-check|2026-12-14|06:00'
const questions = (set: readonly PickCard[]) => set.filter(c => c.kind !== 'routine')
const middle = (set: readonly PickCard[]) => { const q = questions(set); return q[Math.floor(q.length / 2)]! }

describe('examples', () => {
  it('four readable tools: the store lead in the middle, one starter for each other tool, then the Monday review', () => {
    const picks = dayPicks({ leads: [lead('sales-change', '$18,420 this week against $16,390 last week.', '12.4%'), lead('sell-out-soon')], skipAreas: [], readable: ['slack', 'stripe', 'klaviyo', 'shopify'], fromRun: RUN })!
    expect(picks.fromRun).toBe(RUN)
    const [first] = picks.sets
    expect(first!.map(c => [c.id, c.tool])).toEqual([
      ['starter:klaviyo:0', 'klaviyo'], ['starter:stripe:0', 'stripe'], ['lead:sales-change', 'shopify'], ['starter:slack:0', 'slack'], ['routine:monday-review', null],
    ])
    expect(first![2]).toMatchObject({ kind: 'lead', tag: 'Shopify', question: 'What drove the 12.4% change in sales this week?', fact: '$18,420 this week against $16,390 last week.' })
    // The second lead leads the first Shuffle set, with the next routine the tools can run.
    expect(middle(picks.sets[1]!).id).toBe('lead:sell-out-soon')
    expect(picks.sets[1]!.at(-1)!.id).toBe('routine:sell-out-daily')
  })

  it('Shopify alone: its leads strongest in the middle, shown by topic, and its starters fill the next sets', () => {
    const picks = dayPicks({ leads: [lead('refunds-rising', 'Summit Fleece: 9 refunds this week against 4 last week.'), lead('sales-change'), lead('slow-stock'), lead('repeat-customers'), lead('order-value')], skipAreas: [], readable: ['shopify'], fromRun: RUN })!
    expect(picks.sets[0]!.map(c => [c.id, c.kind, c.tag])).toEqual([
      ['lead:slow-stock', 'topic', 'Stock'], ['lead:sales-change', 'topic', 'Sales'], ['lead:refunds-rising', 'topic', 'Refunds'], ['lead:repeat-customers', 'topic', 'Customers'], ['routine:monday-review', 'routine', 'Routine'],
    ])
    expect(picks.sets[0]![2]!.question).toBe('Which products are being refunded more than usual?')
    // The fifth lead, then the starters no lead already asks (orders and stock; sales and refunds have leads).
    expect(picks.sets[1]!.map(c => c.id)).toEqual(['starter:shopify:1', 'lead:order-value', 'starter:shopify:2', 'routine:sell-out-daily'])
    expect(picks.sets).toHaveLength(2)
  })

  it("leaves out a lead of an area with a card on Today and a starter a lead already asks, and asks that area's starter last", () => {
    const picks = dayPicks({ leads: [lead('sell-out-soon'), lead('orders-waiting'), lead('sales-change')], skipAreas: ['Stock'], readable: ['shopify', 'stripe'], fromRun: RUN })!
    expect(picks.sets.map(s => s.map(c => c.id))).toEqual([
      ['starter:stripe:0', 'lead:sales-change', 'lead:orders-waiting', 'starter:stripe:1', 'routine:monday-review'],
      ['starter:stripe:2', 'starter:shopify:3', 'starter:shopify:2', 'routine:sell-out-daily'],
    ])
  })

  it('every area on Today and no lead left: their starters still fill the first set rather than leave it empty', () => {
    const picks = dayPicks({ leads: [lead('sell-out-soon')], skipAreas: ['Orders', 'Stock', 'Money'], readable: ['shopify'], fromRun: RUN })!
    expect(picks.sets).toHaveLength(1)
    expect(questions(picks.sets[0]!).map(c => c.id).sort()).toEqual(['starter:shopify:0', 'starter:shopify:1', 'starter:shopify:2', 'starter:shopify:3'])
    expect(picks.sets[0]!.flat().map(c => c.id)).not.toContain('lead:sell-out-soon')
  })

  it('no readable tool with questions: none', () => {
    expect(dayPicks({ leads: [lead('sales-change')], skipAreas: [], readable: [], fromRun: RUN })).toBeNull()
    expect(dayPicks({ leads: [lead('sales-change')], skipAreas: [], readable: ['mcp:helpdesk', 'xero'], fromRun: RUN })).toBeNull()
  })

  it('a lead of a tool that is not readable is left out', () => {
    const picks = dayPicks({ leads: [lead('sales-change')], skipAreas: [], readable: ['stripe'], fromRun: RUN })!
    expect(picks.sets.flat().every(c => c.tool !== 'shopify')).toBe(true)
  })
})

const anyLeads = fc.uniqueArray(fc.constantFrom(...LEAD_KINDS), { maxLength: LEAD_KINDS.length })
  .chain(kinds => fc.tuple(...kinds.map(k => fc.record({ kind: fc.constant(k), tool: fc.constant(LEADS[k].tool), fact: fc.string({ minLength: 1, maxLength: 20 }), value: fc.option(fc.string({ minLength: 1, maxLength: 12 }), { nil: null }) }))))
const anyInput = fc.record({
  leads: anyLeads,
  skipAreas: fc.subarray([...AREAS]),
  readable: fc.subarray([...STARTER_TOOLS, 'amazon', 'mcp:helpdesk']),
})

describe('any run', () => {
  prop.prop([anyInput])('sets of at most 5 cards that parse, with no card or question twice (failure 1)', input => {
    const picks = dayPicks({ ...input, fromRun: RUN })
    if (picks === null) return
    expect(PicksSchema.safeParse(picks).success).toBe(true)
    for (const set of picks.sets) expect(set.length).toBeGreaterThanOrEqual(1)
    for (const set of picks.sets) expect(set.length).toBeLessThanOrEqual(5)
    const all = picks.sets.flat()
    expect(new Set(all.map(c => c.id)).size).toBe(all.length)
    expect(new Set(all.map(c => c.question)).size).toBe(all.length)
  })

  prop.prop([anyInput])('the first set gives each readable tool a card before any tool a second, and no other tool one (failure 2)', input => {
    const picks = dayPicks({ ...input, fromRun: RUN })
    const tools = STARTER_TOOLS.filter(t => input.readable.includes(t))
    expect(picks === null).toBe(tools.length === 0)
    if (picks === null) return
    const first = questions(picks.sets[0]!)
    // Four, unless the one readable tool has fewer starters (Shopify always has four questions to give).
    expect(first).toHaveLength(Math.min(4, tools.reduce((n, t) => n + STARTERS[t].length, 0)))
    // Each of the first four tools (those with leads first, by their strongest) has a card; no tool a second while one is left out.
    const shown = new Set(first.map(c => c.tool))
    expect(shown.size).toBe(Math.min(4, tools.length))
    if (tools.length >= 4) for (const t of shown) expect(first.filter(c => c.tool === t), String(t)).toHaveLength(1)
    expect(picks.sets.flat().every(c => c.tool === null || (tools as string[]).includes(c.tool))).toBe(true)
  })

  prop.prop([anyInput])("no lead of Today's areas, and their starters only after the tool's other questions (failure 3)", input => {
    const picks = dayPicks({ ...input, fromRun: RUN })
    if (picks === null) return
    const all = picks.sets.flat()
    for (const c of all.filter(x => x.id.startsWith('lead:'))) {
      const area = LEADS[c.id.slice(5) as MorningCheckLead['kind']].area
      expect(area === null || !input.skipAreas.includes(area), c.id).toBe(true)
    }
    // Shopify's starters ask what a lead kind asks: one of Today's areas is dealt no earlier than the set holding the
    // store's last other question.
    const kindOf = ['sales-change', 'orders-waiting', 'sell-out-soon', 'refunds-rising'] as const
    const today = (c: PickCard) => { const m = /^starter:shopify:(\d)$/.exec(c.id); return m !== null && input.skipAreas.includes(LEADS[kindOf[Number(m[1])]!].area!) }
    const setOf = (c: PickCard) => picks.sets.findIndex(s => s.includes(c))
    const store = all.filter(c => c.tool === 'shopify')
    const lastOther = Math.max(-1, ...store.filter(c => !today(c)).map(setOf))
    for (const c of store.filter(today)) expect(setOf(c), c.id).toBeGreaterThanOrEqual(lastOther)
  })

  prop.prop([anyInput])('every open lead shows once, and the strongest sits in the middle of the first set (failures 4 and 5)', input => {
    const picks = dayPicks({ ...input, fromRun: RUN })
    if (picks === null) return
    const shopify = input.readable.includes('shopify')
    const open = input.leads.filter(l => input.readable.includes(l.tool) && (LEADS[l.kind].area === null || !input.skipAreas.includes(LEADS[l.kind].area!)))
    const ids = picks.sets.flat().map(c => c.id)
    for (const l of open) expect(ids.filter(id => id === `lead:${l.kind}`)).toHaveLength(1)
    const want = open[0] !== undefined ? `lead:${open[0].kind}` : null
    if (want !== null) expect(middle(picks.sets[0]!).id).toBe(want)
    else if (shopify) expect(middle(picks.sets[0]!).tool).toBe('shopify')
  })

  prop.prop([anyInput])('the same run gives the same sets, and each routine is one the readable tools can run, once (failure 6)', input => {
    const a = dayPicks({ ...input, fromRun: RUN })
    expect(dayPicks({ ...input, leads: input.leads.map(l => ({ ...l })), skipAreas: [...input.skipAreas], fromRun: RUN })).toEqual(a)
    if (a === null) return
    const tools = STARTER_TOOLS.filter(t => input.readable.includes(t))
    const routines = a.sets.map(s => s.filter(c => c.kind === 'routine'))
    for (const [n, r] of routines.entries()) {
      expect(r.length).toBeLessThanOrEqual(1)
      const can = ROUTINES.filter(x => x.tools.every(t => tools.includes(t)))
      if (r[0]) expect(r[0]).toEqual(routineCard(can[n]!))
      else expect(can[n]).toBeUndefined()
      if (r[0]) expect(a.sets[n]!.at(-1)).toEqual(r[0])
    }
  })
})
