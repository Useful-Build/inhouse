// @vitest-environment jsdom
// The top bar's title for an open chat, over the app's real store and the demo's real agent. Ways it could break, written
// first:
//  - a chat opened by its link before the chat list names it (a reload) shows an empty title, then the title pops in;
//  - a chat started in this browser shows the words it was made with (its first message) on a reload, until the list
//    brings the server's title;
//  - a chat whose list failed to read keeps a loading bar for good;
//  - a listed chat, or a new one, shows the bar instead of its title.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AgentData, ResourceStatus } from '../agent/types'
import type { ChatEntry } from '../state/store'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { agent, demo } = await import('../agent')
const { useUi } = await import('../state/store')
const { TopBar } = await import('./TopBar')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLElement
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); document.body.innerHTML = ''; vi.restoreAllMocks() })
beforeEach(() => { store.clear(); demo!.reset() })

/** The bar on chat `id`, with the chat list as `chats` (its status) and `listed` (whether it names the chat), and `started` the chats started in this browser. */
async function barOn(id: string, chats: ResourceStatus['status'], listed: boolean, started: ChatEntry[] = []) {
  const data = agent.read()
  const seen: AgentData = { ...data, chat: { ...data.chat, chats: listed ? data.chat.chats : [] }, resources: { ...data.resources, chat: { status: chats } } }
  vi.spyOn(agent, 'read').mockReturnValue(seen)
  // The page's main region, as the shell has it: opening a chat starts the chat-open speed mark's watcher (settle-watch.ts) on it.
  host = document.createElement('main'); host.id = 'main'; document.body.append(host)
  act(() => useUi.setState({ page: 'chats', chatList: false, fresh: false, chatId: id, phone: false, started }))
  root = createRoot(host)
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
