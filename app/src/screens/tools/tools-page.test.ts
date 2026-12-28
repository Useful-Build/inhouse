// @vitest-environment jsdom
// The Tools page over the app's real store and the demo's real agent, when its tools read fails. Ways it could break,
// written first:
//  - a failed read leaves the page blank under the search box, with no error and no Retry;
//  - a failed read still offers the catalog's Connect (which tools are connected isn't known then);
//  - Retry doesn't bring the list back;
//  - a Retry over a list already drawn (the custom-tools line) flashes its rows to skeletons while it reads;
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

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove() })
beforeEach(() => {
  store.clear()
  demo!.reset()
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

  act(() => mock.failRead('tools'))
  await flush()
  expect(host.querySelector('[role=alert]')?.textContent).toContain("Couldn't load your tools.")
  expect(buttons('Connect')).toEqual([])
  expect(host.textContent).not.toContain('Not connected')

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
  expect(host.querySelector('[data-connection-note]')?.textContent).toContain('Your data stays in your Shopify account.')
  expect(host.querySelectorAll('[data-try-asking]').length).toBeGreaterThan(0)
  expect([...host.querySelectorAll('[data-can-line] h3')].map(l => l.textContent)).toEqual(['On its own', "Asks first, unless someone's auto-approval covers it"])
  expect([...host.querySelectorAll('[role="tab"]')].map(t => t.textContent)).toEqual(['Overview', 'Permissions18'])
  expect(host.querySelector('[data-remove-tool]')).toBeNull()
  expect(buttons('Disconnect')).toEqual([])
  act(() => root!.unmount()); host.remove()

  await openPage('xero')
  expect(host.querySelector('[role="tablist"]')).toBeNull()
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
    expect(fact('Status')).toBe('Access paused')
    expect(host.querySelector('[data-tool-notice]')?.textContent).toContain('Access is paused')
    await act(async () => { buttons('Resume access')[0]!.click() }); await flush()
    expect(host.querySelector('[data-tool-notice]')?.textContent).toContain("Shopify's sign-in ended")
  } finally { read.mockRestore() }
})

test('paused, Shopify keeps one notice with Resume access, asks nothing, and gives focus back to Pause access', async () => {
  await act(async () => { await agent.setToolPaused('shopify', true) })
  await openPage('shopify')
  expect(fact('Status')).toBe('Access paused')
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
