// @vitest-environment jsdom
// All tasks and the command palette over the product's client, for a person with more tasks than one page holds. Written first:
//  - a search for an older task says "No tasks match", because only the first page was ever read;
//  - a page that fails, or the list's own read, reads as "No tasks match" too, or can't be tried again;
//  - the palette and All tasks reading at once ask for a page twice, or never stop asking;
//  - Select all, now that every task is listed, asks to delete more at once than the server takes.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { HttpAgent } from '../../agent/http/client'
import type { Answer, Req } from '../../agent/http/testing/fake-server'

vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => undefined
  window.matchMedia = (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
})

const { chatRow, iso, reads, refusal, server } = await import('../../agent/http/testing/fake-server')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const OLDER = 'GET /api/chats?cursor=older&limit=100'
const row = (n: number, title = `Task ${n}`) => chatRow(`c${n}`, { title, at: iso(900_000 - n * 1000) })
const firstPage = { items: Array.from({ length: 50 }, (_, i) => row(i)), nextCursor: 'older' }
const olderPage: Answer = { body: { items: [row(50, 'Spring supplier shortlist')], nextCursor: null } }

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
/** A fresh app over `routes`, with the first reads in. */
async function app(routes: Record<string, Answer | ((r: Req) => Answer)>, now = 1_000_000) {
  const s = server({ ...reads(), 'GET /api/chats?limit=50': { body: firstPage }, ...routes })
  vi.resetModules()
  // A client of its own per test: the pages one test read must not be there for the next.
  vi.doMock('@client', async () => {
    const { HttpAgent: Client } = await import('../../agent/http/client')
    return { default: { agent: new Client({ fetch: s.fetch }), demo: null, now: () => now } }
  })
  const { agent } = await import('../../agent')
  const { useUi } = await import('../../state/store')
  await act(async () => { await (agent as HttpAgent).whenLoaded() })
  const show = async (which: 'list' | 'palette') => {
    const what = which === 'list' ? (await import('./ChatList')).ChatList : (await import('../../overlays/CommandPalette')).CommandPalette
    if (which === 'palette') useUi.setState({ palette: true })
    const { TooltipProvider } = await import('@/components/ui/tooltip')
    host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    await act(async () => root!.render(createElement(TooltipProvider, null, createElement(what))))
  }
  return { ...s, agent, useUi, show, asked: () => s.calls.filter(c => c.path.includes('cursor=older')).length }
}
const type = async (selector: string, text: string) => {
  const box = document.querySelector<HTMLInputElement>(selector)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, text)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = async (name: string) => {
  const button = [...document.querySelectorAll('button')].find(b => b.textContent!.trim().endsWith(name))
  if (!button) throw new Error(`no button "${name}" in: ${document.body.textContent}`)
  await act(async () => { button.click() })
}
const says = (text: string) => vi.waitFor(async () => { await act(async () => undefined); expect(document.body.textContent).toContain(text) })

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined) })
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); document.body.innerHTML = ''; vi.restoreAllMocks() })

test('All tasks reads the pages past the first, so a search finds an older task', async () => {
  const a = await app({ [OLDER]: olderPage })
  await a.show('list')
  await type('input[type="search"]', 'supplier shortlist')
  await says('Spring supplier shortlist')
  expect(document.body.textContent).not.toContain('No tasks match')
  expect(a.asked()).toBe(1)
  await type('input[type="search"]', 'nothing like this')
  await says('No tasks match "nothing like this".')
})

test('a page that fails says so, never "No tasks match", and Retry reads it', async () => {
  let down = true
  const a = await app({ [OLDER]: () => (down ? refusal(503, 'unavailable') : olderPage) })
  await a.show('list')
  await type('input[type="search"]', 'supplier shortlist')
  await says("Couldn't load your older tasks.")
  expect(document.body.textContent).not.toContain('No tasks match')
  down = false
  await press('Retry')
  await says('Spring supplier shortlist')
  expect(document.body.textContent).not.toContain("Couldn't load")
})

test('a search while the list itself could not be read shows that, not "No tasks match"', async () => {
  const a = await app({ 'GET /api/chats?limit=50': refusal(503, 'unavailable') })
  await a.show('list')
  await type('input[type="search"]', 'supplier')
  await says("Couldn't load your tasks.")
  expect(document.body.textContent).not.toContain('No tasks match')
})

test('the palette reads the older tasks once the person types, not before, and finds one', async () => {
  const a = await app({ [OLDER]: olderPage })
  await a.show('palette')
  expect(a.asked()).toBe(0)
  await type('[cmdk-input]', 'supplier shortlist')
  await says('Spring supplier shortlist')
  expect(a.asked()).toBe(1)
})

test('the palette says when the older tasks could not be read, and reads them again from there', async () => {
  let down = true
  const a = await app({ [OLDER]: () => (down ? refusal(503, 'unavailable') : olderPage) })
  await a.show('palette')
  await type('[cmdk-input]', 'supplier shortlist')
  await says("Couldn't load your older tasks. Try again")
  expect(document.body.textContent).not.toContain('match.')
  down = false
  await act(async () => { document.querySelector<HTMLElement>('[cmdk-item][data-value="tasks:retry"]')!.click() })
  await says('Spring supplier shortlist')
})

test('Select all over more tasks than one delete takes deletes every one, and Undo restores every one', async () => {
  const sent: Record<string, string[][]> = { delete: [], restore: [] }
  const answer = (what: 'delete' | 'restore') => (r: Req): Answer => {
    const { ids } = JSON.parse(r.body!) as { ids: string[] }
    sent[what]!.push(ids)
    return { body: { items: ids.map(id => chatRow(id, { deleted: what === 'delete', rev: what === 'delete' ? 2 : 3 })) } }
  }
  const a = await app({ [OLDER]: olderPage, 'POST /api/chats/delete': answer('delete'), 'POST /api/chats/restore': answer('restore') })
  await a.show('list')
  // The 51st waits behind Show more; every one is still read, and Select all takes it.
  await vi.waitFor(async () => { await act(async () => undefined); expect(a.agent.read().chat.chats).toHaveLength(51) })
  await press('Select')
  // Fifteen rows show, so the button says how many it really picks.
  await press('Select all 51')
  await press('Delete')
  await vi.waitFor(() => expect(sent.delete!.flat()).toHaveLength(51))
  expect(Math.max(...sent.delete!.map(ids => ids.length))).toBe(50)
  await vi.waitFor(() => expect(a.useUi.getState().toasts.at(-1)?.text).toBe('Deleted 51 tasks'))
  const toast = a.useUi.getState().toasts.at(-1)!
  await act(async () => { toast.undo!() })
  await vi.waitFor(() => expect(new Set(sent.restore!.flat()).size).toBe(51))
  expect(Object.keys(a.agent.getSnapshot().chatDeleted)).toEqual([])
})

test('a task from yesterday sits under "Yesterday" with its own date on the row', async () => {
  // Local times, so the calendar days are the same in whatever zone the test runs.
  const yesterday = new Date(2026, 11, 28, 18, 1).getTime()
  const a = await app({ 'GET /api/chats?limit=50': { body: { items: [chatRow('c1', { at: iso(yesterday) })], nextCursor: null } } }, new Date(2026, 11, 29, 6, 45).getTime())
  await a.show('list')
  const group = document.querySelector('section[aria-label="Yesterday"]')
  expect(group?.textContent).toContain('Mon, Dec 28')
})
