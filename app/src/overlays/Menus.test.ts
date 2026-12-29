// @vitest-environment jsdom
// The bell's pop-up and the words a notice carries. Ways it could break, written first:
//  - a teammate is told a message exists but not what it says;
//  - the agent's words pass as Inhouse's own (no headline or attribution beside them), or markup in them is drawn;
//  - a long message is cut with no way to read the rest;
//  - opening a message with nowhere of its own to go leaves for Today; one with a link doesn't follow it.
// And the panels' own code, which loads outside Today's first load:
//  - a first click before it is in opens nothing, or needs a second click;
//  - a load that fails leaves the bell saying it is open with nothing there, and never tries again.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { NotificationItem } from '../../shared/contract/notifications'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { agent } = await import('../agent')
const { useUi } = await import('../state/store')
const { AccountMenu, Notifications } = await import('./Menus')
const { menuPanels } = await import('./menu-panels')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const WHO = "Sent by your Inhouse agent in Dana's task"
const message = (o: Partial<NotificationItem> = {}): NotificationItem => ({
  id: 'n1', icon: 'notifications', text: 'Message from your Inhouse agent', who: WHO, at: { iso: '2026-12-01T09:00:00.000Z', ms: Date.UTC(2026, 11, 1, 9) },
  unread: true, link: { to: 'page', page: 'today' }, body: 'Delivery moved\n\nThe supplier now ships Friday', ...o,
})

let root: ReturnType<typeof createRoot> | null = null
let read: ReturnType<typeof vi.spyOn>
const go = vi.fn()
const realGo = useUi.getState().go
const open = async (item: NotificationItem) => {
  await menuPanels.load()
  const items = [item]
  vi.spyOn(agent, 'listNotifications').mockImplementation(() => items)
  useUi.setState({ pop: 'notif', go })
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(Notifications, null, createElement('button', { type: 'button' }, 'Bell'))))
}
const button = (name: string | RegExp) => [...document.body.querySelectorAll<HTMLButtonElement>('[data-notices-scroll] button')]
  .find(b => (typeof name === 'string' ? b.textContent === name : name.test(b.textContent ?? ''))) ?? null
const body = () => document.body.querySelector<HTMLElement>('[data-notice-body]')
/** jsdom lays nothing out, so the text is given a height taller than its box. */
const cutOff = () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60)
}

beforeEach(() => { go.mockClear(); read = vi.spyOn(agent, 'markNoticesRead').mockResolvedValue(undefined) })
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; useUi.setState({ pop: null, go: realGo }); vi.restoreAllMocks() })

describe("a notice's own words in the bell", () => {
  test('both lines show under the fixed headline and who sent it', async () => {
    await open(message())
    expect(body()?.textContent).toBe('Delivery moved\n\nThe supplier now ships Friday')
    expect(body()?.className).toContain('whitespace-pre-line')
    expect(button(/Message from your Inhouse agent/)?.textContent).toContain(WHO)
  })

  test('markup in them is text, never drawn', async () => {
    await open(message({ body: '<b>Hi</b> <a href="https://example.com">[x](y)</a>' }))
    expect(body()?.textContent).toBe('<b>Hi</b> <a href="https://example.com">[x](y)</a>')
    expect(body()?.children).toHaveLength(0)
  })

  test('a long one can be read in full, and opening its row shows it instead of leaving for Today', async () => {
    cutOff()
    await open(message())
    expect(button('Show more')?.getAttribute('aria-expanded')).toBe('false')
    expect(body()?.className).toContain('line-clamp-3')
    await act(async () => button(/Message from/)!.click())
    expect(read).toHaveBeenCalledWith(['n1'])
    expect(go).not.toHaveBeenCalled()
    expect(useUi.getState().pop).toBe('notif')
    expect(body()?.className).not.toContain('line-clamp-3')
    await act(async () => button('Show less')!.click())
    expect(body()?.className).toContain('line-clamp-3')
  })

  test('one with a link of its own follows it; Show more only opens the text', async () => {
    cutOff()
    await open(message({ link: { to: 'page', page: 'routines' } }))
    await act(async () => button('Show more')!.click())
    expect(read).toHaveBeenCalledWith(['n1'])
    expect(go).not.toHaveBeenCalled()
    await act(async () => button(/Message from/)!.click())
    expect(go).toHaveBeenCalledWith('routines')
  })

  test('a notice with no words of its own is its row alone', async () => {
    const { body: _none, ...plain } = message()
    await open(plain)
    expect(body()).toBeNull()
    await act(async () => button(/Message from/)!.click())
    expect(go).toHaveBeenCalledWith('today')
  })
})

describe("the panels' code", () => {
  /** The code not loaded yet: `load` answers when the test says. */
  const notLoaded = () => {
    const real = menuPanels.get()!
    let answer!: { ok: () => void; fail: () => void }
    vi.spyOn(menuPanels, 'get').mockReturnValue(undefined)
    const load = vi.spyOn(menuPanels, 'load').mockImplementation(() => new Promise((ok, fail) => { answer = { ok: () => ok(real), fail: () => fail(new Error('gone')) } }))
    return { load, answer: () => answer }
  }
  const show = async (menu: typeof Notifications | typeof AccountMenu) => {
    const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    await act(async () => root!.render(createElement(menu, null, createElement('button', { type: 'button' }, 'Open'))))
  }
  beforeEach(async () => { await menuPanels.load() })

  test.each([['notif', Notifications, 'Notifications'], ['me', AccountMenu, 'Your settings']] as const)('%s: nothing loads until it opens, and one open is enough when the code comes later', async (pop, menu, words) => {
    const code = notLoaded()
    await show(menu)
    expect(code.load).not.toHaveBeenCalled()
    await act(async () => useUi.setState({ pop }))
    expect(document.body.textContent).not.toContain(words)
    await act(async () => code.answer().ok())
    expect(document.body.textContent).toContain(words)
  })

  test("the phone's drawer: one tap opens it when the code comes later", async () => {
    const { Sidebar } = await import('../shell/Sidebar')
    const { TooltipProvider } = await import('@/components/ui/tooltip')
    const code = notLoaded()
    useUi.setState({ phone: true })
    const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Sidebar))))
    expect(code.load).not.toHaveBeenCalled()
    await act(async () => useUi.setState({ sideOpen: true }))
    await act(async () => code.answer().ok())
    expect(document.body.querySelector('[role="dialog"] #sidebar')).not.toBeNull()
    act(() => useUi.setState({ sideOpen: false, phone: false }))
  })

  test('one already in shows in the same render as the open', async () => {
    await show(AccountMenu)
    act(() => useUi.setState({ pop: 'me' }))
    expect(document.body.textContent).toContain('Your settings')
  })

  test('a load that fails closes the menu and says so, and the next open tries again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const code = notLoaded()
    await show(Notifications)
    await act(async () => useUi.setState({ pop: 'notif' }))
    await act(async () => code.answer().fail())
    expect(useUi.getState().pop).toBeNull()
    expect(useUi.getState().toasts.at(-1)?.text).toBe("Couldn't open notifications. Reload and try again.")
    await act(async () => useUi.setState({ pop: 'notif' }))
    await act(async () => code.answer().ok())
    expect(document.body.textContent).toContain('Notifications')
  })
})
