// @vitest-environment jsdom
// Folding the sidebar's Pinned and Recent Tasks, over the app's real store and the demo's agent. Ways it could break:
//  - one heading folds both groups, or a group starts folded;
//  - a folded Recent Tasks hides a new answer or a waiting task with nothing in their place, or See all stays behind;
//  - the choice is gone once the sidebar is built again (a reload).
import { act, createElement, Fragment } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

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

const { agent, demo } = await import('../agent')
const { chatEntries, useUi } = await import('../state/store')
const { Sidebar } = await import('./Sidebar')
const { readAsks } = await import('./asks-count')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
const mount = async () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(Fragment, null, createElement(Sidebar))))
  await act(() => readAsks())
}
const unmount = () => { act(() => root?.unmount()); root = null; host?.remove() }
afterEach(() => { unmount(); document.body.innerHTML = ''; vi.restoreAllMocks() })

const chats = () => chatEntries(agent.read(), useUi.getState().started, agent.getSnapshot())
let pinnedId: string
beforeEach(() => {
  store.clear(); demo!.reset()
  pinnedId = chats()[0]!.id
  const st = agent.getSnapshot()
  vi.spyOn(agent, 'getSnapshot').mockReturnValue({ ...st, chatPinned: { [pinnedId]: true } })
})

const heading = (label: string) => [...host.querySelectorAll('button[aria-expanded]')].find(b => b.textContent!.startsWith(label)) as HTMLButtonElement
const press = (label: string) => act(() => { heading(label).click() })
const pinnedRows = () => host.querySelectorAll('#side-pinned-rows [data-chat-row]').length
const recentRows = () => host.querySelectorAll('#side-recent-rows [data-chat-row]').length
const seeAll = () => [...host.querySelectorAll('button')].some(b => b.textContent === 'See all')

describe('folding', () => {
  test('both groups start open, and each heading folds and unfolds its own group', async () => {
    await mount()
    for (const label of ['Pinned', 'Recent Tasks']) {
      expect(heading(label).type).toBe('button')
      expect(heading(label).getAttribute('aria-expanded')).toBe('true')
    }
    const recent = recentRows()
    expect(pinnedRows()).toBe(1)
    expect(recent).toBeGreaterThan(0)

    await press('Pinned')
    expect(heading('Pinned').getAttribute('aria-expanded')).toBe('false')
    expect([pinnedRows(), recentRows(), seeAll()]).toEqual([0, recent, true])

    await press('Pinned')
    await press('Recent Tasks')
    expect(heading('Recent Tasks').getAttribute('aria-expanded')).toBe('false')
    expect([pinnedRows(), recentRows(), seeAll()]).toEqual([1, 0, false])

    await press('Recent Tasks')
    expect([pinnedRows(), recentRows(), seeAll()]).toEqual([1, recent, true])
  })

  test('a folded Recent Tasks shows a dot for a hidden new answer and how many need you; open, it shows neither', async () => {
    await mount()
    const needs = host.querySelectorAll('#side-recent-rows [data-needs-you]').length
    expect(needs, 'the sample data has waiting tasks').toBeGreaterThan(1)
    expect(host.querySelectorAll('#side-recent-rows [data-unread]').length, 'and unread ones').toBeGreaterThan(0)
    expect(heading('Recent Tasks').textContent).not.toContain('need you')

    await press('Recent Tasks')
    expect(heading('Recent Tasks').textContent).toContain(`${needs} need you`)
    expect(heading('Recent Tasks').querySelector('[data-hidden-unread]')).not.toBeNull()
    await press('Pinned')
    expect(heading('Pinned').textContent).not.toContain('need')
  })

  /** Opens a row's menu from the keyboard, picks `item`, and waits for focus to move (a frame after the rows redraw). */
  const choose = async (row: Element, item: string) => {
    const trigger = row.querySelector<HTMLElement>('[aria-haspopup="menu"]')!
    await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    const picked = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(m => m.textContent!.endsWith(item))!
    await act(async () => { picked.click(); await new Promise(done => requestAnimationFrame(done)) })
  }
  const rowOf = (el: Element | null) => el?.closest('[data-chat-row]')?.getAttribute('data-chat-row')
  const ids = (group: string) => [...host.querySelectorAll(`#side-${group}-rows [data-chat-row]`)].map(r => r.getAttribute('data-chat-row'))

  test('pinning into a folded Pinned moves focus to the next task, not to See all', async () => {
    vi.restoreAllMocks()
    await mount()
    const [first] = ids('recent')
    await choose(host.querySelector(`[data-chat-row="${first}"]`)!, 'Pin')
    await press('Pinned')
    const [top, next] = ids('recent')
    await choose(host.querySelector(`[data-chat-row="${top}"]`)!, 'Pin')
    expect(rowOf(document.activeElement)).toBe(next)
  })

  test('unpinning the only pin into a folded Recent Tasks moves focus to its heading', async () => {
    vi.restoreAllMocks()
    await mount()
    const [first] = ids('recent')
    await choose(host.querySelector(`[data-chat-row="${first}"]`)!, 'Pin')
    await press('Recent Tasks')
    await choose(host.querySelector('#side-pinned-rows [data-chat-row]')!, 'Unpin')
    expect(document.activeElement).toBe(heading('Recent Tasks'))
  })

  test("with the list unread and no tasks, the Recent Tasks heading can't be folded, so a retry shows the tasks", async () => {
    const data = agent.read()
    const read = vi.spyOn(agent, 'read').mockReturnValue({ ...data, chat: { ...data.chat, chats: [] }, resources: { ...data.resources, chat: { status: 'error', error: 'offline' } } })
    await mount()
    await press('Recent Tasks')
    expect(store.has('inhouse.ui.sideFold.recent.v1')).toBe(false)
    read.mockRestore()
    unmount()
    await mount()
    expect(recentRows()).toBeGreaterThan(0)
  })

  test('deleting the only task over an unread list moves focus past the disabled heading to New Task', async () => {
    const data = agent.read()
    vi.spyOn(agent, 'read').mockReturnValue({ ...data, chat: { ...data.chat, chats: [] }, resources: { ...data.resources, chat: { status: 'error', error: 'offline' } } })
    // The demo never made this task, so its own delete would refuse it: the row goes as a taken delete would take it.
    vi.spyOn(agent, 'deleteChats').mockImplementation(async () => { useUi.setState({ started: [] }) })
    const iso = new Date(5000).toISOString()
    act(() => useUi.setState({ started: [{ id: 'chat-new-mine-0123456789ab', title: 'Started here', at: { iso, ms: 5000 } }] }))
    await mount()
    expect(ids('recent')).toEqual(['chat-new-mine-0123456789ab'])
    await choose(host.querySelector('[data-chat-row]')!, 'Delete')
    expect(ids('recent')).toEqual([])
    expect(document.activeElement).toBe(host.querySelector('[data-new-chat]'))
  })

  test('a folded group is still folded when the sidebar is built again', async () => {
    await mount()
    await press('Recent Tasks')
    unmount()
    await mount()
    expect(heading('Recent Tasks').getAttribute('aria-expanded')).toBe('false')
    expect(recentRows()).toBe(0)
    expect(heading('Pinned').getAttribute('aria-expanded')).toBe('true')
    expect(pinnedRows()).toBe(1)
  })
})
