// The demo's picks are the server's. Ways it could fail, written first:
//  1. a scenario's picks aren't what shared/day-picks.ts builds from its sample run (hand-written cards, made-up ids or
//     wording the server never uses);
//  2. a lead whose area has a card on the scenario's Today shows anyway;
//  3. a set doesn't parse as the route's picks.
import { describe, expect, it } from 'vitest'
import { PicksSchema } from '../../shared/contract/picks'
import { dataFor, scenesReady } from './mock-data'

const picks = async (scenario: 'Normal' | 'Quiet day' | 'Shopify only') => {
  await scenesReady
  const p = dataFor(scenario).todayScene.picks
  expect(PicksSchema.safeParse(p).success, scenario).toBe(true)
  return p!
}
const ids = (set: readonly { id: string }[]) => set.map(c => c.id)

describe("the demo's picks (as the server builds them)", () => {
  it('Normal: Today has Orders, Stock and Money cards, so the repeat customers lead stands between the other tools\' starters', async () => {
    const p = await picks('Normal')
    expect(ids(p.sets[0]!)).toEqual(['starter:klaviyo:0', 'starter:stripe:0', 'lead:repeat-customers', 'starter:slack:0', 'routine:monday-review'])
    expect(p.sets[0]![2]).toMatchObject({ kind: 'lead', tag: 'Shopify', question: 'Who are my best repeat customers this quarter?', fact: '38 of 120 orders came from returning customers.' })
    // No lead of an area with a card on Today, in any set.
    expect(p.sets.flat().filter(c => c.id.startsWith('lead:')).map(c => c.id)).toEqual(['lead:repeat-customers'])
  })

  it('Quiet day: no cards on Today, so the four store leads show by topic, the sales change in the middle', async () => {
    const p = await picks('Quiet day')
    expect(p.sets[0]!.map(c => [c.id, c.tag])).toEqual([
      ['lead:sell-out-soon', 'Stock'], ['lead:orders-waiting', 'Orders'], ['lead:sales-change', 'Sales'], ['lead:refunds-rising', 'Refunds'], ['routine:monday-review', 'Routine'],
    ])
    expect(p.sets[0]!.map(c => c.question).slice(2, 4)).toEqual(['What drove the 12.4% change in sales this week?', 'Why are Summit Fleece refunds rising?'])
  })

  it("Shopify only: its Today's cards leave the repeat customers lead in the middle, then Shopify's starters by topic", async () => {
    const p = await picks('Shopify only')
    expect(p.sets[0]!.map(c => [c.id, c.kind, c.tag])).toEqual([
      ['starter:shopify:1', 'topic', 'Orders'], ['starter:shopify:0', 'topic', 'Sales'], ['lead:repeat-customers', 'topic', 'Customers'], ['starter:shopify:2', 'topic', 'Stock'], ['routine:monday-review', 'routine', 'Routine'],
    ])
  })
})
