// The Connectors list. Ways it could break: a stored connection state lands in two places or in none, a card disagrees with
// its page about what's wrong or what settles it, an unfinished connect offers a Member a button, a failed first login
// hides why, a tool shows twice while it reconnects, a catalog entry already started is offered again, a section folds
// away what a search found, or the order, the counts and the search don't hold.
import { describe, expect, test } from 'vitest'
import { CATALOG } from '../../../shared/catalog'
import type { CatalogEntry } from '../../../shared/catalog'
import type { ToolCategory } from '../../../shared/tool-category'
import type { ToolDetail, ToolsData } from '../../agent/types'
import type { ToolState } from '../../state/derive'
import type { State } from './page/states'
import { noticeOf, settingUp } from './page/view'
import { countOf, issueOf, sectionsOf, toolsList } from './list'
import type { ListInput, ToolList } from './list'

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
    stateOf: k => opts.states?.[k] ?? 'connected', liveBy: k => `line of ${k}`,
    failedAt: k => opts.failed?.[k] ?? null,
  })
}
const keys = (rows: readonly { key: string }[]) => rows.map(r => r.key)

describe('a connect by address that failed', () => {
  test('an unfinished one says "Didn\'t connect" with the hub\'s reason and offers Try again; a Member reads it too', () => {
    const details = { 'mcp:canva': mcp('Canva', 'waiting_signin', { lastError: 'unreachable' }) }
    expect(list({ details }).needs).toEqual([
      { kind: 'mcp', key: 'mcp:canva', name: 'Canva', category: 'team', line: "Didn't connect. We couldn't reach the tool.", action: { label: 'Try again', does: 'resume' }, connected: false },
    ])
    expect(list({ details }, { who: 'member' }).needs[0]).toMatchObject({ line: "Didn't connect. We couldn't reach the tool.", action: null })
  })
  test('a sign-in the login server refused reads the same: "Didn\'t connect" with that reason and Try again', () => {
    const details = { 'mcp:canva': mcp('Canva', 'waiting_signin', { lastError: 'signin_refused' }) }
    expect(list({ details }).needs[0]).toMatchObject({ line: "Didn't connect. The sign-in was refused.", action: { label: 'Try again', does: 'resume' } })
  })
  test('a review that waits keeps its status and shows why beside it; one with no failure has no reason', () => {
    expect(list({ details: { 'mcp:canva': mcp('Canva', 'needs_review', { lastError: 'list_unreadable' }) } }).needs[0]!.line).toBe("Signed in, but not finished. The tool answered, but we couldn't read its list of actions.")
    expect(list({ details: { 'mcp:canva': mcp('Canva', 'needs_review') } }).needs[0]!.line).toBe('Signed in, but not finished')
    expect(list({ details: { 'mcp:canva': mcp('Canva', 'waiting_signin') } }).needs[0]!.line).toBe("The sign-in isn't finished")
  })
  test('a connection that has worked stays Connected, whatever it recorded', () => {
    expect(list({ details: { 'mcp:canva': mcp('Canva', 'live', { lastError: 'unreachable' }) } }).connected).toHaveLength(1)
  })
})

describe('a connection by address', () => {
  // Every stored state, written out (a state added to the contract fails the type check here): its one place, and when it
  // needs a person, the card's line and an Admin's button. A Member reads the same line with no button.
  const BY_STATE: Record<State, ['connected'] | ['needs', string, string]> = {
    waiting_signin: ['needs', "The sign-in isn't finished", 'Continue'],
    waiting_key: ['needs', 'It waits for its API key', 'Continue'],
    needs_review: ['needs', 'Signed in, but not finished', 'Finish'],
    live: ['connected'],
    sign_in_again: ['needs', 'Its sign-in ended', 'Sign in again'],
    needs_key: ['needs', 'Its saved key was refused', 'Add a new key'],
    unavailable: ['connected'],
  }
  const STATES = Object.keys(BY_STATE) as State[]
  for (const who of ['admin', 'member'] as const) {
    for (const [state, expected] of Object.entries(BY_STATE) as [State, (typeof BY_STATE)[State]][]) {
      test(`${state} for ${who === 'admin' ? 'an Admin' : 'a Member'} is in one section, with its one status`, () => {
        const { connected, needs, offered } = list({ details: { 'mcp:canva': mcp('Canva', state) } }, { who })
        expect(offered).toEqual([])
        if (expected[0] === 'connected') {
          expect(needs).toEqual([])
          expect(connected).toEqual([{ kind: 'mcp', key: 'mcp:canva', name: 'Canva', category: 'team', working: state === 'live' }])
          return
        }
        const [, line, action] = expected
        expect(connected).toEqual([])
        // One that has worked still counts as connected.
        const worked = state === 'sign_in_again' || state === 'needs_key'
        expect(needs).toEqual([{ kind: 'mcp', key: 'mcp:canva', name: 'Canva', category: 'team', line, action: who === 'admin' ? { label: action, does: 'resume' } : null, connected: worked }])
      })
    }
  }

  test('the card and the page agree in every state: the card asks for something exactly when the page does, and its button does the same thing', () => {
    for (const state of STATES) for (const paused of [false, true]) for (const changed of [0, 1, 3]) for (const leftOut of [undefined, true] as const) for (const lastError of [undefined, 'unreachable', 'signin_refused', 'other'] as const) {
      const c = { state, changed, ...(leftOut ? { leftOut } : {}), ...(lastError ? { lastError } : {}) }
      const page = settingUp('admin', c, 'Canva', false) ?? noticeOf('admin', c, 'Canva', [], { paused })
      const card = issueOf('admin', c, 'Canva', paused)
      const at = JSON.stringify({ ...c, paused })
      // A pause is a person's own choice: the page offers Resume access, and the card says Paused among the connected.
      if (page === null || page.ask === 'none' || page.ask === 'resume') { expect(card, at).toBeNull(); continue }
      expect(card?.action?.does, at).toBe(page.ask === 'permissions' ? 'permissions' : 'resume')
      expect(card!.line, at).not.toMatch(/[—–]/)
      // Where both have a word for the same press, it's the same word; the page's longer ones say more of the same.
      const longer: Record<string, string> = { 'Finish connecting': 'Finish', 'Choose actions': 'Choose', 'See what changed': 'Review' }
      expect(card!.action!.label, at).toBe(longer[page.action!] ?? page.action)
      // The Member's card says the same thing with nothing to press.
      expect(issueOf('member', c, 'Canva', paused), at).toEqual({ ...card, action: null })
    }
  })

  test('a live tool someone paused is Connected and not working, so it counts as one that can\'t be read now', () => {
    const { connected } = list({ details: { 'mcp:canva': mcp('Canva', 'live', {}, true), 'mcp:xero': mcp('Xero', 'live') } })
    expect(connected.map(r => [r.name, r.working])).toEqual([['Canva', false], ['Xero', true]])
  })
})

describe('a built-in tool, a channel and the catalog', () => {
  test('a tool being connected, a tool reconnecting and a first login that failed each sit in one section', () => {
    const { needs, connected, offered } = list({
      connected: ['shopify'], beingConnected: ['shopify', 'klaviyo'],
      catalog: [{ k: 'zendesk', name: 'Zendesk', desc: 'Tickets', accountId: 'zendesk:desk' }, { k: 'quickbooks', name: 'QuickBooks', desc: 'Books', accountId: 'qb:books' }],
      details: { shopify: detail('Shopify'), klaviyo: detail('Klaviyo'), zendesk: detail('Zendesk', { loginFailedAt: { iso: '', ms: 1 } }) },
    }, { failed: { zendesk: 'at 5:41 AM' }, states: { shopify: 'disconnected' } })
    expect(connected).toEqual([])
    expect(needs).toEqual([
      { kind: 'tool', key: 'shopify', name: 'Shopify', category: 'team', line: 'Its sign-in ended', action: { label: 'Sign in again', does: 'reconnect' }, connected: true },
      { kind: 'catalog', key: 'zendesk', name: 'Zendesk', category: 'team', line: "Didn't connect. Its sign-in failed at 5:41 AM.", action: { label: 'Try again', does: 'signin' }, connected: false },
    ])
    expect(offered).toEqual([
      { kind: 'tool', key: 'klaviyo', name: 'Klaviyo', category: 'team', desc: '', action: null, note: 'line of klaviyo', waits: 'live' },
      { kind: 'catalog', key: 'quickbooks', name: 'QuickBooks', category: 'team', desc: 'Books', action: { label: 'Connect', does: 'signin' }, note: null, waits: null },
    ])
  })

  test("where this client can't sign in a built-in tool, a failed first login offers no button and says who can fix it", () => {
    const catalog = [{ k: 'shopify', name: 'Shopify', desc: 'Store', accountId: 'shopify:store' }]
    const [row] = list({ catalog }, { signsInBuiltIns: false, failed: { shopify: 'on Nov 14' } }).needs
    expect(row).toMatchObject({ action: null, line: "Didn't connect. Its sign-in failed on Nov 14. Inhouse support can fix it." })
  })

  test('a Member gets no button on a failed or offered tool, and a tool with no account to connect gets none either', () => {
    const catalog = [{ k: 'zendesk', name: 'Zendesk', desc: '', accountId: 'zendesk:desk' }, { k: 'shipstation', name: 'ShipStation', desc: '' }]
    const member = list({ catalog }, { who: 'member', failed: { zendesk: 'at 5:41 AM' } })
    expect([...member.needs, ...member.offered].map(r => r.action)).toEqual([null, null])
    // Only Inhouse support can set that one up, so its card says so and comes after what an Admin can connect now.
    expect(list({ catalog }).offered.map(r => [r.key, r.action?.label ?? null, r.note, r.waits])).toEqual([['zendesk', 'Connect', null, null], ['shipstation', null, 'On request', 'us']])
    expect(list({ catalog }, { who: 'member' }).offered.map(r => [r.key, r.note, r.waits])).toEqual([['zendesk', null, 'admin'], ['shipstation', 'On request', 'us']])
  })

  const SLACK = { key: 'slack', name: 'Slack', desc: "The server's own words", need: 1 as const, since: { iso: '', ms: 1 }, site: 'slack.com' }

  test('the channel is Connected beside the tools, next to the tool of the same name', () => {
    const tools = { connected: ['stripe'], details: { stripe: detail('Stripe'), 'mcp:slack': mcp('Slack workspace', 'live') }, channels: [SLACK] }
    const { connected } = list(tools)
    expect(connected.map(r => [r.kind, r.name])).toEqual([['tool', 'Stripe'], ['channel', 'Slack'], ['mcp', 'Slack workspace']])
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
    expect(list({ channels: [SLACK] }, { locked: need => need > 0 }).connected).toEqual([{ kind: 'channel', key: 'slack', name: 'Slack', category: 'team', working: false }])
    const by = (needle: string) => list({ channels: [SLACK] }, { hit: (n, d) => `${n} ${d}`.toLowerCase().includes(needle) }).connected.length
    expect([by('gets notices'), by("server's own")]).toEqual([1, 0])
  })

  test('a catalog entry is offered after every unfinished entry, and not at all once it has a connection of its own', () => {
    const [klaviyo, notion, linear] = (['klaviyo', 'notion', 'linear'] as const).map(k => CATALOG.find(e => e.key === k)!) as [CatalogEntry, CatalogEntry, CatalogEntry]
    const details = { 'mcp:zz': mcp('Zz desk', 'waiting_key'), 'mcp:klaviyo': mcp('Klaviyo', 'needs_review', { logo: 'klaviyo' }) }
    const { needs, offered } = list({ details }, { listed: [klaviyo, notion, linear] })
    expect(needs.map(r => [r.name, r.action?.label])).toEqual([['Zz desk', 'Continue'], ['Klaviyo', 'Finish']])
    expect(offered.map(r => [r.name, r.category, r.action])).toEqual([
      ['Notion', notion.category, { label: 'Connect', does: 'catalog' }], ['Linear', linear.category, { label: 'Connect', does: 'catalog' }],
    ])
    // A built-in tool by the same key (Klaviyo being set up) is that row: the entry isn't offered twice.
    expect(keys(list({ beingConnected: ['klaviyo'], details: { klaviyo: detail('Klaviyo') } }, { listed: [klaviyo, notion] }).offered)).toEqual(['klaviyo', 'notion'])
    expect(keys(list({ connected: ['notion'], details: { notion: detail('Notion') } }, { listed: [notion] }).offered)).toEqual([])
    // A built-in catalog tool by the same key stays that row under a search that misses its own line but hits the listed
    // entry's: the search finds neither, not the listed entry's Connect by address in its place.
    const builtIn = { catalog: [{ k: 'notion', name: 'Notion', desc: 'Docs', accountId: 'notion:ws' }] }
    const byLine = (needle: string) => list(builtIn, { listed: [notion], hit: (n, d) => `${n} ${d}`.toLowerCase().includes(needle) }).offered
    expect(byLine('databases')).toEqual([])
    expect(byLine('docs').map(r => [r.kind, r.key])).toEqual([['catalog', 'notion']])
    // Without the connect dialog (the demo) or for a Member, the offer has no button.
    expect(list({}, { listed: [notion], byAddress: false }).offered[0]!.action).toBeNull()
    // Before the tools read answers, nothing is offered: a connected tool would read Connect for a moment.
    expect(list({}, { listed: [notion], read: false }).offered).toEqual([])
    // Nor while the connections by address couldn't be read: which catalog tools are connected isn't known.
    expect(list({ connectionsUnreadable: true }, { listed: [notion] }).offered).toEqual([])
    expect(list({}, { listed: [notion], who: 'member' }).offered[0]!.action).toBeNull()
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

  test('each keeps the order it came in, tools first; what needs a person is apart from what works', () => {
    const { needs, connected, offered } = list(tools, { states })
    expect(keys(connected)).toEqual(['shopify', 'amazon', 'gorgias', 'mcp:notion'])
    expect(keys(needs)).toEqual(['mcp:airtable', 'mcp:canva'])
    expect(keys(offered)).toEqual(['meta-ads'])
  })

  test('a search filters every section by name and line, and the count is the cards it found', () => {
    // Gorgias by its line ("Tickets"), Amazon and Canva by their names.
    const found = list(tools, { states, hit: (n, d) => /tick|ama|can/i.test(`${n} ${d}`) })
    expect([keys(found.connected), keys(found.needs), keys(found.offered)]).toEqual([['amazon', 'gorgias'], ['mcp:canva'], []])
    expect([countOf(found, 'all', 'all'), countOf(found, 'connected', 'all')]).toEqual([3, 2])
    expect(list(tools, { hit: () => false })).toEqual({ needs: [], connected: [], offered: [] })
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
  const group = (who: 'admin' | 'member', signsInBuiltIns = true) => list(tools, { who, states, signsInBuiltIns })

  test('for an Admin: what stopped first, then an unfinished connect, then a check or a choice, each with the button its page has', () => {
    const { needs, connected, offered } = group('admin')
    expect(needs.map(r => [r.name, r.line, r.action?.label, r.action?.does])).toEqual([
      ['Shopify', 'Its sign-in ended', 'Sign in again', 'reconnect'], ['Quill', 'Its sign-in ended', 'Sign in again', 'resume'], ['Keyed', 'Its saved key was refused', 'Add a new key', 'resume'],
      ['Ledger', "Didn't connect. The sign-in was refused.", 'Try again', 'resume'],
      ['Tide', 'Not in use. Too many actions to check.', 'Choose', 'permissions'], ['Lark', 'One action changed and needs a look', 'Review', 'resume'],
    ])
    expect(list({ details: { 'mcp:lark': mcp('Lark', 'live', { changed: 3 }) } }).needs[0]!.line).toBe('3 actions changed and need a look')
    // Paused, not answering, being connected by us, and only offered: nobody has to do anything, so each keeps its place.
    expect(connected.map(r => r.name)).toEqual(['Gorgias', 'Fine', 'Rest', 'Down'])
    expect(offered.map(r => r.name)).toEqual(['Meta Ads', 'Zendesk'])
    // The Connected view keeps the ones that have worked.
    expect(needs.filter(r => !r.connected).map(r => r.name)).toEqual(['Ledger'])
  })

  test('a paused one is paused first: a change to look at, a lost sign-in or an ended login leaves it under Connected', () => {
    const paused = { shopify: detail('Shopify', { paused: true }), 'mcp:lark': mcp('Lark', 'live', { changed: 1 }, true), 'mcp:quill': mcp('Quill', 'sign_in_again', {}, true) }
    const rows = list({ connected: ['shopify'], details: paused }, { states })
    expect([rows.needs, rows.connected.map(r => [r.name, r.working])]).toEqual([[], [['Shopify', false], ['Lark', false], ['Quill', false]]])
  })

  test('a Member reads the same ones, and gets no button', () => {
    const { needs } = group('member')
    expect(needs).toEqual(group('admin').needs.map(r => ({ ...r, action: null })))
  })

  test("a built-in tool this client can't sign in says who fixes it, with no button", () => {
    expect(group('admin', false).needs.find(r => r.name === 'Shopify')).toMatchObject({ action: null, line: 'Its sign-in ended. Inhouse support can fix it.' })
  })
})

describe('the sections', () => {
  const at = (name: string, category: ToolCategory) => detail(name, { category })
  const store = ['A', 'B', 'C', 'D', 'E', 'F', 'G']
  const whole = (n = 7): ToolList => list({
    connected: [...store.slice(0, n), 'stripe'],
    catalog: [{ k: 'xero', name: 'Xero', desc: '', category: 'money', accountId: 'x' }, { k: 'zendesk', name: 'Zendesk', desc: '', category: 'customers' }],
    details: { ...Object.fromEntries(store.map(k => [k, at(k, 'store')])), stripe: at('Stripe', 'money'), 'mcp:quill': { ...mcp('Quill', 'sign_in_again'), category: 'store' }, 'mcp:ledger': mcp('Ledger', 'waiting_key'), 'mcp:own': mcp('Own', 'live') },
  })
  const now = { who: 'admin', view: 'all', category: 'all', searching: false, folded: [] } as const
  const read = (sections: ReturnType<typeof sectionsOf>) => sections.map(s => [s.title, s.count, s.cards.map(c => c.row.name).join(' '), s.open])

  test('what needs a person first, then one per category with the connected ones first; a tool with no category is with the team ones', () => {
    expect(read(sectionsOf(whole(2), now))).toEqual([
      ['Needs you', 2, 'Quill Ledger', null], ['Store and shipping', 2, 'A B', null], ['Money', 2, 'Stripe Xero', null], ['Customers', 1, 'Zendesk', null], ['Team and files', 1, 'Own', null],
    ])
    expect(sectionsOf(whole(2), { ...now, who: 'member' })[0]!.title).toBe('Need an admin')
  })

  test('the Connected view puts what works in one section, and holds only what has worked', () => {
    // One category picked: its one section, without the store's own Xero or anything else only offered.
    expect(read(sectionsOf(whole(2), { ...now, view: 'connected', category: 'money' }))).toEqual([['Money', 1, 'Stripe', null]])
  })

  test('with every category, the Connected view has the same category sections as All, none of them empty, and Needs you only when something does', () => {
    expect(read(sectionsOf(whole(2), { ...now, view: 'connected' }))).toEqual([
      ['Needs you', 1, 'Quill', null], ['Store and shipping', 2, 'A B', null], ['Money', 1, 'Stripe', null], ['Team and files', 1, 'Own', null],
    ])
    const fine = list({ connected: ['stripe'], details: { stripe: at('Stripe', 'money') } })
    for (const view of ['all', 'connected'] as const) expect(read(sectionsOf(fine, { ...now, view }))).toEqual([['Money', 1, 'Stripe', null]])
  })

  test('a picked category is one section, what needs a person included, and its count in the menu is the cards it shows', () => {
    const list = whole()
    for (const view of ['all', 'connected'] as const) for (const category of ['store', 'money', 'customers', 'marketing', 'team'] as const) {
      const sections = sectionsOf(list, { ...now, view, category })
      expect(sections.length).toBeLessThanOrEqual(1)
      expect(sections[0]?.cards.length ?? 0).toBe(countOf(list, view, category))
      expect(sections[0]?.open ?? null).toBeNull()
    }
    expect(read(sectionsOf(list, { ...now, category: 'store' }))).toEqual([['Store and shipping', 8, 'Quill A B C D E F G', null]])
  })

  test('a section of more than six shows four until it is opened, and a search never folds one', () => {
    const of = (over: Partial<Parameters<typeof sectionsOf>[1]>, n = 7) => read(sectionsOf(whole(n), { ...now, ...over })).find(s => s[0] === 'Store and shipping')
    const folded = ['Store and shipping']
    expect(of({ folded })).toEqual(['Store and shipping', 7, 'A B C D', false])
    expect(of({ folded, searching: true })).toEqual(['Store and shipping', 7, 'A B C D E F G', null])
    expect(of({ folded }, 6)).toEqual(['Store and shipping', 6, 'A B C D E F', null])
  })

  test('every section starts open in both views, with a way to fold a long one', () => {
    for (const view of ['all', 'connected'] as const) {
      expect(read(sectionsOf(whole(), { ...now, view })).find(s => s[0] === 'Store and shipping')).toEqual(['Store and shipping', 7, 'A B C D E F G', true])
    }
  })
})
