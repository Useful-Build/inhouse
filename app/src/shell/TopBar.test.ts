// @vitest-environment jsdom
// The top bar's title for an open chat, over the app's real store and the demo's real agent. Ways it could break, written
// first:
//  - a chat opened by its link before the chat list names it (a reload) shows an empty title, then the title pops in;
//  - a chat started in this browser shows the words it was made with (its first message) on a reload, until the list
//    brings the server's title;
//  - a chat whose list, or whose own read, failed (deleted, not found) keeps a loading bar for good;
//  - a listed chat, or a new one, shows the bar instead of its title.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AgentData, ResourceStatus } from '../agent/types'
import type { ChatEntry, UiState } from '../state/store'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})

const { agent, demo } = await import('../agent')
const { useUi } = await import('../state/store')
const { LOGIN_BY_US } = await import('../../shared/support-contact')
const { nowOf } = await import('../state/display')
const { Banner, TopBar } = await import('./TopBar')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); document.body.innerHTML = ''; vi.restoreAllMocks() })
beforeEach(() => { store.clear(); demo!.reset() })

/** The bar on chat `id`, with the chat list as `chats` (its status) and `listed` (whether it names the chat), and `started` the chats started in this browser. */
async function barOn(id: string, chats: ResourceStatus['status'], listed: boolean, started: ChatEntry[] = [], meta: ResourceStatus['status'] = 'ready', history: UiState['history'] = {}) {
  const data = agent.read()
  const seen: AgentData = { ...data, chat: { ...data.chat, chats: listed ? data.chat.chats : [] }, resources: { ...data.resources, chat: { status: chats }, meta: { status: meta } } }
  vi.spyOn(agent, 'read').mockReturnValue(seen)
  act(() => useUi.setState({ page: 'chats', chatList: false, fresh: false, chatId: id, phone: false, started, history }))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(TopBar))))
  return host.querySelector<HTMLElement>('[data-topbar-title]')!
}

test('a chat the list has not named yet shows the quiet title bar, never an empty title', async () => {
  const id = agent.read().chat.chats[0]!.id
  for (const status of ['loading', 'ready'] as const) {
    const title = await barOn(id, status, false)
    expect(title.hasAttribute('data-naming'), status).toBe(true)
    act(() => root?.unmount()); host.remove(); vi.restoreAllMocks()
  }
})

test('a list that failed to read keeps no bar going; a listed chat shows its title', async () => {
  const chat = agent.read().chat.chats[0]!
  const failed = await barOn(chat.id, 'error', false)
  expect(failed.hasAttribute('data-naming')).toBe(false)
  act(() => root?.unmount()); host.remove(); vi.restoreAllMocks()
  const listed = await barOn(chat.id, 'ready', true)
  expect(listed.hasAttribute('data-naming')).toBe(false)
  expect(listed.textContent).toBe(chat.title)
})

test("a chat started in this browser shows the bar, never its first message, until the list brings the server's title", async () => {
  const first = 'Look, can you check the tools that are connected and tell me which ones are failing'
  const mine: ChatEntry = { id: 'chat-new-mine-0123456789ab', title: first, at: { iso: new Date(5000).toISOString(), ms: 5000 } }
  const title = await barOn(mine.id, 'loading', false, [mine])
  expect(title.hasAttribute('data-naming')).toBe(true)
  expect(title.textContent).not.toContain('Look, can you')
})

test("while the app doesn't know who is signed in (the shell's frame), no chat's title or menu shows, even with the list in", async () => {
  const chat = agent.read().chat.chats[0]!
  const mine: ChatEntry = { id: 'chat-new-mine-0123456789ab', title: 'Words another member typed', at: { iso: new Date(5000).toISOString(), ms: 5000 } }
  for (const [id, started] of [[chat.id, []], [mine.id, [mine]]] as const) {
    const title = await barOn(id, 'ready', true, [...started], 'loading')
    expect(title.hasAttribute('data-naming'), id).toBe(true)
    expect(host.textContent, id).not.toContain(chat.title)
    expect(host.textContent, id).not.toContain(mine.title)
    expect(host.querySelector('[aria-haspopup="menu"]'), id).toBeNull()
    act(() => root?.unmount()); host.remove(); vi.restoreAllMocks()
  }
})

test("a chat the list doesn't name whose own read failed (deleted, not found) keeps no bar going", async () => {
  const id = agent.read().chat.chats[0]!.id
  const title = await barOn(id, 'ready', false, [], 'ready', { [id]: { messages: [], files: [], next: null, state: 'error' } })
  expect(title.hasAttribute('data-naming')).toBe(false)
  expect(title.className).not.toContain('animate-pulse')
})

/** The banner over a Shopify login that failed, where the app can or can't start that login (`signsIn`). */
async function bannerOnLostShopify(signsIn: boolean, ms = 5000) {
  const data = agent.read()
  const since = { iso: new Date(ms).toISOString(), ms }
  const tools = { ...data.tools, connected: ['shopify'], connection: { ...data.tools.connection, shopify: { status: 'disconnected' as const, since } } }
  vi.spyOn(agent, 'read').mockReturnValue({ ...data, tools })
  vi.spyOn(agent, 'signsInBuiltIns').mockReturnValue(signsIn)
  act(() => useUi.setState({ page: 'app', appKey: 'shopify', phone: false }))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(Banner)))
  return host.querySelector<HTMLElement>('[role="alert"]')!
}

test('a lost built-in login the app cannot start says who fixes it and offers no Reconnect', async () => {
  const banner = await bannerOnLostShopify(false)
  expect(banner.textContent).toContain('Shopify is disconnected.')
  expect(banner.textContent).toContain(LOGIN_BY_US)
  expect(banner.textContent).not.toContain('reconnected')
  expect(banner.querySelector('button')).toBeNull()
})

test('a login that expired on an earlier day names the day, one from today its time', async () => {
  const now = nowOf()
  expect((await bannerOnLostShopify(true, now - 2 * 86_400_000)).textContent).toMatch(/The login expired on \w{3} \d{1,2}\./)
  act(() => root?.unmount()); host.remove(); vi.restoreAllMocks()
  expect((await bannerOnLostShopify(true, now)).textContent).toMatch(/The login expired at \d{1,2}:\d{2}\s[AP]M\./)
})

test('where the app can start the login, the banner keeps its Reconnect', async () => {
  const banner = await bannerOnLostShopify(true)
  expect(banner.textContent).toContain("until it's reconnected.")
  expect(banner.querySelector('button')!.textContent).toBe('Reconnect')
})

test('with no limit set the banner says so and offers an Admin to set one', async () => {
  const data = agent.read()
  const none = { ...data.usage.cap, minor: 0 }
  vi.spyOn(agent, 'read').mockReturnValue({ ...data, usage: { ...data.usage, total: none, cap: none, capReached: true } })
  act(() => useUi.setState({ page: 'today', phone: false }))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(Banner)))
  const banner = host.querySelector<HTMLElement>('[role="alert"]')!
  expect(banner.textContent).toContain('No spending limit is set. Tasks, routines and jobs are paused until an admin sets a monthly limit.')
  expect(banner.querySelector('button')!.textContent).toBe('Set spending limit')
})

test("the spending limit's banner offers to raise it to an Admin only: a Member has no such page", async () => {
  const data = agent.read()
  const me = agent.me()!
  for (const admin of [true, false]) {
    vi.spyOn(agent, 'read').mockReturnValue({ ...data, usage: { ...data.usage, total: { ...data.usage.cap, minor: data.usage.cap.minor * 100 }, capReached: true } })
    vi.spyOn(agent, 'me').mockReturnValue({ ...me, can: { ...me.can, editBrandSettings: admin } })
    act(() => useUi.setState({ page: 'today', phone: false }))
    host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    await act(async () => root!.render(createElement(Banner)))
    const banner = host.querySelector<HTMLElement>('[role="alert"]')!
    expect(banner.textContent).toContain('Spending limit reached.')
    expect([...banner.querySelectorAll('button')].map(b => b.textContent)).toEqual(admin ? ['Raise spending limit'] : [])
    act(() => root?.unmount()); host.remove(); vi.restoreAllMocks()
  }
})
