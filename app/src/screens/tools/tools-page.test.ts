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
    expect(buttons('Reconnect')).toHaveLength(offered ? 1 : 0)
    expect(host.textContent?.includes(`Inhouse sets up this login. ${SUPPORT_LINE}`)).toBe(!offered)
    // Pausing still works either way.
    expect(buttons('Pause access')).toHaveLength(1)
  } finally { read.mockRestore(); can.mockRestore() }
})
