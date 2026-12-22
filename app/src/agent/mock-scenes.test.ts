// The demo's picks are the server's. Ways it could fail, written first:
//  1. a scenario's picks aren't what shared/day-picks.ts builds from its sample run for the tools its own data reads
//     (hand-written cards, made-up ids, wording the server never uses, or a tool the scenario doesn't read);
//  2. a lead whose area has a card on the scenario's Today shows anyway;
//  3. a set doesn't parse as the route's picks;
//  5. a card leads with a number whose words the server never uses, or a counted problem leads with its money;
//  4. the busy morning's cards or picks name a tool its Tools page doesn't connect;
//  6. a date written in a scene doesn't fit the demo's one clock: read after today, or a due date its own words disagree with.
import { describe, expect, it } from 'vitest'
import { PicksSchema } from '../../shared/contract/picks'
import { KIND_KEYS, PROBLEM_KINDS } from '../../shared/contract/today-kinds'
import { DATA, dataFor, scenesReady } from './mock-data'
import { customToolsOf, readableOf } from './sample-scenes'
import { DEMO_START } from './demo-clock'
import scenesRaw from '@sample/today-scenes.json'

const picks = async (scenario: 'Normal' | 'Quiet day' | 'Shopify only' | 'Busy morning') => {
  await scenesReady
  const p = dataFor(scenario).todayScene.picks
  expect(PicksSchema.safeParse(p).success, scenario).toBe(true)
  return p!
}

describe("the demo's cards lead as the server's do", () => {
  it.each([
    ['Normal', { oversell: '5 units short', stock: '9 days of stock left', returns: '11 items to restock' }],
    ['Busy morning', { dispute: 'at stake', unshipped: 'at stake', negative: '4 units short', runout: '4 days of stock left', openreturns: '11 returns waiting', refunds: 'refunded in 24 hours' }],
  ] as const)("%s: each in a kind's own words", async (scenario, leads) => {
    await scenesReady
    const words = KIND_KEYS.flatMap(k => { const h = PROBLEM_KINDS[k].headline; return h.of === 'count' ? h.words : [h.words] })
    const cards = dataFor(scenario).problems
    for (const { headline } of cards) if (headline) expect(words).toContain(headline.words)
    for (const [id, lead] of Object.entries(leads)) {
      const { headline: h } = cards.find(p => p.id === id)!
      expect([h?.figure, h?.words].filter(Boolean).join(' '), id).toBe(lead)
    }
  })
})

describe("the dates written in Today's scenes (failure 6)", () => {
  const daysFromToday = (date: string) => Math.round((new Date(`${date}, 2026`).getTime() - new Date(DEMO_START).setHours(0, 0, 0, 0)) / 86_400_000)

  it('only a due date is after today', () => {
    const dates = [...new Set(JSON.stringify(scenesRaw).match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}\b/g))]
    expect(dates.length).toBeGreaterThan(5)
    // The busy morning's dispute, and the one the quiet day says isn't due this week.
    expect(dates.filter(d => daysFromToday(d) > 0)).toEqual(['Dec 1', 'Nov 18'])
  })

  it("the busy morning's cards say how far off their own dates are", async () => {
    await scenesReady
    const card = (id: string) => dataFor('Busy morning').problems.find(p => p.id === id)!
    expect([card('dispute').title, card('dispute').sub]).toEqual(['A chargeback is due in 2 days', expect.stringContaining('closes Nov 18.')])
    expect(daysFromToday('Nov 18')).toBe(2)
    expect(card('unshipped').sub).toContain('from Oct 17 (about 29 days)')
    // Paid during that day and read in the morning, so a day less than the calendar says.
    expect(daysFromToday('Oct 17')).toBe(-30)
  })
})

describe("the demo's picks (as the server builds them)", () => {
  it("Normal: the sample store reads Shopify only (its other tools have no questions yet) and Today has Orders, Stock and Money cards, so the repeat customers lead stands among Shopify's starters, by topic", async () => {
    // The title predates the other tools' questions: the sample store now reads ShipBob and Gorgias with questions too,
    // so the repeat customers lead stands in the middle beside each tool's open starter.
    const p = await picks('Normal')
    expect(p.sets[0]!.map(c => [c.id, c.kind, c.tag])).toEqual([
      ['starter:shipbob:1', 'lead', 'ShipBob'], ['starter:gorgias:0', 'lead', 'Gorgias'], ['lead:repeat-customers', 'lead', 'Shopify'], ['starter:mcp:larkdesk', 'lead', 'Larkdesk'], ['routine:monday-review', 'routine', 'Routine'],
    ])
    expect(p.sets[0]![2]).toMatchObject({ question: 'Who are my best repeat customers this quarter?', fact: '38 of 120 orders came from returning customers.' })
    expect(p.sets[0]![3]).toMatchObject({ question: "What's new in Larkdesk this week that I should know about?", fact: 'Helpdesk tickets and customers' })
    // No lead of an area with a card on Today, in any set, and no tool the sample store doesn't read.
    expect(p.sets.flat().filter(c => c.id.startsWith('lead:')).map(c => c.id)).toEqual(['lead:repeat-customers'])
    expect(new Set(p.sets.flat().map(c => c.tool))).toEqual(new Set(['shopify', 'shipbob', 'gorgias', 'mcp:larkdesk', 'higgsfield', null]))
  })

  it('Quiet day: no cards on Today, so the four store leads show by topic, the sales change in the middle', async () => {
    // The title predates the other tools' questions: the store's two strongest leads stand in the middle, a ShipBob and a
    // Gorgias starter beside them, and the other three leads come in the next two sets.
    const p = await picks('Quiet day')
    expect(p.sets[0]!.map(c => [c.id, c.tag])).toEqual([
      ['starter:shipbob:0', 'ShipBob'], ['starter:gorgias:0', 'Gorgias'], ['lead:sales-change', 'Shopify'], ['starter:mcp:larkdesk', 'Larkdesk'], ['routine:monday-review', 'Routine'],
    ])
    expect(p.sets[0]![2]!.question).toBe('What drove the 12.4% change in sales this week?')
    expect(p.sets.slice(1).map(s => s.filter(c => c.id.startsWith('lead:')).map(c => c.id))).toEqual([['lead:orders-waiting'], ['lead:refunds-rising', 'lead:sell-out-soon']])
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
    // A tool connected by address is named by its vendor's logo when its address earns one, else by its own key.
    const byAddress = Object.entries(tools.details).flatMap(([k, d]) => (d.connection === undefined ? [] : [k, d.connection.logo ?? k]))
    expect([...named].filter(k => !tools.connected.includes(k) && !byAddress.includes(k))).toEqual([])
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

describe('customToolsOf (the server\'s custom tools on the demo\'s tool data)', () => {
  it('names each readable connection no starter table names, with its saved name and about line, and leaves out the ones that are paused, left out or not live', () => {
    const detail = (key: string, logo: string | undefined, state = 'live', extra: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
      name: `Tool ${key}`, desc: 'What it is for', ex: [], read: '', draft: '', run: '', conn: '', site: '', accountId: `mcp:${key}`, ...over,
      connection: { id: `mcp:${key}`, state, path: 'signin', trusted: false, changed: 0, ...(logo === undefined ? {} : { logo }), ...extra },
    })
    const tools = {
      ...DATA.tools, connected: [], connection: {},
      details: {
        notion: detail('notion', 'notion'), stripe: detail('stripe', 'stripe'), left: detail('left', undefined, 'live', { leftOut: true }),
        lost: detail('lost', undefined, 'sign_in_again'), paused: detail('paused', undefined, 'live', {}, { paused: true }),
        larkdesk: detail('larkdesk', undefined, 'live', {}, { name: 'Larkdesk', desc: 'Helpdesk tickets and customers' }),
      },
    }
    expect(customToolsOf(tools as typeof DATA.tools)).toEqual([{ tool: 'notion', name: 'Tool notion', about: 'What it is for' }, { tool: 'mcp:larkdesk', name: 'Larkdesk', about: 'Helpdesk tickets and customers' }])
  })
})
