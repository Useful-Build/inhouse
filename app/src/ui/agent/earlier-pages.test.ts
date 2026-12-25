// @vitest-environment jsdom
// The earlier pages of a long thread load by themselves as the reader nears the top (`EarlierPages`, thread.tsx), with a
// "Show earlier messages" button for the keyboard, drawn only with the focus, and a retry after a failed read. The
// browser's IntersectionObserver is a stand-in the test tells where the mark is.
// Ways it could break, written first:
//  - the next page is asked for while the chat is still being placed at its end (`data-pending-scroll`), so every chat
//    reads a second page the moment it opens;
//  - a thread that doesn't fill the view never asks once it is placed: the mark was already in range, so the observer
//    never tells of a change, and with no button the earlier messages can't be reached;
//  - a read that is out, or one that failed, asks again by itself (a loop of failing reads);
//  - a failed read offers no way to try again, or isn't said out loud (it may have started with no press, as the reader
//    scrolled);
//  - a retry pressed from the keyboard drops the focus to the page as its button goes, or leaves it there when the read
//    fails again;
//  - a retry that fails again takes the focus from where the reader has moved it since, so their next Space or Enter
//    presses the button by accident;
//  - a reader who doesn't scroll (the keyboard, a screen reader) has no control for the next page while reads work, or
//    loses the focus when that control's read starts;
//  - the row changes height between waiting, reading and failing, which moves the thread under the reader.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'

const { EarlierPages } = await import('./thread')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** Whether the mark is within a view of the top, as the stand-in observer reports it on `observe` and on `move`. */
let inRange = false
const observers = new Set<{ cb: IntersectionObserverCallback; targets: Set<Element>; init: IntersectionObserverInit | undefined }>()
class StandInObserver {
  private o: { cb: IntersectionObserverCallback; targets: Set<Element>; init: IntersectionObserverInit | undefined }
  constructor(cb: IntersectionObserverCallback, init?: IntersectionObserverInit) { this.o = { cb, targets: new Set(), init }; observers.add(this.o) }
  observe(el: Element) { this.o.targets.add(el); this.report(el) }
  unobserve(el: Element) { this.o.targets.delete(el) }
  disconnect() { this.o.targets.clear(); observers.delete(this.o) }
  takeRecords() { return [] }
  report(el: Element) { this.o.cb([{ target: el, isIntersecting: inRange } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
}
/** The reader scrolls: the mark comes into range, or leaves it. */
const move = (to: boolean) => act(() => {
  inRange = to
  for (const o of observers) for (const el of o.targets) o.cb([{ target: el, isIntersecting: to } as IntersectionObserverEntry], {} as IntersectionObserver)
})

let host: HTMLDivElement, view: HTMLDivElement, root: Root
const asked = vi.fn()
const draw = (state: 'ready' | 'loading' | 'error') => act(() => { root.render(createElement(EarlierPages, { viewport: { current: view }, state, onMore: asked })) })
const mark = () => host.querySelector<HTMLElement>('[data-earlier-pages]')!
/** MutationObserver's records arrive in a microtask. */
const settle = () => act(async () => { await Promise.resolve() })

beforeEach(() => {
  inRange = false
  asked.mockReset()
  vi.stubGlobal('IntersectionObserver', StandInObserver)
  view = document.createElement('div')
  view.tabIndex = 0
  host = document.createElement('div')
  view.append(host)
  document.body.append(view)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); view.remove(); vi.unstubAllGlobals() })

test('asks for the next page once the mark comes within a view of the top, and not before', async () => {
  draw('ready')
  expect(asked).not.toHaveBeenCalled()
  const [o] = observers
  expect(o!.init, 'it watches a view above the top, in the thread’s own scroll box').toMatchObject({ root: view, rootMargin: '100% 0px 0px 0px' })
  move(true)
  expect(asked).toHaveBeenCalledTimes(1)
})

test('a chat still being placed at its end asks nothing; once placed, a thread that shows the mark asks', async () => {
  view.setAttribute('data-pending-scroll', '')
  inRange = true
  draw('ready')
  move(true)
  expect(asked, 'nothing while Message Scroller places the chat').not.toHaveBeenCalled()
  view.removeAttribute('data-pending-scroll')
  await settle()
  expect(asked, 'a thread that does not fill the view asks once placed, with no scroll').toHaveBeenCalledTimes(1)
})

test('a read that is out asks nothing more, and the next page is asked for after it lands if the mark is still in range', async () => {
  inRange = true
  draw('ready')
  expect(asked).toHaveBeenCalledTimes(1)
  draw('loading')
  move(true)
  expect(asked, 'no second read while one is out').toHaveBeenCalledTimes(1)
  expect(host.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Loading earlier messages')
  draw('ready')
  expect(asked, 'the page landed with the mark still in range: the next one').toHaveBeenCalledTimes(2)
})

test('a failed read never asks again by itself; its button does', async () => {
  draw('error')
  move(true)
  move(false)
  move(true)
  expect(asked).not.toHaveBeenCalled()
  const retry = [...host.querySelectorAll('button')].find(b => b.textContent === "Couldn't load earlier messages. Try again")
  expect(retry).toBeDefined()
  act(() => { retry!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })) })
  expect(asked).toHaveBeenCalledTimes(1)
  expect(retry!.closest('[role="alert"]'), 'the failure is said out loud').not.toBeNull()
})

test('a retry pressed from the keyboard moves the focus to the thread, and back to the button when it fails again', () => {
  draw('error')
  const retry = () => [...host.querySelectorAll('button')].find(b => b.textContent === "Couldn't load earlier messages. Try again")!
  retry().focus()
  // A keyboard press is a click with no pointer (`detail` 0).
  act(() => { retry().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })) })
  draw('loading')
  expect(document.activeElement, 'the thread, not the page').toBe(view)
  draw('error')
  expect(document.activeElement, 'the button again').toBe(retry())
  // A pointer press leaves the focus alone, and a read that fails after it doesn't take it.
  view.blur()
  act(() => { retry().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })) })
  draw('loading')
  draw('error')
  expect(document.activeElement).not.toBe(retry())
})

test('while reads work, Show earlier messages asks for the next page, does nothing while one is out, and keeps the focus', () => {
  draw('ready')
  const more = () => host.querySelector<HTMLButtonElement>('[data-earlier-more]')!
  expect(more().textContent).toBe('Show earlier messages')
  more().focus()
  act(() => { more().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })) })
  expect(asked).toHaveBeenCalledTimes(1)
  const pressed = more()
  draw('loading')
  expect(more(), 'the same button, so the focus stays').toBe(pressed)
  expect(document.activeElement).toBe(pressed)
  expect(more().textContent).toBe('Loading earlier messages')
  expect(more().getAttribute('aria-disabled')).toBe('true')
  expect(host.querySelector('[role="status"]'), 'the button says it in place of the spinner').toBeNull()
  act(() => { more().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })) })
  expect(asked, 'no second read while one is out').toHaveBeenCalledTimes(1)
  draw('ready')
  expect(document.activeElement, 'on it for the next page').toBe(pressed)
})

test('a keyboard retry that works puts the focus on Show earlier messages', () => {
  draw('error')
  const retry = host.querySelector('button')!
  retry.focus()
  act(() => { retry.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })) })
  draw('loading')
  draw('ready')
  expect(document.activeElement).toBe(host.querySelector('[data-earlier-more]'))
})

test('a keyboard retry that fails again leaves the focus where the reader has moved it since', () => {
  const composer = document.createElement('input')
  document.body.append(composer)
  onTestFinished(() => composer.remove())
  draw('error')
  const retry = host.querySelector('button')!
  retry.focus()
  act(() => { retry.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })) })
  draw('loading')
  composer.focus()
  draw('error')
  expect(document.activeElement).toBe(composer)
})

test('the row is one height whether it waits, reads or offers a retry', () => {
  const classes = (['ready', 'loading', 'error'] as const).map(s => { draw(s); return mark().className })
  expect(new Set(classes).size).toBe(1)
  expect(classes[0]).toMatch(/\bh-8\b/)
})
