// The Tools list's two sections. Ways it could break: a stored connection state lands in both sections or in neither, an
// unfinished connect says "Being connected" or offers a Member a button, a failed first login hides why, a tool shows twice
// while it reconnects, a catalog entry already started is offered again, or the order and the search don't hold.
import { describe, expect, test } from 'vitest'
import { CATALOG } from '../../../shared/catalog'
import type { CatalogEntry } from '../../../shared/catalog'
import { SUPPORT_LINE } from '../../../shared/support-contact'
import type { ToolDetail, ToolsData } from '../../agent/types'
import type { ToolState } from '../../state/derive'
import type { State } from './page/states'
import { needsYou, toolsList } from './list'
import type { ListInput } from './list'

const detail = (name: string, extra: Partial<ToolDetail> = {}): ToolDetail =>
  ({ name, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', ...extra })
const mcp = (name: string, state: State, extra: Partial<NonNullable<ToolDetail['connection']>> = {}, paused = false): ToolDetail =>
  detail(name, { accountId: `mcp:${name.toLowerCase()}`, paused, connection: { id: `mcp:${name.toLowerCase()}`, state, path: 'signin', trusted: false, changed: 0, ...extra } })

type Tools = ListInput['tools']
const empty: Tools = { connected: [], beingConnected: [], catalog: [], channels: [], details: {} }

function list(tools: Partial<Tools>, opts: Partial<Omit<ListInput, 'tools'>> & { states?: Record<string, ToolState>; failed?: Record<string, string> } = {}) {
  return toolsList({
    who: opts.who ?? 'admin', byAddress: opts.byAddress ?? true, listed: opts.listed ?? [], read: opts.read ?? true, signsInBuiltIns: opts.signsInBuiltIns ?? true, slack: opts.slack ?? null, hit: opts.hit ?? (() => true), locked: opts.locked ?? (() => false),
    tools: { ...empty, ...tools },
    view: k => ({ state: opts.states?.[k] ?? 'connected', listLine: `line of ${k}` }),
    failedAt: k => opts.failed?.[k] ?? null,
  })
}
const keys = (rows: readonly { key: string }[]) => rows.map(r => r.key)

describe('a connect by address that failed', () => {
  test('an unfinished one says "Didn\'t connect" with the hub\'s reason and offers Try again; a Member reads it too', () => {
    const details = { 'mcp:canva': mcp('Canva', 'waiting_signin', { lastError: 'unreachable' }) }
    expect(list({ details }).notConnected).toEqual([
      { kind: 'mcp', key: 'mcp:canva', name: 'Canva', desc: '', status: "Didn't connect", reason: "We couldn't reach the tool.", action: { label: 'Try again', does: 'resume' }, remove: true, offered: false },
    ])
    expect(list({ details }, { who: 'member' }).notConnected[0]).toMatchObject({ status: "Didn't connect", reason: "We couldn't reach the tool.", action: null, remove: false })
  })
  test('a sign-in the login server refused reads the same: "Didn\'t connect" with that reason and Try again', () => {
    const details = { 'mcp:canva': mcp('Canva', 'waiting_signin', { lastError: 'signin_refused' }) }
    expect(list({ details }).notConnected[0]).toMatchObject({
      status: "Didn't connect", reason: "The tool's login server refused the sign-in.", action: { label: 'Try again', does: 'resume' },
    })
  })
  test('a review that waits keeps its status and shows why beside it; one with no failure has no reason', () => {
    expect(list({ details: { 'mcp:canva': mcp('Canva', 'needs_review', { lastError: 'list_unreadable' }) } }).notConnected[0]).toMatchObject({ status: 'Needs review', reason: "The tool answered, but we couldn't read its list of actions." })
    expect(list({ details: { 'mcp:canva': mcp('Canva', 'waiting_signin') } }).notConnected[0]).toMatchObject({ status: 'Finish connecting', reason: null })
  })
  test('a connection that has worked stays Connected, whatever it recorded', () => {
    expect(list({ details: { 'mcp:canva': mcp('Canva', 'live', { lastError: 'unreachable' }) } }).connected).toHaveLength(1)
  })
})

describe('a connection by address', () => {
  // Every stored state, written out (a state added to the contract fails the type check here): its one section, and under
  // Not connected an Admin's status and button. A Member reads "Waiting on an admin" with no button and no Remove.
  const BY_STATE: Record<State, ['connected'] | ['notConnected', string, string]> = {
    waiting_signin: ['notConnected', 'Finish connecting', 'Continue'],
    waiting_key: ['notConnected', 'Finish connecting', 'Continue'],
    needs_review: ['notConnected', 'Needs review', 'Review tools'],
    live: ['connected'],
    sign_in_again: ['connected'],
    needs_key: ['connected'],
    unavailable: ['connected'],
  }
  for (const who of ['admin', 'member'] as const) {
    for (const [state, expected] of Object.entries(BY_STATE) as [State, (typeof BY_STATE)[State]][]) {
      test(`${state} for ${who === 'admin' ? 'an Admin' : 'a Member'} is in one section, with its one status`, () => {
        const { connected, notConnected } = list({ details: { 'mcp:canva': mcp('Canva', state) } }, { who })
        if (expected[0] === 'connected') {
          expect(notConnected).toEqual([])
          expect(connected).toEqual([{ kind: 'mcp', key: 'mcp:canva', name: 'Canva', working: state === 'live' }])
          return
        }
        const [, status, action] = expected
        expect(connected).toEqual([])
        expect(notConnected).toEqual([who === 'admin'
          ? { kind: 'mcp', key: 'mcp:canva', name: 'Canva', desc: '', status, reason: null, action: { label: action, does: 'resume' }, remove: true, offered: false }
          : { kind: 'mcp', key: 'mcp:canva', name: 'Canva', desc: '', status: 'Waiting on an admin', reason: null, action: null, remove: false, offered: false }])
      })
    }
  }

  test('a live tool someone paused is Connected and not working, so it counts as one that can\'t be read now', () => {
    const { connected } = list({ details: { 'mcp:canva': mcp('Canva', 'live', {}, true), 'mcp:xero': mcp('Xero', 'live') } })
    expect(connected.map(r => [r.name, r.working])).toEqual([['Xero', true], ['Canva', false]])
  })
})

describe('a built-in tool, a channel and the catalog', () => {
  test('a tool being connected, a tool reconnecting and a first login that failed each sit in one section', () => {
    const { connected, notConnected } = list({
      connected: ['shopify'], beingConnected: ['shopify', 'klaviyo'],
      catalog: [{ k: 'zendesk', name: 'Zendesk', desc: 'Tickets', accountId: 'zendesk:desk' }, { k: 'quickbooks', name: 'QuickBooks', desc: 'Books', accountId: 'qb:books' }],
      details: { shopify: detail('Shopify'), klaviyo: detail('Klaviyo'), zendesk: detail('Zendesk', { loginFailedAt: { iso: '', ms: 1 } }) },
    }, { failed: { zendesk: 'at 5:41 AM' }, states: { shopify: 'disconnected' } })
    expect(connected).toEqual([{ kind: 'tool', key: 'shopify', name: 'Shopify', working: false }])
    expect(notConnected).toEqual([
      { kind: 'tool', key: 'klaviyo', name: 'Klaviyo', desc: '', status: 'line of klaviyo', reason: null, action: null, remove: false, offered: false },
      { kind: 'catalog', key: 'zendesk', name: 'Zendesk', desc: 'Tickets', status: "Didn't connect", reason: 'Its login failed at 5:41 AM.', action: { label: 'Try again', does: 'signin' }, remove: false, offered: false },
      { kind: 'catalog', key: 'quickbooks', name: 'QuickBooks', desc: 'Books', status: null, reason: null, action: { label: 'Connect', does: 'signin' }, remove: false, offered: true },
    ])
  })

  test("where this client can't sign in a built-in tool, a failed first login offers no button and says who can fix it", () => {
    const catalog = [{ k: 'shopify', name: 'Shopify', desc: 'Store', accountId: 'shopify:store' }]
    const [row] = list({ catalog }, { signsInBuiltIns: false, failed: { shopify: 'on Nov 14' } }).notConnected
    expect(row).toMatchObject({ status: "Didn't connect", action: null, reason: `Its login failed on Nov 14. Inhouse sets up this login. ${SUPPORT_LINE}` })
  })

  test('a Member gets no button on a failed or offered tool, and a tool with no account to connect gets none either', () => {
    const catalog = [{ k: 'zendesk', name: 'Zendesk', desc: '', accountId: 'zendesk:desk' }, { k: 'shipstation', name: 'ShipStation', desc: '' }]
    expect(list({ catalog }, { who: 'member', failed: { zendesk: 'at 5:41 AM' } }).notConnected.map(r => r.action)).toEqual([null, null])
    expect(list({ catalog }).notConnected.map(r => [r.key, r.action?.label ?? null])).toEqual([['shipstation', null], ['zendesk', 'Connect']])
  })

  const SLACK = { key: 'slack', name: 'Slack', desc: "The server's own words", need: 1 as const, since: { iso: '', ms: 1 }, site: 'slack.com' }

  test('the channel is Connected beside the tools, next to the tool of the same name', () => {
    const tools = { connected: ['stripe'], details: { stripe: detail('Stripe'), 'mcp:slack': mcp('Slack workspace', 'live') }, channels: [SLACK] }
    const { connected } = list(tools)
    expect(connected.map(r => [r.kind, r.name])).toEqual([['channel', 'Slack'], ['mcp', 'Slack workspace'], ['tool', 'Stripe']])
  })

  test('Inhouse in Slack has one Slack row once it is set up, on or off, with or without the connection; not set up, only the connection gives one', () => {
    const teammate = (state: 'not_set_up' | 'off' | 'on', working = true) => ({ state, working, rev: 1, channels: [], me: { linked: false as const } })
    const rows = (slack: ReturnType<typeof teammate>, channels = [SLACK]) => list({ channels }, { slack }).connected.map(r => [r.name, r.working])
    for (const channels of [[], [SLACK]]) {
      expect(rows(teammate('on'), channels)).toEqual([['Slack', true]])
      expect(rows(teammate('off'), channels)).toEqual([['Slack', false]])
      expect(rows(teammate('on', false), channels)).toEqual([['Slack', false]])
    }
    expect(rows(teammate('not_set_up'), [])).toEqual([])
    expect(rows(teammate('not_set_up'))).toEqual([['Slack', true]])
    expect(list({}, { slack: teammate('on'), hit: () => false }).connected).toEqual([])
  })

  test('a channel the stage hasn\'t reached is listed but not working, and the search reads the line the row shows', () => {
    expect(list({ channels: [SLACK] }, { locked: need => need > 0 }).connected).toEqual([{ kind: 'channel', key: 'slack', name: 'Slack', working: false }])
    const by = (needle: string) => list({ channels: [SLACK] }, { hit: (n, d) => `${n} ${d}`.toLowerCase().includes(needle) }).connected.length
    expect([by('gets notices'), by("server's own")]).toEqual([1, 0])
  })

  test('a catalog entry is offered after every unfinished entry, and not at all once it has a connection of its own', () => {
    const [klaviyo, notion, linear] = (['klaviyo', 'notion', 'linear'] as const).map(k => CATALOG.find(e => e.key === k)!) as [CatalogEntry, CatalogEntry, CatalogEntry]
    const details = { 'mcp:zz': mcp('Zz desk', 'waiting_key'), 'mcp:klaviyo': mcp('Klaviyo', 'needs_review', { logo: 'klaviyo' }) }
    const { notConnected } = list({ details }, { listed: [klaviyo, notion, linear] })
    expect(notConnected.map(r => [r.name, r.status, r.action?.label ?? null])).toEqual([
      ['Klaviyo', 'Needs review', 'Review tools'], ['Zz desk', 'Finish connecting', 'Continue'], ['Linear', null, 'Connect'], ['Notion', null, 'Connect'],
    ])
    expect(notConnected.find(r => r.name === 'Linear')!.action).toEqual({ label: 'Connect', does: 'catalog' })
    // A built-in tool by the same key (Klaviyo being set up) is that row: the entry isn't offered twice.
    expect(keys(list({ beingConnected: ['klaviyo'], details: { klaviyo: detail('Klaviyo') } }, { listed: [klaviyo, notion] }).notConnected)).toEqual(['klaviyo', 'notion'])
    expect(keys(list({ connected: ['notion'], details: { notion: detail('Notion') } }, { listed: [notion] }).notConnected)).toEqual([])
    // A built-in catalog tool by the same key stays that row under a search that misses its own line but hits the listed
    // entry's: the search finds neither, not the listed entry's Connect by address in its place.
    const builtIn = { catalog: [{ k: 'notion', name: 'Notion', desc: 'Docs', accountId: 'notion:ws' }] }
    const byLine = (needle: string) => list(builtIn, { listed: [notion], hit: (n, d) => `${n} ${d}`.toLowerCase().includes(needle) }).notConnected
    expect(byLine('databases')).toEqual([])
    expect(byLine('docs').map(r => [r.kind, r.key])).toEqual([['catalog', 'notion']])
    // Without the connect dialog (the demo) or for a Member, the offer has no button.
    expect(list({}, { listed: [notion], byAddress: false }).notConnected[0]!.action).toBeNull()
    // Before the tools read answers, nothing is offered: a connected tool would read Connect for a moment.
    expect(list({}, { listed: [notion], read: false }).notConnected).toEqual([])
    // Nor while the connections by address couldn't be read: which catalog tools are connected isn't known.
    expect(list({ connectionsUnreadable: true }, { listed: [notion] }).notConnected).toEqual([])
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
  })

  test('a search filters both sections by name and line, and the count is the rows it found', () => {
    // Gorgias by its line ("Tickets"), Amazon and Canva by their names.
    const { connected, notConnected } = list(tools, { states, hit: (n, d) => /tick|ama|can/i.test(`${n} ${d}`) })
    expect(keys(connected)).toEqual(['amazon', 'gorgias'])
    expect(keys(notConnected)).toEqual(['mcp:canva'])
    expect(list(tools, { hit: () => false })).toEqual({ connected: [], notConnected: [] })
  })
})

describe('what needs a person', () => {
  const tools: Partial<ToolsData> = {
    connected: ['shopify', 'gorgias'], beingConnected: ['meta-ads'],
    catalog: [{ k: 'zendesk', name: 'Zendesk', desc: 'Tickets', accountId: 'zendesk:desk' }],
    details: {
      shopify: detail('Shopify'), gorgias: detail('Gorgias'), 'meta-ads': detail('Meta Ads'), zendesk: detail('Zendesk'),
      'mcp:tide': mcp('Tide', 'live', { leftOut: true }), 'mcp:lark': mcp('Lark', 'live', { changed: 1 }), 'mcp:quill': mcp('Quill', 'sign_in_again'),
      'mcp:keyed': mcp('Keyed', 'needs_key'), 'mcp:ledger': mcp('Ledger', 'waiting_signin', { lastError: 'signin_refused' }),
      'mcp:fine': mcp('Fine', 'live'), 'mcp:rest': mcp('Rest', 'live', {}, true), 'mcp:down': mcp('Down', 'unavailable'),
    },
  }
  const states: Record<string, ToolState> = { shopify: 'disconnected' }
  const group = (who: 'admin' | 'member', signsInBuiltIns = true) => needsYou(list(tools, { who, states }), {
    who, details: tools.details!, admins: ['Sam'], signsInBuiltIns, view: k => ({ state: states[k] ?? 'connected', listLine: '' }),
  })

  test('for an Admin: what stopped first, then an unfinished connect, then a check or a choice, each with the button its page has', () => {
    const { needs, connected, notConnected } = group('admin')
    expect(needs.map(r => [r.name, r.action?.label, r.action?.does, r.remove])).toEqual([
      ['Keyed', 'Add a new key', 'resume', false], ['Quill', 'Sign in again', 'resume', false], ['Shopify', 'Reconnect', 'reconnect', false],
      ['Ledger', 'Try again', 'resume', true],
      ['Lark', 'Review the change', 'resume', false], ['Tide', 'Choose tools', 'permissions', false],
    ])
    expect(needs.map(r => r.line)).toEqual([
      'Keyed stopped accepting the saved key', "Quill's sign-in ended", "Shopify's sign-in ended", "Didn't connect. The tool's login server refused the sign-in.",
      'One tool is waiting for a check', "Your Inhouse agent isn't using Tide's tools",
    ])
    // Paused, not answering, being connected by us, and only offered: nobody has to do anything, so each keeps its place.
    expect(connected.map(r => r.name)).toEqual(['Fine', 'Gorgias', 'Down', 'Rest'])
    expect(notConnected.map(r => r.name)).toEqual(['Meta Ads', 'Zendesk'])
    // The Connected view keeps the ones that have worked.
    expect(needs.filter(r => !r.connected).map(r => r.name)).toEqual(['Ledger'])
  })

  test('a paused one is paused first: a change to look at, a lost sign-in or an ended login leaves it under Connected', () => {
    const paused = { shopify: detail('Shopify', { paused: true }), 'mcp:lark': mcp('Lark', 'live', { changed: 1 }, true), 'mcp:quill': mcp('Quill', 'sign_in_again', {}, true) }
    const rows = needsYou(list({ connected: ['shopify'], details: paused }, { states }), { who: 'admin', details: paused, admins: [], signsInBuiltIns: true, view: () => ({ state: 'disconnected', listLine: '' }) })
    expect([rows.needs, rows.connected.map(r => [r.name, r.working])]).toEqual([[], [['Lark', false], ['Quill', false], ['Shopify', false]]])
  })

  test('a Member reads the same ones with who to ask, and gets no button', () => {
    const { needs } = group('member')
    expect(needs.map(r => r.action)).toEqual(needs.map(() => null))
    expect(needs.some(r => r.remove)).toBe(false)
    expect(needs.find(r => r.name === 'Quill')!.line).toBe("Quill's sign-in ended. Ask Sam.")
    expect(needs.find(r => r.name === 'Shopify')!.line).toBe("Shopify's sign-in ended. Ask Sam.")
  })

  test("a built-in tool this client can't sign in says who fixes it, with no button", () => {
    expect(group('admin', false).needs.find(r => r.name === 'Shopify')).toMatchObject({ action: null, line: `Shopify's sign-in ended. Inhouse sets up this login. ${SUPPORT_LINE}` })
  })
})
