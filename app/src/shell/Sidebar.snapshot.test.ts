// @vitest-environment jsdom
// The sidebar's Recent tasks painted from the saved chat list (state/chat-snapshot.ts), over the app's real store and the
// demo's agent standing in as the product's (`demo` is null here, the one switch the snapshot waits on). Written first:
//  - a saved row shows before the app knows who is signed in, or to another member, or a started chat of the saved session shows among them;
//  - the quiet skeleton rows show under saved rows, or in their place when nothing is saved;
//  - the live list lands and a saved row that isn't in it stays, or the rows that are in both are drawn again;
//  - the list the app read isn't saved for the next load, or is saved for the wrong member.
import { act, createElement, Fragment } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { AgentData } from '../agent/types'

vi.mock('../agent', async importOriginal => ({ ...(await importOriginal<typeof import('../agent')>()), demo: null }))
vi.mock('@/components/ui/tooltip', async () => {
  const { createElement: h, Fragment: F } = await import('react')
  const pass = ({ children }: { children?: ReactNode }) => h(F, null, children)
  return { TooltipProvider: pass, Tooltip: pass, TooltipTrigger: pass, TooltipContent: () => null }
})

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { agent } = await import('../agent')
const { useUi } = await import('../state/store')
const { Sidebar } = await import('./Sidebar')
const { CHAT_SNAPSHOT_KEY } = await import('../state/chat-snapshot')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
const mount = async () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(Fragment, null, createElement(Sidebar))))
}
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); document.body.innerHTML = ''; vi.restoreAllMocks() })
beforeEach(() => { store.clear() })

const me = () => agent.read().meta.currentUser.id
const saved = (member: string, titles: string[]) => store.set(CHAT_SNAPSHOT_KEY, JSON.stringify({
  v: 1, member, chats: titles.map((title, i) => ({ id: `chat-saved-${i}-0123456789ab`, title, at: 1_800_000_000_000 - i, pinned: false })),
}))
const rows = () => [...host.querySelectorAll('#sidebar [data-chat-row]')].map(r => (r.textContent ?? '').replace('more_horiz', ''))
const skeletons = () => host.querySelectorAll('[data-chat-skeleton]').length
/** The agent's data as it is while the app reads: the member known or not, the chat list not in. */
const loading = (who: 'unknown' | 'known'): AgentData => {
  const d = agent.read()
  return { ...d, chat: { ...d.chat, chats: [] }, resources: { ...d.resources, chat: { status: 'loading' }, meta: who === 'known' ? d.resources.meta : { status: 'loading' } } }
}

describe('while the list is read', () => {
  test("the frame (member unknown) paints no saved row, whoever's it was: the quiet rows hold the place, and no started chat shows", async () => {
    saved(me(), ['Saved task'])
    vi.spyOn(agent, 'read').mockReturnValue(loading('unknown'))
    act(() => useUi.setState({ started: [{ id: 'chat-new-mine-0123456789ab', title: 'Words another member typed', at: { iso: new Date(5000).toISOString(), ms: 5000 } }] }))
    await mount()
    expect(rows()).toEqual([])
    expect(skeletons()).toBe(6)
    expect(host.textContent).not.toContain('Saved task')
    expect(host.textContent).not.toContain('Words another member typed')
    expect(store.has(CHAT_SNAPSHOT_KEY), 'nothing is removed or judged before the member is known').toBe(true)
  })

  test('once the member is known only their own saved list shows; with another\'s, the quiet rows hold the place', async () => {
    saved('m_someone_else', ['Not yours'])
    vi.spyOn(agent, 'read').mockReturnValue(loading('known'))
    await mount()
    expect(rows()).toEqual([])
    expect(skeletons()).toBe(6)
    expect(host.textContent).not.toContain('Not yours')
    expect(store.has(CHAT_SNAPSHOT_KEY), "another member's list is removed once the member is known").toBe(false)
  })

  test('the member\'s own saved list shows', async () => {
    saved(me(), ['Mine one'])
    vi.spyOn(agent, 'read').mockReturnValue(loading('known'))
    await mount()
    expect(rows()).toEqual(['Mine one'])
    expect(store.has(CHAT_SNAPSHOT_KEY)).toBe(true)
  })

  test('a saved list that is unreadable, or of another version, shows the quiet rows', async () => {
    store.set(CHAT_SNAPSHOT_KEY, JSON.stringify({ v: 2, member: me(), chats: [{ id: 'a', title: 'Later build', at: 1, pinned: false }] }))
    vi.spyOn(agent, 'read').mockReturnValue(loading('known'))
    await mount()
    expect(rows()).toEqual([])
    expect(skeletons()).toBe(6)
  })
})

describe('when the live list lands', () => {
  test('it replaces the saved rows, keeps the next load\'s list for this member, and never saves a started chat', async () => {
    saved(me(), ['Gone elsewhere'])
    const read = vi.spyOn(agent, 'read').mockReturnValue(loading('known'))
    await mount()
    expect(rows()).toEqual(['Gone elsewhere'])
    read.mockRestore()
    act(() => useUi.setState({ started: [{ id: 'chat-new-mine-0123456789ab', title: 'Not created yet', at: { iso: new Date(5000).toISOString(), ms: 5000 } }] }))
    await act(async () => { await agent.pause() })
    const shown = rows()
    expect(shown.length, 'the live list shows').toBeGreaterThan(0)
    expect(shown).not.toContain('Gone elsewhere')
    expect(skeletons()).toBe(0)
    const kept = JSON.parse(store.get(CHAT_SNAPSHOT_KEY)!) as { v: number; member: string; chats: Array<{ title: string }> }
    expect(kept.member).toBe(me())
    expect(kept.chats.map(c => c.title)).not.toContain('Not created yet')
    expect(kept.chats.length).toBeGreaterThan(0)
  })
})
