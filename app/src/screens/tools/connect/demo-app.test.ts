// @vitest-environment jsdom
// The demo shows the team's-own-app steps and the API key option on sample data, over the app's real store and the demo's
// real agent (no fake agent). Ways it could break, written first:
//  - GitHub's address doesn't reach the two app steps, or shows a return address that could be a real one;
//  - the refused-app state can't be reached, or can't be left by pasting the app again;
//  - a key in place of a sign-in can't be walked to Connected, or the demo keeps or shows the key;
//  - anything is asked of a server, or the browser leaves.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
const memory = () => ({ getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
vi.stubGlobal('localStorage', memory())
const leave = vi.hoisted(() => vi.fn())
vi.mock('./leave', () => ({ leaveFor: leave }))

const { agent, demo } = await import('../../../agent')
const { useUi } = await import('../../../state/store')
const { ConnectTool } = await import('./index')
const { TooltipProvider } = await import('@/components/ui/tooltip')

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
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.stubGlobal('localStorage', memory()) })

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
const nothingLeft = () => { expect(asked).not.toHaveBeenCalled(); expect(leave).not.toHaveBeenCalled() }

describe("the demo's team's-own-app steps", () => {
  test("GitHub's address: the example return address and its permissions, a first app turned away, then pasted again and Connected", async () => {
    await show()
    await fill('connect-address', 'https://api.githubcopilot.com/mcp/')
    await press('Check the address')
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
    await press('Check the address')
    await press('Use an API key instead')
    await fill('connect-key', 'demo-key-one')
    await press('Save key and connect')
    expect((await connected()).querySelector('h2')?.textContent).toBe('Kestreldesk is connected')
    expect(document.body.innerHTML).not.toContain('demo-key-one')
    expect(agent.read().tools.details['mcp:kestreldesk']?.connection).toMatchObject({ state: 'live', path: 'key' })
    nothingLeft()
  })
})
