// @vitest-environment jsdom
// The Tools page over the app's real store and the demo's real agent, when its tools read fails. Ways it could break,
// written first:
//  - a failed read leaves the page blank under the search box, with no error and no Retry;
//  - a failed read still offers the catalog's Connect (which tools are connected isn't known then);
//  - Retry doesn't bring the list back;
//  - a Retry over a list already drawn (the custom-tools line) flashes its rows to skeletons while it reads;
//  - Check for updates leaves a checked tool under Needs you, loses the focus when its results close, or shows for a Member;
//  - a card's menu offers what its page doesn't, or its action doesn't happen; a card with nothing to press says nothing;
//  - a picked category hides its count or keeps the other sections, or a long section can't be opened;
//  - a built-in tool's page offers a Reconnect that this client can only refuse, and doesn't say who fixes the login.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SUPPORT_LINE } from '../../../shared/support-contact'
import type { MockAgent } from '../../agent/mock'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { agent, demo } = await import('../../agent')
// The demo entry's client is the mock, with its test hook for a failed read.
const mock = agent as MockAgent
const { useUi } = await import('../../state/store')
const { Tools, ToolPage } = await import('../Tools')
const { TooltipProvider } = await import('@/components/ui/tooltip')
const { closeUpdates, updatesNow } = await import('./updates')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove() })
beforeEach(() => {
  store.clear()
  demo!.reset()
  closeUpdates()
  useUi.setState({ page: 'apps', phone: false })
})

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve)) })
const buttons = (name: string) => [...host.querySelectorAll('button')].filter(b => b.textContent?.trim() === name)

test('a failed tools read says so with Retry, offers no Connect, and Retry brings the list back', async () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Tools))))
  await flush()
  expect(host.querySelector('[role=alert]')).toBeNull()
  expect(host.textContent).toContain('Connected')
  expect(host.querySelector('[data-not-connected]')).not.toBeNull()

  act(() => mock.failRead('tools'))
  await flush()
  expect(host.querySelector('[role=alert]')?.textContent).toContain("Couldn't load your tools.")
  expect(buttons('Connect')).toEqual([])
  expect(host.querySelector('[data-not-connected]')).toBeNull()

  await act(async () => buttons('Retry')[0]!.click())
  await flush()
  expect(host.querySelector('[role=alert]')).toBeNull()
  expect(host.textContent).toContain('Connected')
})

test('the custom-tools Retry keeps the drawn rows while it reads again, with no skeleton', async () => {
  act(() => demo!.setDemo({ scenario: 'Tool disconnected' }))
  let finish = () => {}
  const read = vi.spyOn(agent, 'retry').mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
  try {
    host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Tools))))
    await flush()
    expect(host.textContent).toContain("Couldn't load your custom tools")
    expect(host.textContent).toContain('Connected')
    await act(async () => { buttons('Retry')[0]!.click() })
    expect(read).toHaveBeenCalledWith('tools')
    // The re-read is still out: the built-in rows stay drawn behind the banner, never skeletons.
    expect(host.querySelector('[data-list-loading]')).toBeNull()
    expect(host.textContent).toContain('Connected')
    await act(async () => { finish() })
    expect(host.querySelector('[data-list-loading]')).toBeNull()
    expect(host.textContent).toContain('Connected')
  } finally { read.mockRestore() }
})

test.each([[true, true], [false, false]])('a signed-out Shopify, with a client that signs built-in tools in (%s): Reconnect offered %s, else who fixes it', async (signsIn, offered) => {
  const from = agent.read()
  const tools = { ...from.tools, connection: { ...from.tools.connection, shopify: { status: 'disconnected' as const, since: from.routines[0]!.last!.at } } }
  const read = vi.spyOn(agent, 'read').mockReturnValue({ ...from, tools })
  const can = vi.spyOn(agent, 'signsInBuiltIns').mockReturnValue(signsIn)
  try {
    useUi.setState({ page: 'app', appKey: 'shopify' })
    host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    await act(async () => root!.render(createElement(TooltipProvider, null, createElement(ToolPage))))
    await flush()
    expect(buttons('Sign in again')).toHaveLength(offered ? 1 : 0)
    expect(host.textContent?.includes(`Inhouse sets up this login. ${SUPPORT_LINE}`)).toBe(!offered)
    // One notice, for the login. There's nothing to pause while it can't be read.
    expect(host.querySelectorAll('[data-tool-notice]')).toHaveLength(1)
    expect(host.textContent).toContain("Shopify's sign-in ended")
    expect(buttons('Pause access')).toHaveLength(0)
  } finally { read.mockRestore(); can.mockRestore() }
})

/** A built-in tool's page, over the demo's own data. */
const openPage = async (key: string) => {
  useUi.setState({ page: 'app', appKey: key })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(ToolPage))))
  await vi.waitFor(async () => { await flush(); if (host.textContent!.includes('Reading its actions')) throw new Error('not read yet') })
}
const fact = (label: string) => host.querySelector(`[data-fact="${label}"] dd`)?.textContent

test('Shopify and a sample tool fill the same page: what applies shows, and what does not is left out', async () => {
  await openPage('shopify')
  expect([...host.querySelectorAll('[data-fact]')].map(f => f.getAttribute('data-fact'))).toEqual(['Status', 'Since', 'Used by', 'Actions', 'Last read'])
  expect(fact('Actions')).toBe('Kept up to date by Inhouse')
  expect(host.querySelector('[data-connection-note]')?.textContent).toBe('Connected through a custom app on your store, set up by Inhouse support.')
  expect(host.querySelectorAll('[data-try-asking]').length).toBeGreaterThan(0)
  expect([...host.querySelectorAll('[data-can-line] h3')].map(l => l.textContent)).toEqual(['On its own', 'Asks first'])
  expect([...host.querySelectorAll('[role="tab"]')].map(t => t.textContent)).toEqual(['Overview', 'Permissions30'])
  expect(host.querySelector('[data-remove-tool]')).toBeNull()
  expect(buttons('Disconnect')).toEqual([])
  act(() => root!.unmount()); host.remove()

  await openPage('xero')
  expect(host.querySelector('[role="tablist"]')).toBeNull()
  expect(host.querySelector('[data-connection-note]')).toBeNull()
  expect([...host.querySelectorAll('[data-can-line] h3')].map(l => l.textContent)).toEqual(['On its own', "Can't change anything"])
})

test('Permissions on Shopify says what Ask first means there: someone\'s auto-approval can cover a change', async () => {
  await openPage('shopify')
  await act(async () => { host.querySelector<HTMLElement>('[role="tab"]:last-child')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })) }); await flush()
  expect(host.textContent).toContain("It waits for your approval, unless someone's auto-approval covers it.")
  expect(host.textContent).not.toContain('It waits for your approval each time.')
})

test('a sample tool that can draft changes says so, and never that it is read only', async () => {
  const from = agent.read()
  const xero = { ...from.tools.details.xero!, acts: true, draft: 'Draft invoices' }
  const read = vi.spyOn(agent, 'read').mockReturnValue({ ...from, tools: { ...from.tools, details: { ...from.tools.details, xero } } })
  try {
    await openPage('xero')
    expect([...host.querySelectorAll('[data-can-line]')].map(l => l.querySelector('h3 + div')!.textContent)).toEqual([xero.read, 'Draft invoices'])
    expect(host.querySelector('[data-can-line="none"]')).toBeNull()
  } finally { read.mockRestore() }
})

test('paused with its sign-in ended too, Shopify says it is paused first; Resume access is there, and then the sign-in', async () => {
  await act(async () => { await agent.setToolPaused('shopify', true) })
  const from = agent.read()
  const tools = { ...from.tools, connection: { ...from.tools.connection, shopify: { status: 'disconnected' as const, since: from.routines[0]!.last!.at } } }
  const read = vi.spyOn(agent, 'read').mockReturnValue({ ...from, tools })
  try {
    await openPage('shopify')
    expect(fact('Status')).toBe('Paused')
    expect(host.querySelector('[data-tool-notice]')?.textContent).toContain('Access is paused')
    await act(async () => { buttons('Resume access')[0]!.click() }); await flush()
    expect(host.querySelector('[data-tool-notice]')?.textContent).toContain("Shopify's sign-in ended")
  } finally { read.mockRestore() }
})

test('paused, Shopify keeps one notice with Resume access, asks nothing, and gives focus back to Pause access', async () => {
  await act(async () => { await agent.setToolPaused('shopify', true) })
  await openPage('shopify')
  expect(fact('Status')).toBe('Paused')
  expect(host.querySelector('[data-tool-notice]')?.textContent).toContain('Access is paused')
  expect(host.querySelectorAll('[data-try-asking]')).toHaveLength(0)
  expect(host.querySelector('[aria-label^="Ask about"]')).toBeNull()
  expect(host.querySelector('[data-can]')).toBeNull()
  buttons('Resume access')[0]!.focus()
  await act(async () => { buttons('Resume access')[0]!.click() }); await flush()
  expect(host.querySelector('[data-tool-notice]')).toBeNull()
  // Resume went with the notice: focus is on Pause access, which took its place.
  expect(document.activeElement?.textContent).toBe('Pause access')
})

const openList = async () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Tools))))
  await flush()
}
const checkButton = () => host.querySelector<HTMLElement>('[data-check-updates]')
/** Presses it and waits for the last answer (the demo's connections load on the first one). */
const check = () => act(async () => { checkButton()!.click(); await vi.waitFor(() => expect(updatesNow()?.finishedAt).toBeTruthy()) })
const needs = () => [...host.querySelectorAll('[data-needs]')].map(e => e.getAttribute('data-needs'))

test('Check for updates says what changed, and a checked tool leaves Needs you', async () => {
  act(() => demo!.setDemo({ scenario: 'Normal' }))
  await openList()
  expect(needs()).toEqual(['mcp:ledgerline', 'mcp:larkdesk', 'mcp:tidewell'])
  await check()
  const panel = () => host.querySelector('[data-updates=done]')
  expect(panel()?.querySelector('h2')?.textContent).toBe('Checked 3 connectors just now')
  expect(panel()?.textContent).toContain('1 has no changes.')
  expect([...panel()!.querySelectorAll('[data-update-row]')].map(e => e.getAttribute('data-update-row'))).toEqual(['mcp:larkdesk', 'mcp:higgsfield'])
  expect(needs()).toEqual(['mcp:ledgerline', 'mcp:tidewell'])
  expect(host.querySelector('[data-mcp-row="mcp:higgsfield"] [data-row-status]')?.textContent).toBe('2 new')

  await act(async () => host.querySelector<HTMLElement>('[aria-label="Close results"]')!.click())
  expect(panel()).toBeNull()
  expect(document.activeElement).toBe(checkButton())

  // The next check finds nothing new.
  await check()
  expect(panel()?.textContent).toContain('Nothing changed.')
})

const type = async (text: string) => {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Search connectors"], [aria-label="Search connectors"] input')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })) })
  return input
}
const showConnected = () => act(async () => [...host.querySelectorAll<HTMLElement>('[aria-label="Show connectors"] button')].at(-1)!.click())

test("the Connected view says a search matched only what isn't connected, and See all connectors keeps the search", async () => {
  act(() => demo!.setDemo({ scenario: 'Normal' }))
  await openList()
  await showConnected()
  const input = await type('mailchimp')
  expect(host.textContent).toContain('Nothing connected matches "mailchimp"')
  // The one beside the search stays; nothing offers to add what is already offered.
  expect([...host.querySelectorAll('button')].filter(b => b.textContent?.endsWith('Add by address'))).toHaveLength(1)
  await act(async () => buttons('See all connectors')[0]!.click())
  expect(input.value).toBe('mailchimp')
  expect([...host.querySelectorAll('[data-tool-row]')].map(e => e.getAttribute('data-not-connected'))).toEqual(['mailchimp'])
  await type('zzz')
  expect(host.textContent).toContain('Nothing matches "zzz"')
})

test("while the custom tools can't be read, the list counts nothing and never says nothing matches or is connected", async () => {
  act(() => demo!.setDemo({ scenario: 'Tool disconnected' }))
  await openList()
  expect(host.querySelector('[aria-label="Show connectors"]')!.textContent).toBe('AllConnected')
  expect([...host.querySelectorAll('h2')].map(h => h.textContent).filter(t => /\d/.test(t!))).toEqual([])
  await showConnected()
  await type('zzz')
  expect(host.querySelectorAll('[data-tool-row]')).toHaveLength(0)
  expect(host.textContent).toContain("Couldn't load your custom tools")
  expect(host.textContent).not.toMatch(/Nothing/)
})

test('a Member reads what needs an admin, with nothing to check or press', async () => {
  act(() => demo!.setDemo({ scenario: 'Normal', viewAs: 'member' }))
  await openList()
  expect(host.textContent).toContain('Need an admin')
  expect(checkButton()).toBeNull()
  expect(host.querySelectorAll('[data-needs] button:not([data-row-main]), [data-not-connected] button:not([data-row-main])')).toHaveLength(0)
})

const press = (el: Element, key = 'Enter') => act(async () => { (el as HTMLElement).focus(); el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key })) })
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role=menuitem], [role=menuitemradio]')]
const headings = () => [...host.querySelectorAll('section[aria-label] h2')].map(h => h.textContent)
const more = (name: string) => host.querySelector<HTMLElement>(`[aria-label="More for ${name}"]`)

test('a category shows only its own section, the menu says how many each holds, and All categories brings the rest back', async () => {
  act(() => demo!.setDemo({ scenario: 'Normal' }))
  await openList()
  expect(headings()).toEqual(['Needs you 3', 'Store and shipping 5', 'Money 4', 'Customers 2', 'Marketing 7', 'Team and files 4'])
  const menu = () => host.querySelector('[data-category-menu]')!
  await press(menu())
  expect(menuItems().map(i => [i.querySelector('span')!.textContent, i.lastElementChild!.textContent, i.getAttribute('aria-checked')])).toEqual([
    ['All categories', '25', 'true'], ['Store and shipping', '5', 'false'], ['Money', '5', 'false'], ['Customers', '4', 'false'], ['Marketing', '7', 'false'], ['Team and files', '4', 'false'],
  ])
  await act(async () => menuItems()[2]!.click())
  expect(headings()).toEqual(['Money 5'])
  expect(menu().textContent).toContain('Money')
  await showConnected()
  expect(headings()).toEqual(['Money 1'])
  await type('zendesk')
  expect(host.textContent).toContain('Nothing connected in Money matches "zendesk"')
  await act(async () => buttons('See all connectors')[0]!.click())
  expect(headings()).toEqual(['Customers 1'])
})

test('the Connected view files what works under the same categories, with no other heading', async () => {
  act(() => demo!.setDemo({ scenario: 'Normal' }))
  await openList()
  await showConnected()
  expect(headings()).toEqual(['Needs you 2', 'Store and shipping 3', 'Money 1', 'Customers 1', 'Marketing 2', 'Team and files 1'])
})

test('a long section shows four and opens to the rest', async () => {
  act(() => demo!.setDemo({ scenario: 'Normal' }))
  await openList()
  const cards = () => host.querySelectorAll('section[aria-label=Marketing] [data-tool-row]').length
  const fold = () => host.querySelector<HTMLElement>('section[aria-label=Marketing] [aria-expanded]:not([aria-haspopup])')!
  // Open as the page opens; folded, it's the first four.
  expect([cards(), fold().textContent]).toEqual([7, expect.stringContaining('Show less')])
  await act(async () => fold().click())
  expect([cards(), fold().getAttribute('aria-expanded')]).toEqual([4, 'false'])
  await act(async () => fold().click())
  expect([cards(), fold().getAttribute('aria-expanded')]).toEqual([7, 'true'])
})

test('an unfinished connect can be removed from its card, once asked; one that has worked has no Remove there', async () => {
  act(() => demo!.setDemo({ scenario: 'Normal' }))
  await openList()
  expect([more('Larkdesk'), more('Tidewell')]).toEqual([null, null])
  const ask = () => document.querySelector('[role=alertdialog], [role=dialog]')
  const pick = async () => {
    await press(more('Ledgerline')!)
    expect(menuItems().map(i => i.querySelector('span')!.nextSibling!.textContent)).toEqual(['Remove'])
    await act(async () => menuItems()[0]!.click())
  }
  const answer = (label: string) => act(async () => [...ask()!.querySelectorAll('button')].find(b => b.textContent === label)!.click())
  await pick()
  // Nothing was ever signed in, so it says nothing about signing out.
  expect(ask()?.textContent).toContain('Inhouse deletes Ledgerline here.')
  await answer('Cancel'); await flush()
  expect(needs()).toContain('mcp:ledgerline')
  await pick()
  await answer('Remove')
  await vi.waitFor(async () => { await flush(); expect(needs()).toEqual(['mcp:larkdesk', 'mcp:tidewell']) })
  expect(useUi.getState().toasts.map(t => t.text)).toContain('Ledgerline is removed.')
})

test('a card with nothing to press opens a few words on who connects it, and closes again', async () => {
  act(() => demo!.setDemo({ scenario: 'Normal' }))
  await openList()
  const card = (k: string) => host.querySelector(`[data-not-connected="${k}"]`)!
  const say = async (k: string) => {
    await act(async () => card(k).querySelector<HTMLElement>('[data-card-open]')!.click())
    const text = document.querySelector('[role=dialog]')!.textContent
    await act(async () => document.querySelector<HTMLElement>('[role=dialog] [aria-label=Close]')!.click())
    expect(document.querySelector('[role=dialog]')).toBeNull()
    return text
  }
  expect(card('klaviyo').textContent).toContain('Live by Nov 20')
  expect(await say('klaviyo')).toContain('Inhouse support is setting this up. It goes live by Friday, November 20.')
  expect(card('zendesk').textContent).toContain('On request')
  expect(await say('zendesk')).toContain("Inhouse support sets this one up for you, so there's nothing to connect yourself.")
  // A Member's card for a tool an Admin can connect names who to ask.
  act(() => root!.unmount()); host.remove()
  act(() => demo!.setDemo({ scenario: 'Normal', viewAs: 'member' }))
  await openList()
  expect(await say('stripe')).toMatch(/Only an admin can connect it\. Ask \S/)
})

test("a card's menu pauses and resumes in place, and removes a tool once asked; a Member's cards have none", async () => {
  act(() => demo!.setDemo({ scenario: 'Normal' }))
  await openList()
  const labels = async (name: string) => { await press(more(name)!); return menuItems().map(i => i.querySelector('span')!.nextSibling!.textContent) }
  // What its page offers: a built-in tool of the demo's has no Disconnect or Remove there.
  expect(await labels('Xero')).toEqual(['Pause access'])
  await act(async () => menuItems()[0]!.click()); await flush()
  const xero = () => more('Xero')!.closest('[data-tool-row]')!
  expect(xero().querySelector('[data-row-status]')?.textContent).toBe('Paused')
  expect(agent.read().tools.details.xero!.paused).toBe(true)
  expect(await labels('Xero')).toEqual(['Resume access'])
  await act(async () => menuItems()[0]!.click()); await flush()
  expect(xero().querySelector('[data-row-status]')).toBeNull()

  expect(await labels('Higgsfield')).toEqual(['Pause access', 'Disconnect', 'Remove'])
  const ask = () => document.querySelector('[role=alertdialog], [role=dialog]')
  await act(async () => menuItems()[1]!.click())
  expect(ask()?.textContent).toContain('Its permissions are kept for when you connect it again.')
  await act(async () => [...ask()!.querySelectorAll('button')].find(b => b.textContent === 'Cancel')!.click()); await flush()
  await labels('Higgsfield')
  await act(async () => menuItems()[2]!.click())
  expect(ask()?.textContent).toContain('Remove Higgsfield?')
  await act(async () => [...ask()!.querySelectorAll('button')].find(b => b.textContent === 'Remove')!.click())
  await vi.waitFor(async () => { await flush(); expect(more('Higgsfield')).toBeNull() })
  expect(ask()).toBeNull()

  act(() => root!.unmount()); host.remove()
  act(() => demo!.setDemo({ scenario: 'Normal', viewAs: 'member' }))
  await openList()
  expect(host.querySelectorAll('[aria-label^="More for"]')).toHaveLength(0)
})
