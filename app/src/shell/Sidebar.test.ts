// @vitest-environment jsdom
// The sidebar over the app's real store and the demo's real agent. Ways it could break, written first:
//  - a frame streaming into one chat (a new view of it) redraws every other row, or a change to the agent's state does
//    (a row read the whole state for its time label, or got a new handler on every render);
//  - a row that does change (its title, its running dot) keeps showing the old one;
//  - while the chat list is read, Recent tasks is gone or empty, so the rows drop in under nothing once it lands; or the
//    chats started in this browser show first and move as the server's rows sort in around them;
//  - a nav item's page chunk (or Settings', on the account row) loads only on the click, so a first visit shows the
//    page's loading fallback.
import { act, createElement, Fragment } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { AgentData } from '../agent/types'

// A row's tooltip holds its title and renders exactly when the row does: what is drawn tells which rows rendered.
const drawn = vi.hoisted(() => [] as string[])
vi.mock('@/components/ui/tooltip', async () => {
  const { createElement: h, Fragment: F } = await import('react')
  const pass = ({ children }: { children?: ReactNode }) => h(F, null, children)
  return {
    TooltipProvider: pass, Tooltip: pass, TooltipTrigger: pass,
    TooltipContent: ({ children }: { children?: ReactNode }) => { if (typeof children === 'string') drawn.push(children); return null },
  }
})

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { agent, demo } = await import('../agent')
const { chatEntries, useUi } = await import('../state/store')
const { reduce, emptyView } = await import('../screens/chat/run')
const { Sidebar } = await import('./Sidebar')
const { readAsks } = await import('./asks-count')
const { setPageChunks } = await import('./page-chunks')
const PINNED_HINT_KEY = 'inhouse.ui.pins'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
const mount = async () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(Fragment, null, createElement(Sidebar))))
}
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); document.body.innerHTML = ''; vi.restoreAllMocks() })
beforeEach(() => { store.clear(); demo!.reset(); drawn.length = 0 })

const listed = () => chatEntries(agent.read(), useUi.getState().started, agent.getSnapshot()).filter(c => !c.pinned)
const at = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
/** One live frame into chat `cid`, through the run reducer, as the store takes it: a new view of that chat. */
const frame = (cid: string, ev: Parameters<typeof reduce>[1]) =>
  act(() => useUi.setState(s => ({ views: { ...s.views, [cid]: reduce(s.views[cid] ?? emptyView(), ev, at(5000), 'r_live') } })))

describe('rows', () => {
  test("a list read past its first page adds no rows here: the newest 50, the pinned ones and the open task, with the rest under See all", async () => {
    const d = agent.read()
    const chats = Array.from({ length: 120 }, (_, i) => ({ id: `c${i}`, title: `Task ${i}`, at: at(1_000_000 - i), openedAt: at(1_000_000), turns: [] }))
    vi.spyOn(agent, 'read').mockReturnValue({ ...d, chat: { ...d.chat, chats } })
    const st = agent.getSnapshot()
    vi.spyOn(agent, 'getSnapshot').mockReturnValue({ ...st, chatPinned: { c100: true } })
    act(() => useUi.setState({ page: 'chats', chatList: false, fresh: false, chatId: 'c110', started: [] }))
    await mount()
    const shown = [...host.querySelectorAll('[data-chat-row]')].map(r => r.getAttribute('data-chat-row'))
    expect(shown).toEqual(['c100', ...Array.from({ length: 50 }, (_, i) => `c${i}`), 'c110'])
  })

  test('50 live frames in one chat redraw no other row, nor does a change to the agent state; the chat that changes does', async () => {
    await mount()
    const [live, ...others] = listed()
    expect(others.length, 'the sample data lists several recent chats').toBeGreaterThan(2)
    expect(drawn).toEqual(expect.arrayContaining([live!.title, ...others.map(c => c.title)]))
    // The rows with something waiting draw again once the demo's cards are in, which load on demand: counting starts after.
    await act(() => readAsks())
    expect([...host.querySelectorAll('[data-chat-row]')].filter(r => r.textContent!.includes('Needs you')).length, 'the waiting rows say so').toBeGreaterThan(0)
    drawn.length = 0
    // The chat starts answering: its row gains its dot, so it alone draws again.
    act(() => useUi.setState(s => ({ runs: { ...s.runs, [live!.id]: { runId: 'r_live', turnId: null, token: 1, sent: [], sends: 0, asked: 't_live' } } })))
    expect(drawn).toEqual([live!.title])
    expect(host.querySelector(`[data-chat-row="${live!.id}"] [data-chat-open]`)?.getAttribute('aria-describedby')).toBeTruthy()
    drawn.length = 0

    frame(live!.id, { type: 'run.started', runId: 'r_live', chatId: live!.id })
    frame(live!.id, { type: 'turn.started', turnId: 't_live', model: 'opus' })
    for (let n = 0; n < 48; n++) {
      frame(live!.id, { type: 'part', turnId: 't_live', messageId: 't_live.0', part: { type: 'text', text: 'word '.repeat(n + 1) }, model: 'opus', at: at(5000 + n) })
    }
    expect(Object.keys(useUi.getState().views[live!.id]!.messages).length, 'the frames reached the view').toBeGreaterThan(0)
    await act(async () => { await agent.pause() })
    expect(drawn, 'no row drew again').toEqual([])

    // A rename shows at once, in that row only.
    act(() => useUi.getState().renameChat(others[0]!.id, 'Renamed in place'))
    expect(drawn).toEqual(['Renamed in place'])
    expect(host.textContent).toContain('Renamed in place')
  })
})

describe('while the chat list is read', () => {
  test('Recent tasks holds six quiet rows, sized like rows, and no See all; the real rows replace them', async () => {
    const data = agent.read()
    const loading: AgentData = { ...data, chat: { ...data.chat, chats: [] }, resources: { ...data.resources, chat: { status: 'loading' } } }
    const read = vi.spyOn(agent, 'read').mockReturnValue(loading)
    // A chat started in this browser before the reload waits with the rest: no row paints until the list is in.
    act(() => useUi.setState({ started: [{ id: 'chat-new-mine-0123456789ab', title: 'Look, can you check the tools', at: at(5000) }] }))
    await mount()
    expect(host.querySelectorAll('[data-chat-row]')).toHaveLength(0)
    const group = () => host.querySelector('[role="group"][aria-label="Recent tasks"]')
    expect(group(), 'the heading and its group stay').not.toBeNull()
    const rows = host.querySelectorAll('[data-chat-skeleton]')
    expect(rows).toHaveLength(6)
    for (const r of rows) expect(r.className).toContain('h-8')
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Loading tasks')
    expect([...host.querySelectorAll('button')].some(b => b.textContent === 'See all')).toBe(false)

    read.mockRestore()
    act(() => useUi.setState({ phone: false }, false))
    await act(async () => { await agent.pause() })
    expect(host.querySelectorAll('[data-chat-skeleton]')).toHaveLength(0)
    expect(host.querySelectorAll('[data-chat-row]').length).toBeGreaterThan(0)
    expect([...host.querySelectorAll('button')].some(b => b.textContent === 'See all')).toBe(true)
  })
})

describe("while the app doesn't know who is signed in (the shell's frame)", () => {
  test('Recent tasks holds its quiet rows even with the list in, and no chat started in this browser shows', async () => {
    const data = agent.read()
    const frame: AgentData = { ...data, resources: { ...data.resources, chat: { status: 'ready' }, meta: { status: 'loading' } } }
    vi.spyOn(agent, 'read').mockReturnValue(frame)
    act(() => useUi.setState({ started: [{ id: 'chat-new-mine-0123456789ab', title: 'Words another member typed', at: at(5000) }] }))
    await mount()
    expect(host.querySelectorAll('[data-chat-row]')).toHaveLength(0)
    expect(host.querySelectorAll('[data-chat-skeleton]')).toHaveLength(6)
    expect(host.textContent).not.toContain('Words another member typed')
  })
})

describe('page chunks on intent', () => {
  test("a nav item's press or focus loads its page's chunk, and the account row loads Settings'", async () => {
    const loads: string[] = []
    const loader = (page: string) => () => { loads.push(page); return Promise.resolve({}) }
    setPageChunks({ apps: loader('apps'), library: loader('library'), settings: loader('settings') })
    await mount()
    const nav = (name: string) => [...host.querySelectorAll('nav button')].find(b => b.textContent?.endsWith(name)) as HTMLElement
    act(() => { nav('Plugins').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
    act(() => { nav('Library').focus() })
    // Today is in the entry chunk: nothing to load.
    act(() => { nav('Today').focus() })
    act(() => { (host.querySelector('[aria-label$="account and settings"]') as HTMLElement).focus() })
    expect(loads).toEqual(['apps', 'library', 'settings'])
    expect(useUi.getState().page, 'reading ahead opens nothing').not.toBe('apps')
  })
})

describe('the Pinned group while the chat list is read', () => {
  const loading = (): AgentData => {
    const data = agent.read()
    return { ...data, chat: { ...data.chat, chats: [] }, resources: { ...data.resources, chat: { status: 'loading' } } }
  }
  const pinnedRows = () => host.querySelectorAll('[aria-labelledby="side-pinned"] [data-chat-skeleton]').length
  const me = () => agent.read().meta.currentUser.id

  test('it holds one quiet row per pin last read for this member, and nothing for another member or no pins', async () => {
    store.set(PINNED_HINT_KEY, `${me()}|2`)
    const read = vi.spyOn(agent, 'read').mockReturnValue(loading())
    await mount()
    expect(pinnedRows()).toBe(2)
    expect(host.querySelector('#side-pinned')?.className, 'the label is the real one, so the heights match').toBe('mono-label box-border flex h-10.75 flex-none items-end px-2.5 pb-1.5')
    act(() => root!.unmount()); host.remove()

    store.set(PINNED_HINT_KEY, 'someone-else|2')
    await mount()
    expect(host.querySelector('#side-pinned'), "another member's pins reserve nothing").toBeNull()
    act(() => root!.unmount()); host.remove()

    store.delete(PINNED_HINT_KEY)
    await mount()
    expect(host.querySelector('#side-pinned')).toBeNull()
    read.mockRestore()
  })

  test('when the list lands, the real pins take the reserved place and the count is kept for the next load', async () => {
    store.set(PINNED_HINT_KEY, `${me()}|2`)
    const read = vi.spyOn(agent, 'read').mockReturnValue(loading())
    await mount()
    expect(pinnedRows()).toBe(2)
    read.mockRestore()
    await act(async () => { await agent.pause() })
    const pins = host.querySelectorAll('[aria-labelledby="side-pinned"] [data-chat-row]').length
    expect(host.querySelectorAll('[data-chat-skeleton]')).toHaveLength(0)
    expect(Number(store.get(PINNED_HINT_KEY)?.split('|')[1])).toBe(pins)
  })

  test('more pins than the six row widths still hold one row each', async () => {
    store.set(PINNED_HINT_KEY, `${me()}|9`)
    const read = vi.spyOn(agent, 'read').mockReturnValue(loading())
    await mount()
    expect(pinnedRows()).toBe(9)
    read.mockRestore()
  })

  test('a list read that failed keeps the count last read, so the next load still holds the pins', async () => {
    store.set(PINNED_HINT_KEY, `${me()}|2`)
    const data = loading()
    const read = vi.spyOn(agent, 'read').mockReturnValue({ ...data, resources: { ...data.resources, chat: { status: 'error', error: 'offline' } } })
    await mount()
    expect(store.get(PINNED_HINT_KEY)).toBe(`${me()}|2`)
    read.mockRestore()
  })
})
