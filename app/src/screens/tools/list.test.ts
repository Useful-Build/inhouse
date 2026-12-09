// The Tools list's two sections. Ways it could break: a stored connection state lands in both sections or in neither, an
// unfinished connect says "Being connected" or offers a Member a button, a failed first login hides why, a tool shows twice
// while it reconnects, a catalog entry already started is offered again, or the order and the search don't hold.
import { describe, expect, test } from 'vitest'
import { CATALOG } from '../../../shared/catalog'
import type { CatalogEntry } from '../../../shared/catalog'
import type { ToolDetail, ToolsData } from '../../agent/types'
import type { ToolState } from '../../state/derive'
import { STATE } from './page/states'
import type { State } from './page/states'
import { connectedCount, toolsList } from './list'
import type { ListInput } from './list'

const STATES = Object.keys(STATE) as State[]

const detail = (name: string, extra: Partial<ToolDetail> = {}): ToolDetail =>
  ({ name, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', ...extra })
const mcp = (name: string, state: State, extra: Partial<NonNullable<ToolDetail['connection']>> = {}, paused = false): ToolDetail =>
  detail(name, { accountId: `mcp:${name.toLowerCase()}`, paused, connection: { id: `mcp:${name.toLowerCase()}`, state, path: 'signin', trusted: false, changed: 0, ...extra } })

type Tools = ListInput['tools']
const empty: Tools = { connected: [], beingConnected: [], catalog: [], channels: [], details: {} }

function list(tools: Partial<Tools>, opts: Partial<Omit<ListInput, 'tools'>> & { states?: Record<string, ToolState>; failed?: Record<string, string> } = {}) {
  return toolsList({
    who: opts.who ?? 'admin', byAddress: opts.byAddress ?? true, listed: opts.listed ?? [], hit: opts.hit ?? (() => true),
    tools: { ...empty, ...tools },
    view: k => ({ state: opts.states?.[k] ?? 'connected', listLine: `line of ${k}` }),
    failedAt: k => opts.failed?.[k] ?? null,
  })
}
const keys = (rows: readonly { key: string }[]) => rows.map(r => r.key)

describe('a connection by address', () => {
  // Every stored state, for each person: exactly one section, and under Not connected exactly one status and what to do.
  const WORDS: Record<'admin' | 'member', Record<'signin' | 'review', [string, string | null, boolean]>> = {
    admin: { signin: ['Finish connecting', 'Continue', true], review: ['Needs review', 'Review tools', true] },
    member: { signin: ['Waiting on an admin', null, false], review: ['Waiting on an admin', null, false] },
  }
  for (const who of ['admin', 'member'] as const) {
    for (const state of STATES) {
      test(`${state} for ${who === 'admin' ? 'an Admin' : 'a Member'} is in one section, with its one status`, () => {
        const d = mcp('Canva', state)
        const { connected, notConnected } = list({ details: { 'mcp:canva': d } }, { who })
        expect(connected.length + notConnected.length).toBe(1)
        if (STATE[state].worked) {
          expect(connected).toEqual([{ kind: 'mcp', key: 'mcp:canva', name: 'Canva', working: state === 'live' }])
          return
        }
        const [status, action, remove] = WORDS[who][STATE[state].review ? 'review' : 'signin']
        expect(notConnected).toEqual([{ kind: 'mcp', key: 'mcp:canva', name: 'Canva', status, reason: null, action: action === null ? null : { label: action, does: 'resume' }, remove, offered: false }])
        expect(status).not.toBe('Being connected')
      })
    }
  }

  test('a live tool someone paused is Connected and not working, so it counts as one that can\'t be read now', () => {
    const { connected } = list({ details: { 'mcp:canva': mcp('Canva', 'live', {}, true), 'mcp:xero': mcp('Xero', 'live') } })
    expect(connected.map(r => [r.name, r.working])).toEqual([['Xero', true], ['Canva', false]])
    expect(connectedCount(connected, false)).toBe('1 of 2')
  })
})

describe('a built-in tool, a channel and the catalog', () => {
  test('a tool being connected, a tool reconnecting and a first login that failed each sit in one section', () => {
    const { connected, notConnected } = list({
      connected: ['shopify'], beingConnected: ['shopify', 'klaviyo'],
      catalog: [{ k: 'zendesk', name: 'Zendesk', desc: 'Tickets', accountId: 'zendesk:desk' }, { k: 'quickbooks', name: 'QuickBooks', desc: 'Books', accountId: 'qb:books' }],
      details: { shopify: detail('Shopify'), klaviyo: detail('Klaviyo'), zendesk: detail('Zendesk', { loginFailedAt: { iso: '', ms: 1 } }) },
    }, { failed: { zendesk: '5:41 AM' }, states: { shopify: 'disconnected' } })
    expect(connected).toEqual([{ kind: 'tool', key: 'shopify', name: 'Shopify', working: false }])
    expect(notConnected).toEqual([
      { kind: 'tool', key: 'klaviyo', name: 'Klaviyo', status: 'line of klaviyo', reason: null, action: null, remove: false, offered: false },
      { kind: 'catalog', key: 'zendesk', name: 'Zendesk', status: "Didn't connect", reason: 'Its login failed at 5:41 AM.', action: { label: 'Try again', does: 'signin' }, remove: false, offered: false },
      { kind: 'catalog', key: 'quickbooks', name: 'QuickBooks', status: null, reason: null, action: { label: 'Connect', does: 'signin' }, remove: false, offered: true },
    ])
  })

  test('a Member gets no button on a failed or offered tool, and a tool with no account to connect gets none either', () => {
    const catalog = [{ k: 'zendesk', name: 'Zendesk', desc: '', accountId: 'zendesk:desk' }, { k: 'shipstation', name: 'ShipStation', desc: '' }]
    expect(list({ catalog }, { who: 'member', failed: { zendesk: '5:41 AM' } }).notConnected.map(r => r.action)).toEqual([null, null])
    expect(list({ catalog }).notConnected.map(r => [r.key, r.action?.label ?? null])).toEqual([['shipstation', null], ['zendesk', 'Connect']])
  })

  test('the channel is Connected beside the tools, next to the tool of the same name, and is counted', () => {
    const { connected } = list({
      connected: ['stripe'], details: { stripe: detail('Stripe'), 'mcp:slack': mcp('Slack workspace', 'live') },
      channels: [{ key: 'slack', name: 'Slack', desc: '', need: 1, since: { iso: '', ms: 1 }, site: 'slack.com' }],
    })
    expect(connected.map(r => [r.kind, r.name])).toEqual([['channel', 'Slack'], ['mcp', 'Slack workspace'], ['tool', 'Stripe']])
    expect(connectedCount(connected, false)).toBe(3)
  })

  test('a catalog entry is offered after every unfinished entry, and not at all once it has a connection of its own', () => {
    const [klaviyo, notion, linear] = (['klaviyo', 'notion', 'linear'] as const).map(k => CATALOG.find(e => e.key === k)!) as [CatalogEntry, CatalogEntry, CatalogEntry]
    const details = { 'mcp:zz': mcp('Zz desk', 'waiting_key'), 'mcp:klaviyo': mcp('Klaviyo', 'needs_review', { logo: 'klaviyo' }) }
    const { notConnected } = list({ details }, { listed: [klaviyo, notion, linear] })
    expect(notConnected.map(r => [r.name, r.status, r.action?.label ?? null])).toEqual([
      ['Klaviyo', 'Needs review', 'Review tools'], ['Zz desk', 'Finish connecting', 'Continue'], ['Linear', null, 'Connect'], ['Notion', null, 'Connect'],
    ])
    expect(notConnected.find(r => r.name === 'Linear')!.action).toEqual({ label: 'Connect', does: 'catalog' })
    // Without the connect ladder (the demo) or for a Member, the offer has no button.
    expect(list({}, { listed: [notion], byAddress: false }).notConnected[0]!.action).toBeNull()
    expect(list({}, { listed: [notion], who: 'member' }).notConnected[0]!.action).toBeNull()
  })
})

describe('order, search and the count', () => {
  const tools: Partial<ToolsData> = {
    connected: ['shopify', 'amazon', 'gorgias'], beingConnected: ['meta-ads'],
    details: {
      shopify: detail('Shopify', { desc: 'Orders' }), amazon: detail('Amazon', { desc: 'Marketplace' }), gorgias: detail('Gorgias', { desc: 'Tickets' }), 'meta-ads': detail('Meta Ads', { desc: 'Ads' }),
      'mcp:canva': mcp('Canva', 'waiting_signin'), 'mcp:airtable': mcp('Airtable', 'sign_in_again'), 'mcp:notion': mcp('Notion', 'live'),
    },
  }
  const states: Record<string, ToolState> = { gorgias: 'paused' }

  test('what works comes first, then what needs a look, by name within each; unfinished by name', () => {
    const { connected, notConnected } = list(tools, { states })
    expect(keys(connected)).toEqual(['amazon', 'mcp:notion', 'shopify', 'mcp:airtable', 'gorgias'])
    expect(keys(notConnected)).toEqual(['mcp:canva', 'meta-ads'])
    expect(connectedCount(connected, false)).toBe('3 of 5')
  })

  test('a search filters both sections by name and line, and the count is the rows it found', () => {
    // Gorgias by its line ("Tickets"), Amazon and Canva by their names.
    const { connected, notConnected } = list(tools, { states, hit: (n, d) => /tick|ama|can/i.test(`${n} ${d}`) })
    expect(keys(connected)).toEqual(['amazon', 'gorgias'])
    expect(keys(notConnected)).toEqual(['mcp:canva'])
    expect(connectedCount(connected, true)).toBe(2)
    expect(list(tools, { hit: () => false })).toEqual({ connected: [], notConnected: [] })
  })
})
