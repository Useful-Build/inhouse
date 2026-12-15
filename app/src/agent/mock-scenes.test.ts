// The demo's picks are the server's. Ways it could fail, written first:
//  1. a scenario's picks aren't what shared/day-picks.ts builds from its sample run for the tools its own data reads
//     (hand-written cards, made-up ids, wording the server never uses, or a tool the scenario doesn't read);
//  2. a lead whose area has a card on the scenario's Today shows anyway;
//  3. a set doesn't parse as the route's picks;
//  4. the busy morning's cards or picks name a tool its Tools page doesn't connect.
import { describe, expect, it } from 'vitest'
import { PicksSchema } from '../../shared/contract/picks'
import { DATA, dataFor, scenesReady } from './mock-data'
import { readableOf } from './sample-scenes'

const picks = async (scenario: 'Normal' | 'Quiet day' | 'Shopify only' | 'Busy morning') => {
  await scenesReady
  const p = dataFor(scenario).todayScene.picks
  expect(PicksSchema.safeParse(p).success, scenario).toBe(true)
  return p!
}

describe("the demo's picks (as the server builds them)", () => {
  it("Normal: the sample store reads Shopify only (its other tools have no questions yet) and Today has Orders, Stock and Money cards, so the repeat customers lead stands among Shopify's starters, by topic", async () => {
    // The title predates the other tools' questions: the sample store now reads ShipBob and Gorgias with questions too,
    // so the repeat customers lead stands in the middle beside each tool's open starter.
    const p = await picks('Normal')
    expect(p.sets[0]!.map(c => [c.id, c.kind, c.tag])).toEqual([
      ['starter:shipbob:1', 'lead', 'ShipBob'], ['starter:gorgias:0', 'lead', 'Gorgias'], ['lead:repeat-customers', 'lead', 'Shopify'], ['starter:shopify:0', 'lead', 'Shopify'], ['routine:monday-review', 'routine', 'Routine'],
    ])
    expect(p.sets[0]![2]).toMatchObject({ question: 'Who are my best repeat customers this quarter?', fact: '38 of 120 orders came from returning customers.' })
    // No lead of an area with a card on Today, in any set, and no tool the sample store doesn't read.
    expect(p.sets.flat().filter(c => c.id.startsWith('lead:')).map(c => c.id)).toEqual(['lead:repeat-customers'])
    expect(new Set(p.sets.flat().map(c => c.tool))).toEqual(new Set(['shopify', 'shipbob', 'gorgias', null]))
  })

  it('Quiet day: no cards on Today, so the four store leads show by topic, the sales change in the middle', async () => {
    // The title predates the other tools' questions: the store's two strongest leads stand in the middle, a ShipBob and a
    // Gorgias starter beside them, and the other two leads lead the next set.
    const p = await picks('Quiet day')
    expect(p.sets[0]!.map(c => [c.id, c.tag])).toEqual([
      ['starter:gorgias:0', 'Gorgias'], ['lead:orders-waiting', 'Shopify'], ['lead:sales-change', 'Shopify'], ['starter:shipbob:0', 'ShipBob'], ['routine:monday-review', 'Routine'],
    ])
    expect(p.sets[0]!.map(c => c.question).slice(1, 3)).toEqual(['Which paid orders have waited longest to ship?', 'What drove the 12.4% change in sales this week?'])
    expect(p.sets[1]!.filter(c => c.id.startsWith('lead:')).map(c => c.id)).toEqual(['lead:refunds-rising', 'lead:sell-out-soon'])
  })

  it("Shopify only: its Today's cards leave the repeat customers lead in the middle, then Shopify's starters by topic", async () => {
    const p = await picks('Shopify only')
    expect(p.sets[0]!.map(c => [c.id, c.kind, c.tag])).toEqual([
      ['starter:shopify:1', 'topic', 'Orders'], ['starter:shopify:0', 'topic', 'Sales'], ['lead:repeat-customers', 'topic', 'Customers'], ['starter:shopify:2', 'topic', 'Stock'], ['routine:monday-review', 'routine', 'Routine'],
    ])
  })
})

describe("the busy morning's tools", () => {
  it('leads from three tools, each with its figure, across sets Shuffle deals; every tool named is connected', async () => {
    const p = await picks('Busy morning')
    expect(p.sets[0]!.filter(c => c.id.startsWith('lead:')).map(c => [c.tag, c.id]).sort()).toEqual([
      ['Gorgias', 'lead:ticket-themes'], ['Shopify', 'lead:repeat-customers'], ['Triple Whale', 'lead:channel-roas'],
    ])
    expect(p.sets.length).toBeGreaterThan(1)
    const { tools, problems } = dataFor('Busy morning')
    const named = new Set([...p.sets.flat().flatMap(c => c.tool ?? []), ...problems.flatMap(x => x.logos)])
    expect([...named].filter(k => !tools.connected.includes(k))).toEqual([])
    for (const k of tools.connected) expect(tools.details[k]?.name, k).toBeTruthy()
  })
})

describe('readableOf (the server\'s rule on the demo\'s tool data)', () => {
  const live = (logo: string, over: Record<string, unknown> = {}) => ({ name: logo, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', connection: { id: `mcp:${logo}`, state: 'live', path: 'signin', trusted: false, changed: 0, logo }, ...over })
  it("names built-in tools that read and connections that are everyone's, live, not paused and of a known vendor", () => {
    const tools = {
      ...DATA.tools, connected: ['shopify', 'xero'], connection: { xero: { status: 'disconnected' as const, since: DATA.tools.lastRead.default } },
      details: {
        stripe: live('stripe'), klaviyo: live('klaviyo', { paused: true }), slack: live('slack', { connection: { ...live('slack').connection, personal: true } }),
        notion: live('notion', { connection: { ...live('notion').connection, state: 'sign_in_again' } }),
      },
    }
    expect(readableOf(tools as typeof DATA.tools)).toEqual(['shopify', 'stripe'])
  })
})
