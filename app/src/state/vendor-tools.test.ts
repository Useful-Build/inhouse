// The tools by vendor in the product's shape: only the built-in store is in `tools.connected`, and Stripe, Klaviyo and
// Slack are connections by address (`mcp:<slug>` in `tools.details`, the vendor in `connection.logo`). Ways it could
// fail, written first:
//  1. a live Stripe connection isn't readable as `stripe`, so New Task deals no Stripe starters and the paused store's
//     "You can still ask" and "Still working" leave it out;
//  2. a paused or lost Stripe is never stopped, so the morning's Stripe cards keep dealing and no fix card shows;
//  3. one live Slack beside a lost one counts as stopped, or a vendor shows twice;
//  4. the fix card loses the tool's own key (`mcp:<slug>`), so Tools can't open its page.
import { describe, expect, test } from 'vitest'
import { HttpAgent } from '../agent/http/client'
import type { AgentData, Instant, ToolDetail, ToolsData } from '../agent/types'
import type { ToolConnectionDetail } from '../../shared/contract/tools'
import { starterCard } from '../../shared/picks'
import { NO_TODAY_SCENE } from '../../shared/today-cards'
import { vendorTools, type Ctx } from './derive'
import { ideasInput, ideasOf } from './new-task-ideas'
import { setsOf } from './new-task-sets'
import { stillAsk } from './today-scene'

const stub = new HttpAgent()
const EMPTY = stub.read()
const ALL_READ = Object.fromEntries(Object.keys(EMPTY.resources).map(k => [k, { status: 'ready' }])) as AgentData['resources']
const SINCE: Instant = { iso: '2026-11-12T15:00:00.000Z', ms: Date.parse('2026-11-12T15:00:00.000Z') }
const tool = (name: string, extra: Partial<ToolDetail> = {}): ToolDetail => ({ name, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', ...extra })
const byAddress = (slug: string, name: string, logo: ToolConnectionDetail['logo'], state: ToolConnectionDetail['state'], paused = false): [string, ToolDetail] =>
  [`mcp:${slug}`, tool(name, { accountId: `mcp:${slug}`, paused, connection: { id: `mcp:${slug}`, state, path: 'signin', trusted: false, changed: 0, logo } })]

const ctxOf = (tools: Partial<ToolsData>): Ctx => ({
  S: 1,
  agent: stub.getSnapshot(),
  data: { ...EMPTY, status: 'ready', resources: ALL_READ, todayScene: NO_TODAY_SCENE, tools: { ...EMPTY.tools, readDone: 1, ...tools } } satisfies AgentData,
})

/** The store, a live Stripe, a paused Klaviyo, and Slack twice: one live, one whose login ended. */
const BRAND = ctxOf({
  connected: ['shopify'],
  details: Object.fromEntries([
    ['shopify', tool('Shopify', { since: SINCE, accountId: 'shopify:store' })],
    byAddress('payments', 'Payments', 'stripe', 'live'),
    byAddress('email', 'Email', 'klaviyo', 'live', true),
    byAddress('team-old', 'Old team chat', 'slack', 'sign_in_again'),
    byAddress('team', 'Team chat', 'slack', 'live'),
  ]),
})

describe('the tools by vendor, in the product shape', () => {
  test('a live connection reads as its vendor; a paused one is stopped; one live entry of a vendor is enough (failures 1 and 3)', () => {
    const t = vendorTools(BRAND)
    expect(t.readable).toEqual([
      { vendor: 'shopify', key: 'shopify', name: 'Shopify' },
      { vendor: 'stripe', key: 'mcp:payments', name: 'Payments' },
      { vendor: 'slack', key: 'mcp:team', name: 'Team chat' },
    ])
    expect(t.stopped).toEqual([{ vendor: 'klaviyo', key: 'mcp:email', name: 'Email', paused: true, lost: null }])
  })

  test("New Task deals each readable vendor's starters, and leaves out a set asking about a paused one (failures 1 and 2)", () => {
    const before = ideasOf(ideasInput(BRAND))
    expect(before.deal).toEqual({ from: 'starter', tools: ['shopify', 'stripe', 'slack'], custom: [] })
    expect(new Set(setsOf(before.deal)[0]!.flatMap(c => (c.tool ? [c.tool] : [])))).toEqual(new Set(['shopify', 'stripe', 'slack']))
    const picks = { sets: [[starterCard('klaviyo', 0), starterCard('stripe', 0)], [starterCard('stripe', 1), starterCard('slack', 0)]], fromRun: 'run' }
    const after = ideasOf(ideasInput({ ...BRAND, data: { ...BRAND.data, todayScene: { ...NO_TODAY_SCENE, picks } } }))
    expect(after.deal).toEqual({ from: 'picks', sets: [picks.sets[1]] })
  })

  test('nothing readable: the fix opens the stopped connection by its own key (failure 4)', () => {
    const ctx = ctxOf({ connected: [], details: Object.fromEntries([byAddress('payments', 'Payments', 'stripe', 'sign_in_again'), byAddress('email', 'Email', 'klaviyo', 'live', true)]) })
    const input = ideasInput(ctx)
    expect(input.readable).toEqual([])
    expect(input.fix).toEqual({ tool: 'mcp:payments', name: 'Payments', paused: false, fact: 'Its login ended.' })
    expect(ideasOf(input).kind).toBe('unreadable')
  })

  test("the store disconnected: what still works asks Stripe and Slack, never the store or the paused Klaviyo (failure 1)", () => {
    const gone = ctxOf({ connected: [], details: Object.fromEntries(Object.entries(BRAND.data.tools.details).filter(([k]) => k !== 'shopify')) })
    expect(stillAsk(gone, { withStore: false }).map(q => q.tool)).toEqual(['stripe', 'slack'])
  })
})
