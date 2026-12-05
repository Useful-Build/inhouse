// @vitest-environment jsdom
// When Message Scroller may follow the end (U-02, option A), on a stand-in view: its scroll, content height and the pinned
// question's room are plain numbers the test sets; Message Scroller is a stand-in that records its `autoScroll` and the
// reader-takes-over wheels. Ways it could break, written first:
//  - following comes back when the answer's turn ends while its words are still being revealed, or with the layout after
//    them, and jumps the view to the end (it must stay off until the reader is at the very end);
//  - following left on from before the answer (the reader at the end, then a reload finds a running answer, or a Retry
//    that adds no question) isn't ended when the answer goes live, so Jump to latest is hidden and the view snaps to the
//    end when the answer ends;
//  - the reader-takes-over signal is sent over a question just pinned, which unpins it;
//  - opening Show more, steps or sources (`holdView`'s wheel) at rest is followed down instead of holding the view;
//  - at rest, with no answer live, following is not what it was (a chat that fits opens at its end and stays there).
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const scroller = vi.hoisted(() => ({ autoScroll: [] as (boolean | undefined)[] }))
vi.mock('@/components/ui/message-scroller', async () => {
  const { createElement: h, Fragment } = await import('react')
  const pass = ({ children }: { children?: unknown }) => h(Fragment, null, children as never)
  return {
    useMessageScroller: () => ({ scrollToEnd: () => {} }),
    useMessageScrollerScrollable: () => ({ end: false }),
    MessageScrollerProvider: (p: { autoScroll?: boolean; children?: unknown }) => { scroller.autoScroll.push(p.autoScroll); return pass(p) },
    MessageScroller: pass, MessageScrollerContent: pass, MessageScrollerItem: pass, MessageScrollerViewport: pass,
  }
})
const { ThreadScroller } = await import('./thread')
const { holdView } = await import('./hold-view')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const CLIENT = 600
let vp: HTMLDivElement, scrollTop = 0, height = 0, spacerHeight = 0, wheels = 0
const following = () => scroller.autoScroll.at(-1)
/** The reader's (or Message Scroller's) scroll, with its event. */
const scrollTo = (top: number) => act(() => { scrollTop = top; vp.dispatchEvent(new Event('scroll')) })
const toEnd = () => scrollTo(Math.max(0, height + spacerHeight - CLIENT))

beforeEach(() => {
  scrollTop = 0; height = 400; spacerHeight = 0; wheels = 0
  scroller.autoScroll = []
  vp = document.createElement('div')
  Object.defineProperty(vp, 'scrollTop', { get: () => scrollTop })
  Object.defineProperty(vp, 'scrollHeight', { get: () => Math.max(height + spacerHeight, CLIENT) })
  Object.defineProperty(vp, 'clientHeight', { get: () => CLIENT })
  const spacer = document.createElement('div')
  spacer.setAttribute('data-message-scroller-spacer', '')
  Object.defineProperty(spacer, 'offsetHeight', { get: () => spacerHeight })
  Object.defineProperty(spacer, 'hidden', { get: () => spacerHeight === 0 })
  vp.append(spacer)
  // Message Scroller hears the reader take over as a wheel on its viewport (the stand-in counts them).
  vp.addEventListener('wheel', () => { wheels++ })
  document.body.append(vp)
})
// Every render is unmounted inside act() and awaited before the file ends: an unmounted root leaves no state update or
// scheduler task behind to run after the test environment is gone ("window is not defined" in the scheduler).
const roots: ReturnType<typeof createRoot>[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  // One macrotask inside act: React's scheduler runs on setImmediate, so what it queued runs here, not after the environment.
  await act(async () => { for (const r of roots.splice(0)) r.unmount(); await new Promise(done => setTimeout(done, 0)) })
  document.body.replaceChildren()
})

function mount(hold: boolean) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  const viewport = { current: vp }
  const set = (h: boolean) => act(() => { root.render(createElement(ThreadScroller, { hold: h, viewport, children: null })) })
  set(hold)
  return { set }
}

test('at rest, with no answer live, Message Scroller follows as it always has', () => {
  mount(false)
  expect(following()).toBe(true)
  expect(wheels).toBe(0)
})

test('the answer ends while the reader is not at the end (its words outgrew the pinned room): following stays off until they are', () => {
  const f = mount(false)
  spacerHeight = 300
  f.set(true)
  expect(following()).toBe(false)
  // The words outgrow the room under the question: no room held, the answer runs below the view.
  spacerHeight = 0; height = 1400
  f.set(false)
  expect(following(), 'not back on when the turn ends').toBe(false)
  scrollTo(300)
  expect(following(), 'not on partway down').toBe(false)
  toEnd()
  expect(following(), 'on once the reader is at the end').toBe(true)
})

test('following left on from before the answer is ended when it goes live, without unpinning a question just pinned', () => {
  // A reload finds a running answer, or a Retry adds no question: the reader was at the end, nothing pinned.
  const f = mount(false)
  toEnd()
  f.set(true)
  expect(wheels, 'the reader-takes-over signal ends the old following').toBe(1)
  f.set(false)
  // A new question pinned as the answer goes live: left be.
  spacerHeight = 300
  f.set(true)
  expect(wheels).toBe(1)
})

test('a chat that mounts with its answer already live (a first send in a new chat, opened mid-turn) keeps following off until the reader is at the end', () => {
  spacerHeight = 300
  const f = mount(true)
  expect(following()).toBe(false)
  // The words outgrow the room under the question: the answer ends with the reader away from the end.
  spacerHeight = 0; height = 1400
  f.set(false)
  expect(following(), 'not back on when the turn ends').toBe(false)
  toEnd()
  expect(following(), 'on once the reader is at the end').toBe(true)
})

test('Jump to latest while the answer is live does not turn following on; the answer ending with the reader at the end does', () => {
  const f = mount(false)
  spacerHeight = 300
  f.set(true)
  spacerHeight = 0; height = 1400
  toEnd()
  expect(following()).toBe(false)
  f.set(false)
  expect(following()).toBe(true)
})

test('something opened at rest (holdView) holds the view: following stops until the reader is at the end again', () => {
  mount(false)
  toEnd()
  act(() => { holdView(vp) })
  expect(following()).toBe(false)
  height = 900
  scrollTo(100)
  expect(following()).toBe(false)
  toEnd()
  expect(following()).toBe(true)
})

test('a wheel down at the very end at rest moves nothing, so following comes back after the frame; a wheel up does not bring it back', () => {
  const frames: FrameRequestCallback[] = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => frames.push(cb))
  const flush = () => act(() => { frames.splice(0).forEach(cb => cb(0)) })
  height = 1400
  mount(false)
  toEnd()
  act(() => { vp.dispatchEvent(new WheelEvent('wheel', { deltaY: 120 })) })
  expect(following(), 'off while the wheel is heard').toBe(false)
  flush()
  expect(following(), 'back on: nothing moved, the view is still at the end').toBe(true)
  // A sideways wheel (shift+wheel, a trackpad swipe: no deltaY) moves nothing vertically: the same.
  act(() => { vp.dispatchEvent(new WheelEvent('wheel', { deltaX: 80, deltaY: 0 })) })
  flush()
  expect(following(), 'a sideways wheel at the end leaves following on').toBe(true)
  // A wheel up: the view is still at the end when the frame is checked (it moves after), and the reader is leaving.
  act(() => { vp.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 })) })
  flush()
  expect(following()).toBe(false)
  // A wheel down that did move (the view was above the end): not back on.
  scrollTo(100)
  act(() => { vp.dispatchEvent(new WheelEvent('wheel', { deltaY: 120 })) })
  flush()
  expect(following()).toBe(false)
})

test('anchoring is off while live and after the turn until the reader acts (wheel, touch, key, pointer), then on', () => {
  const f = mount(false)
  expect(vp.style.overflowAnchor, 'at rest').toBe('')
  for (const act1 of [
    () => vp.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 })),
    () => vp.dispatchEvent(new Event('touchmove')),
    () => vp.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp' })),
    () => vp.dispatchEvent(new Event('pointerdown')),
  ]) {
    f.set(true); expect(vp.style.overflowAnchor, 'live').toBe('none')
    act(() => { act1() })
    expect(vp.style.overflowAnchor, 'the reader acts while the answer is live: still off').toBe('none')
    f.set(false); expect(vp.style.overflowAnchor, 'the turn just ended').toBe('none')
    act(() => { act1() })
    expect(vp.style.overflowAnchor, 'the reader acted').toBe('')
  }
})
