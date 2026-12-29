// @vitest-environment jsdom
// A long list's first page. Ways it can fail, written first: the button words lie about what a press does; focus stays on a
// button that has gone instead of the first new item; a new search keeps the longer length; a server page is read while
// held items are still hidden, or its new items never get the focus.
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
const press = () => act(async () => button()!.click())
const focused = () => (document.activeElement as HTMLElement).dataset.item

test('the words say what a press does', () => {
  expect(nextReveal(10, 10)).toBeNull()
  expect(nextReveal(10, 34)).toEqual({ to: 20, label: 'Show 10 more' })
  expect(nextReveal(10, 30)).toEqual({ to: 20, label: 'Show 10 more' })
  expect(nextReveal(20, 34)).toEqual({ to: 34, label: 'Show all 34' })
})

test('ten at first, ten more on a press, then all, focus on the first new one each time', async () => {
  await draw(34)
  expect(items()).toBe(10)
  await press()
  expect([items(), focused()]).toEqual([20, '10'])
  expect(button()!.textContent).toBe('Show all 34')
  await press()
  expect([items(), focused()]).toEqual([34, '20'])
  expect(button()).toBeNull()
})

test('after Show all, a row that comes back shows too', async () => {
  await draw(19)
  await press()
  await act(async () => grow(20))
  expect([items(), button()]).toEqual([20, null])
})

test('a new search starts from the first page', async () => {
  await draw(34)
  await press()
  await act(async () => filter('x'))
  expect(items()).toBe(10)
})

test('the server is read only once everything held shows, and its new items take the focus', async () => {
  load.mockImplementation(async () => { grow(25) })
  await draw(15, true)
  expect(button()!.textContent).toBe('Show all 15')
  await press()
  expect(load).not.toHaveBeenCalled()
  expect(button()!.textContent).toBe('Load more')
  await press()
  expect(load).toHaveBeenCalledTimes(1)
  expect([items(), focused()]).toEqual([25, '15'])
})
