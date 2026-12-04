// @vitest-environment jsdom
// Following the end at rest (U-02, option A), on a stand-in view: its scroll, content height and the pinned question's
// spacer are plain numbers the test sets, and the content's size changes are fired by hand. Ways it could break, written
// first:
//  - Message Scroller's own following turned on at any time (at rest, or on mount before an answer goes live after a reload,
//    or before a Retry that adds no question), so it follows the live answer or snaps to the end when the turn ends;
//  - following resumes when a live answer ends because the reader was at the end before it (a stale "at the end"), moving
//    the view under a reader who never asked;
//  - it follows while room is held under a pinned question (the spacer), which collapses that room: the jump to the end;
//  - opening Show more, steps or sources (`holdView`'s wheel) is followed down instead of holding the view.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const scroller = vi.hoisted(() => ({ scrollToEnd: vi.fn(), provider: [] as { autoScroll?: boolean }[] }))
vi.mock('@/components/ui/message-scroller', async () => {
  const { createElement: h, Fragment } = await import('react')
  const pass = ({ children }: { children?: unknown }) => h(Fragment, null, children as never)
  return {
    useMessageScroller: () => scroller,
    useMessageScrollerScrollable: () => ({ end: false }),
    MessageScrollerProvider: (p: { autoScroll?: boolean; children?: unknown }) => { scroller.provider.push({ autoScroll: p.autoScroll }); return pass(p) },
    MessageScroller: pass, MessageScrollerContent: pass, MessageScrollerItem: pass, MessageScrollerViewport: pass,
  }
})
const { Follow } = await import('./follow-end')
const { ThreadScroller } = await import('./thread')
const { holdView } = await import('./hold-view')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const CLIENT = 600
let vp: HTMLDivElement, spacer: HTMLDivElement, scrollTop = 0, height = 0, spacerHeight = 0
let resized: (() => void) | null = null

/** The content grows (or shrinks) to `h`: what a ResizeObserver reports. */
const grow = (h: number) => { height = h; resized?.() }
/** The reader's (or Message Scroller's) scroll, with its event. */
const scrollTo = (top: number) => { scrollTop = top; vp.dispatchEvent(new Event('scroll')) }
const end = () => height - CLIENT

beforeEach(() => {
  scrollTop = 0; height = 400; spacerHeight = 0; resized = null
  scroller.scrollToEnd.mockReset().mockImplementation(() => { scrollTo(Math.max(0, end())) })
  scroller.provider = []
  vp = document.createElement('div')
  Object.defineProperty(vp, 'scrollTop', { get: () => scrollTop })
  Object.defineProperty(vp, 'scrollHeight', { get: () => Math.max(height + spacerHeight, CLIENT) })
  Object.defineProperty(vp, 'clientHeight', { get: () => CLIENT })
  const content = document.createElement('div')
  spacer = document.createElement('div')
  spacer.setAttribute('data-message-scroller-spacer', '')
  Object.defineProperty(spacer, 'offsetHeight', { get: () => spacerHeight })
  Object.defineProperty(spacer, 'hidden', { get: () => spacerHeight === 0 })
  content.append(spacer)
  vp.append(content)
  document.body.append(vp)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb } observe() {} disconnect() {} })
})
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals() })

function mount(hold: boolean) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const viewport = { current: vp }
  const render = (h: boolean) => act(() => { root.render(createElement(Follow, { hold: h, viewport, scrollToEnd: scroller.scrollToEnd })) })
  render(hold)
  return { set: render }
}

test('Message Scroller never follows by itself, at rest or live, before or after a reload or a Retry', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const viewport = { current: vp }
  for (const hold of [false, true, false]) act(() => { root.render(createElement(ThreadScroller, { hold, viewport, children: null })) })
  expect(scroller.provider.length).toBeGreaterThan(0)
  expect(scroller.provider.every(p => p.autoScroll === false), JSON.stringify(scroller.provider)).toBe(true)
})

test('at rest, at the end: the view follows the content as it grows', () => {
  mount(false)
  grow(1000)
  expect(scroller.scrollToEnd).toHaveBeenCalledTimes(1)
  expect(scrollTop).toBe(400)
  grow(1200)
  expect(scrollTop).toBe(600)
})

test('while held (an answer live or its words still coming) nothing follows, and it stays off after: the end was before the answer', () => {
  const f = mount(false)
  f.set(true)
  grow(1000)
  grow(1400)
  expect(scroller.scrollToEnd).not.toHaveBeenCalled()
  f.set(false)
  // The words' last layout after the turn: still not followed.
  grow(1500)
  expect(scroller.scrollToEnd).not.toHaveBeenCalled()
  expect(scrollTop).toBe(0)
})

test('the reader at the end when the hold lifts (Jump to latest while live): it follows again', () => {
  const f = mount(true)
  grow(1000)
  scrollTo(end())
  grow(1300)
  expect(scroller.scrollToEnd).not.toHaveBeenCalled()
  expect(scrollTop).toBe(400)
  scrollTo(end())
  f.set(false)
  grow(1500)
  expect(scrollTop).toBe(900)
})

test('room held under a pinned question is not the end: the spacer is never collapsed by following', () => {
  mount(false)
  spacerHeight = 300
  scrollTo(100)
  grow(900)
  expect(scroller.scrollToEnd).not.toHaveBeenCalled()
  expect(scrollTop).toBe(100)
})

test('room that comes under a pinned question after the end was seen is never collapsed (a chat opened at its last question, its view then grown)', () => {
  mount(false)
  grow(600)
  // The view grows taller: still at the end, and Message Scroller then holds room under the pinned question.
  spacerHeight = 200
  grow(600)
  grow(700)
  expect(scroller.scrollToEnd).not.toHaveBeenCalled()
})

test('something opened (holdView) holds the view: following stops until the reader is at the end again', () => {
  mount(false)
  grow(1000)
  expect(scrollTop).toBe(400)
  holdView(vp)
  grow(1300)
  expect(scrollTop).toBe(400)
  scrollTo(end())
  grow(1500)
  expect(scrollTop).toBe(900)
})
