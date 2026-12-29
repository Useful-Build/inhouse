// @vitest-environment jsdom
// A long list's first page. Ways it can fail, written first: the button words lie about what a press does; focus stays on a
// button that has gone instead of the first new item; a new search keeps the longer length; a server page is read while
// held items are still hidden, or its new items never get the focus; a read that brought nothing, or a search changed while
// one was out, leaves a focus target that later pulls focus out of the search box.
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { nextReveal, ShowMore, useReveal } from './show-more'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement | null = null
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove() })

const load = vi.fn<() => Promise<void>>()
let grow: (n: number) => void
let filter: (q: string) => void
function List({ total, server }: { total: number; server?: boolean }) {
  const [n, setN] = useState(total)
  const [q, setQ] = useState('')
  grow = setN
  filter = setQ
  const list = useReveal(Array.from({ length: n }, (_, i) => i), { resetKey: q, load: server ? load : undefined })
  return createElement('div', null,
    createElement('div', { ref: list.box }, list.shown.map(i => createElement('button', { key: i, 'data-reveal': true, 'data-item': i }, String(i)))),
    createElement(ShowMore, { of: list }))
}
const draw = async (total: number, server?: boolean) => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(List, { total, server })))
}
const items = () => host!.querySelectorAll('[data-item]').length
const button = () => host!.querySelector<HTMLButtonElement>('[data-show-more]')
// As in a browser: the press leaves focus on the button.
const press = () => act(async () => { button()!.click() })
const focused = () => (document.activeElement as HTMLElement).dataset.item

test('the words say what a press does', () => {
  expect(nextReveal(15, 15)).toBeNull()
  expect(nextReveal(15, 49)).toEqual({ to: 30, label: 'Show 15 more' })
  expect(nextReveal(15, 45)).toEqual({ to: 30, label: 'Show 15 more' })
  expect(nextReveal(15, 44)).toEqual({ to: 44, label: 'Show all 44' })
  expect(nextReveal(30, 49)).toEqual({ to: 49, label: 'Show all 49' })
  // With more on the server, what's held isn't all there is.
  expect(nextReveal(30, 49, true)).toEqual({ to: 49, label: 'Show 19 more' })
})

test('fifteen at first, fifteen more on a press, then all, focus on the first new one each time', async () => {
  await draw(49)
  expect(items()).toBe(15)
  await press()
  expect([items(), focused()]).toEqual([30, '15'])
  expect(button()!.textContent).toBe('Show all 49')
  await press()
  expect([items(), focused()]).toEqual([49, '30'])
  expect(button()).toBeNull()
})

test('after Show all, a row that comes back shows too', async () => {
  await draw(19)
  await press()
  await act(async () => grow(20))
  expect([items(), button()]).toEqual([20, null])
})

test('a new search starts from the first page', async () => {
  await draw(49)
  await press()
  await act(async () => filter('x'))
  expect(items()).toBe(15)
})

test('the server is read only once everything held shows, and its new items take the focus', async () => {
  load.mockClear()
  load.mockImplementation(async () => { grow(30) })
  await draw(20, true)
  expect(button()!.textContent).toBe('Show 5 more')
  await press()
  expect(load).not.toHaveBeenCalled()
  expect(button()!.textContent).toBe('Load more')
  await press()
  expect(load).toHaveBeenCalledTimes(1)
  expect([items(), focused()]).toEqual([30, '20'])
})

const note = () => host!.querySelector('[role=status]')?.textContent || undefined

test('a read that adds nothing says so, and rows that arrive later leave focus where it is', async () => {
  load.mockImplementation(async () => {})
  await draw(5, true)
  await press()
  expect(note()).toBe('No more matches in these lines')
  const box = document.body.appendChild(document.createElement('input'))
  box.focus()
  await act(async () => grow(9))
  expect(document.activeElement).toBe(box)
  expect(note()).toBeUndefined()
  box.remove()
})

test('a search changed while a read is out drops its focus target', async () => {
  let done!: () => void
  load.mockImplementation(() => new Promise<void>(r => { done = r }))
  await draw(5, true)
  await press()
  const box = document.body.appendChild(document.createElement('input'))
  box.focus()
  await act(async () => filter('x'))
  await act(async () => { grow(9); done() })
  expect(document.activeElement).toBe(box)
  expect(note()).toBeUndefined()
  box.remove()
})

test('someone who moved to another box while a read was out keeps their place', async () => {
  let done!: () => void
  load.mockImplementation(() => new Promise<void>(r => { done = r }))
  await draw(5, true)
  await press()
  const box = document.body.appendChild(document.createElement('input'))
  box.focus()
  await act(async () => { grow(9); done() })
  expect(items()).toBe(9)
  expect(document.activeElement).toBe(box)
  box.remove()
})

test('the button stays focusable while it reads, and the note has its status element from the start', async () => {
  load.mockClear()
  let done!: () => void
  load.mockImplementation(() => new Promise<void>(r => { done = r }))
  await draw(5, true)
  const status = host!.querySelector('[role=status]')
  expect(status?.textContent).toBe('')
  await press()
  expect([button()!.disabled, button()!.getAttribute('aria-disabled')]).toEqual([false, 'true'])
  await press()
  expect(load).toHaveBeenCalledTimes(1)
  await act(async () => done())
  expect(document.activeElement).toBe(button())
  expect(host!.querySelector('[role=status]')).toBe(status)
  expect(status!.textContent).toBe('No more matches in these lines')
})
