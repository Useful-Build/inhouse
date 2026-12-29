// @vitest-environment jsdom
// The connect dialog in the demo, rendered over the app's real store and the demo's real agent (no fake agent). Ways it could break,
// written first:
//  - a catalog tool, or an address, can't be walked from the dialog to Connected in the demo;
//  - the demo asks the address, or leaves the page for a sign-in (a request goes out, or the browser is sent anywhere);
//  - the demo says nothing about skipping the sign-in, or its first connect isn't the safe defaults (reads allowed, the rest ask);
//  - the connected tool doesn't reach the Tools list, or outlives Reset demo;
//  - GitHub's address doesn't reach the two app steps, or shows a return address that could be a real one;
//  - the refused-app state can't be reached, or can't be left by pasting the app again;
//  - a key in place of a sign-in can't be walked to Connected, or the demo keeps or shows the key.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const leave = vi.hoisted(() => vi.fn())
vi.mock('./leave', () => ({ leaveFor: leave }))

const { agent, demo } = await import('../../../agent')
const { useUi } = await import('../../../state/store')
const { ConnectTool } = await import('./index')
const { TooltipProvider } = await import('@/components/ui/tooltip')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await Promise.all([
  import('../../../agent/mock-actions'),
  import('../../../agent/mock-connections'),
  import('../../chat/markdown/renderer'),
])

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const asked = vi.fn(() => Promise.reject(new Error('the demo made a request')))
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  store.clear(); sessionStorage.clear(); leave.mockReset(); asked.mockClear()
  vi.stubGlobal('fetch', asked)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  demo!.reset()
  useUi.setState({ page: 'connect', connectKey: '', connectEntry: '' })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } }) })

const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
const show = async () => { await act(async () => root.render(createElement(TooltipProvider, null, createElement(ConnectTool)))); await flush() }
const label = (b: Element) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
/** The demo's connections load with their first call (a chunk of their own), so a button may come a moment after the click before it. */
const press = async (name: string) => {
  const b = await vi.waitFor(() => {
    const found = [...document.body.querySelectorAll('button')].find(x => label(x) === name && !x.disabled)
    if (!found) throw new Error(`no button ${name}`)
    return found
  })
  await act(async () => { b.click() })
  await flush()
}
const shown = <T extends Element>(selector: string) => vi.waitFor(() => {
  const el = document.body.querySelector<T>(selector)
  if (!el) throw new Error(`no ${selector}`)
  return el
})
const fill = async (id: string, value: string) => {
  const el = document.body.querySelector<HTMLInputElement>(`#${id}`)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const connected = () => vi.waitFor(() => {
  const s = document.body.querySelector('[data-step="connected"] [data-connected]')
  if (!s) throw new Error('not connected yet')
  return s
})
/** How many of the connection's actions stand at each mode. */
const modes = async (key: string) => {
  const out: Record<string, number> = {}
  for (const t of (await agent.connections.tools(key)).tools) out[t.mode] = (out[t.mode] ?? 0) + 1
  return out
}
/** Nothing was asked of a server, and the browser never left. */
const nothingLeft = () => { expect(asked).not.toHaveBeenCalled(); expect(leave).not.toHaveBeenCalled() }
/** What must hold at the end of every walk: nothing was asked, nobody left, and the tool is live in the Tools list. */
const live = (key: string) => {
  nothingLeft()
  expect(agent.read().tools.details[key]?.connection).toMatchObject({ id: key, state: 'live', path: 'signin' })
}

describe('the demo walks the connect flow to Connected', () => {
  test('a tool by address: Address, found, Continue (the sign-in skipped, and said so), then the safe defaults and Connected with sample data', async () => {
    await show()
    expect(document.body.textContent).not.toContain("isn't part of this demo")
    await fill('connect-address', 'https://mcp.kestreldesk.com/mcp')
    await press('Continue')
    expect((await shown('[data-demo-signin]')).textContent).toBe('This is a demo, so it skips the sign-in and connects sample data.')
    await press('Sign in to Kestreldesk')
    const done = await connected()
    expect(done.querySelector('h2')?.textContent).toBe('Kestreldesk is connected')
    expect(done.textContent).toContain('Inhouse can use it from your next task.')
    // The safe defaults: its reads are allowed, every other action asks first.
    expect(await modes('mcp:kestreldesk')).toEqual({ read: 3, ask: 3 })
    live('mcp:kestreldesk')
  })

  test('an open address connects with safe defaults without asking for a login', async () => {
    await show()
    await fill('connect-address', 'https://openmere.example/mcp')
    await press('Continue')
    await press('Connect Openmere')
    await connected()
    expect((await modes('mcp:openmere')).read).toBe(3)
    expect(agent.read().tools.details['mcp:openmere']?.connection).toMatchObject({ state: 'live', path: 'none' })
    nothingLeft()
  })

  test('an address that needs a key opens the key form directly', async () => {
    await show()
    await fill('connect-address', 'https://keyhaven.example/mcp')
    await press('Continue')
    await shown('#connect-key')
    await fill('connect-key', 'demo-only')
    await press('Save key and connect')
    await connected()
    expect(agent.read().tools.details['mcp:keyhaven']?.connection).toMatchObject({ state: 'live', path: 'key' })
    nothingLeft()
  })

  test('a catalog tool made to receive store data: Connected offers trust ticked, still untrusted until Done, which trusts it', async () => {
    useUi.setState({ connectKey: '', connectEntry: 'mailchimp' })
    await show()
    // A catalog row's Connect checks the tool's own address as it opens, so the dialog is at the sign-in's Continue.
    await shown('[data-demo-signin]')
    expect(document.body.querySelector('[role="dialog"] h2')?.textContent).toBe('Connect Mailchimp')
    await press('Sign in to Mailchimp')
    const done = await connected()
    expect(done.querySelector('h2')?.textContent).toBe('Mailchimp is connected')
    const offer = done.querySelector('[data-connect-trust]')!
    expect(offer.getAttribute('data-connect-trust')).toBe('on')
    expect(offer.textContent).toContain("Share data from your other tools")
    expect(offer.querySelector('[role="checkbox"]')?.getAttribute('aria-checked')).toBe('true')
    // Ticked is an offer, never trust: nothing is saved until the Admin leaves by a button.
    live('mcp:mailchimp')
    expect(agent.read().tools.details['mcp:mailchimp']?.connection).toMatchObject({ trusted: false, logo: 'mailchimp' })
    await press('Done')
    await vi.waitFor(() => expect(agent.read().tools.details['mcp:mailchimp']?.connection).toMatchObject({ trusted: true }))
    expect(useUi.getState().page).toBe('apps')
  })

  test('unticked, Done leaves it untrusted; a catalog tool not made for store data, and a tool by address, offer no trust', async () => {
    useUi.setState({ connectKey: '', connectEntry: 'customerio' })
    await show()
    await press('Sign in to Customer.io')
    const done = await connected()
    await act(async () => { done.querySelector<HTMLButtonElement>('[data-connect-trust] [role="checkbox"]')!.click() })
    expect(done.querySelector('[data-connect-trust]')?.getAttribute('data-connect-trust')).toBe('off')
    await press('Done')
    expect(useUi.getState().page).toBe('apps')
    expect(agent.read().tools.details['mcp:customerio']?.connection).toMatchObject({ trusted: false })

    for (const key of ['notion', '']) {
      await act(async () => root.unmount()); root = createRoot(host)
      useUi.setState({ page: 'connect', connectKey: '', connectEntry: key })
      await show()
      if (key === '') { await fill('connect-address', 'https://mcp.kestreldesk.com/mcp'); await press('Continue') }
      await press(key === '' ? 'Sign in to Kestreldesk' : 'Sign in to Notion')
      expect((await connected()).querySelector('[data-connect-trust]')).toBeNull()
    }
    expect(agent.read().tools.details['mcp:notion']?.connection).toMatchObject({ trusted: false })
  })

  test('the sample\'s refused address: its sign-in comes back turned away, said beside the sign-in with what to do, and nothing connects', async () => {
    await show()
    await fill('connect-address', 'https://mcp.stillwater.example/mcp')
    await press('Continue')
    await press('Sign in to Stillwater')
    const notice = await shown('[data-connect-notice]')
    expect(notice.textContent).toContain("Stillwater didn't connect")
    expect(notice.textContent).toContain("We couldn't reach Stillwater.")
    expect(notice.textContent).toContain('Wait a minute, then sign in again.')
    expect(document.body.querySelector('[data-connected]')).toBeNull()
    expect(agent.read().tools.details['mcp:stillwater']?.connection).toMatchObject({ state: 'waiting_signin' })
    nothingLeft()
  })

  test("the sample's unfinished Ledgerline, opened from its row's Continue, finishes the same way", async () => {
    useUi.setState({ connectKey: 'ledgerline', connectEntry: '' })
    await show()
    await press('Sign in to Ledgerline')
    const done = await connected()
    expect(done.querySelector('h2')?.textContent).toBe('Ledgerline is connected')
    live('mcp:ledgerline')
  })

  test('the new tool is in the Tools list until Reset demo, and a name the sample holds is told, not connected', async () => {
    await show()
    await fill('connect-address', 'https://mcp.kestreldesk.com/mcp')
    await press('Continue')
    await press('Sign in to Kestreldesk')
    await connected()
    live('mcp:kestreldesk')
    demo!.reset()
    expect(agent.read().tools.details['mcp:kestreldesk']).toBeUndefined()

    await act(async () => root.unmount()); root = createRoot(host)
    useUi.setState({ connectKey: '', connectEntry: '' })
    await show()
    await fill('connect-address', 'https://mcp.larkdesk.com/mcp')
    await press('Continue')
    await press('Sign in to Larkdesk')
    expect((await shown('[data-connect-notice]')).textContent).toContain("We couldn't set it up")
    expect(document.body.querySelector('[data-connected]')).toBeNull()
    nothingLeft()
  })
})

describe("the demo's team's-own-app steps", () => {
  test("GitHub's address: the example return address and its permissions, a first app turned away, then pasted again and Connected", async () => {
    await show()
    await fill('connect-address', 'https://api.githubcopilot.com/mcp/')
    await press('Continue')
    expect((await shown('[data-redirect-address]')).textContent).toBe('https://brand.inhouse.example/api/connect/callback')
    expect(document.body.querySelector('[data-scopes]')?.textContent).toContain('Signing in lets Inhouse read and change your repositories, private ones too, and 9 more.')
    await press('Add ID and secret')
    await fill('connect-client-id', 'Iv23liQ8nR2xKp7vT4mZ')
    await fill('connect-client-secret', 'demo-secret-one')
    await press('Save app and sign in at github.com')
    // The demo's login server turns the first app away.
    expect((await shown('[data-connect-notice]')).textContent).toContain("github.com didn't accept that app")
    expect(document.body.querySelector<HTMLInputElement>('#connect-client-id')?.value).toBe('Iv23liQ8nR2xKp7vT4mZ')
    expect(document.body.querySelector<HTMLInputElement>('#connect-client-secret')?.value).toBe('')
    await fill('connect-client-secret', 'demo-secret-two')
    await press('Save app and sign in at github.com')
    expect((await connected()).querySelector('h2')?.textContent).toBe('GitHub is connected')
    expect(document.body.innerHTML).not.toContain('demo-secret')
    expect(agent.read().tools.details['mcp:github']?.connection).toMatchObject({ state: 'live', path: 'signin' })
    nothingLeft()
  })

  test('a key in place of a sign-in: the key form, Save key and connect, then Connected on the key path', async () => {
    await show()
    await fill('connect-address', 'https://mcp.kestreldesk.com/mcp')
    await press('Continue')
    await press('Use an API key instead')
    await fill('connect-key', 'demo-key-one')
    await press('Save key and connect')
    expect((await connected()).querySelector('h2')?.textContent).toBe('Kestreldesk is connected')
    expect(document.body.innerHTML).not.toContain('demo-key-one')
    expect(agent.read().tools.details['mcp:kestreldesk']?.connection).toMatchObject({ state: 'live', path: 'key' })
    nothingLeft()
  })
})
