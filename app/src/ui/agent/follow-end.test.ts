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
//  - at rest, with no answer live, following is not what it was (a chat that fits opens at its end and stays there);
//  - after the reader takes over, the room held under the pinned question stays as it was: the answer grows past the
//    view with blank room still under it, and following never comes back (the room counts as not at the end);
//  - a move Message Scroller doesn't hear as the reader's (a scrollbar drag, a script, a scroll key with the focus outside
//    its viewport) leaves the question pinned, so each new line of the answer snaps the view back to it; or, at rest at
//    the very end, leaves following on (an overlay scrollbar's drag), so the next row that grows takes the view back down;
//  - a chat that mounts with its answer live is pinned by Message Scroller's default scroll and never released;
//  - the reader-takes-over signal sent as an answer goes live is taken for the reader's own, so a send's new question
//    (pinned after that signal) gives its room back with the answer's first line and lets go of the pin;
//  - Message Scroller's own catching up with a resize (following the end, or pinning again after the composer changed
//    the view's height) is read as the reader moving the view off the pin, and following or the pin is dropped;
//  - the room a turn's fold holds under its answer (the view moved off the pin) stays after a move Message Scroller
//    doesn't hear, so the end of the thread is blank under the answer.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const scroller = vi.hoisted(() => ({
  autoScroll: [] as (boolean | undefined)[],
  peek: [] as (number | undefined)[],
  /** Message Scroller's calls, set per test (below): they move the stand-in view and size its room as it does. */
  api: { scrollToEnd: () => {}, scrollToMessage: (_id: string, _o: { scrollMargin: number }) => {} },
}))
vi.mock('@/components/ui/message-scroller', async () => {
  const { createElement: h, Fragment } = await import('react')
  const pass = ({ children }: { children?: unknown }) => h(Fragment, null, children as never)
  const api = { scrollToEnd: () => scroller.api.scrollToEnd(), scrollToMessage: (id: string, o: { scrollMargin: number }) => scroller.api.scrollToMessage(id, o) }
  return {
    useMessageScroller: () => api,
    useMessageScrollerScrollable: () => ({ end: false }),
    MessageScrollerProvider: (p: { autoScroll?: boolean; scrollPreviousItemPeek?: number; children?: unknown }) => {
      scroller.autoScroll.push(p.autoScroll); scroller.peek.push(p.scrollPreviousItemPeek); return pass(p)
    },
    MessageScroller: pass, MessageScrollerContent: pass, MessageScrollerItem: pass, MessageScrollerViewport: pass,
  }
})
const { ThreadScroller } = await import('./thread')
const { holdView } = await import('./hold-view')
const { PIN_PEEK_PX } = await import('./follow-end')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const CLIENT = 600
/** The newest question's top in the thread, when a test asks one (`ask`). */
const ASKED_AT = 1000
/** Where Message Scroller pins the newest question: the view scrolled so the turn before peeks above it. */
const PIN = ASKED_AT - 64
let vp: HTMLDivElement, log: HTMLDivElement, scrollTop = 0, height = 0, spacerHeight = 0, wheels = 0
/** The view's height: `CLIENT` until the composer changes it. */
let client = CLIENT
const following = () => scroller.autoScroll.at(-1)
/** The reader's (or Message Scroller's) scroll, with its event. */
const scrollTo = (top: number) => act(() => { scrollTop = top; vp.dispatchEvent(new Event('scroll')) })
const toEnd = () => scrollTo(Math.max(0, height + spacerHeight - client))
/** Animation frames, run by `flush` (each may ask for another). */
let frames: (FrameRequestCallback | null)[] = []
const flush = () => act(() => { for (let n = 0; n < 20 && frames.some(Boolean); n++) frames.splice(0).forEach(cb => cb?.(0)) })
/** The thread's resize observers (jsdom has none): `resized` tells them the thread changed size. */
let resizes: (() => void)[] = []
const resized = () => { act(() => { resizes.forEach(cb => cb()) }); flush() }
/** The answer's words grow the thread (its rows; the room under the question is apart). */
const grow = (by: number) => { height += by; resized() }
/** The person asks: the newest question's row, `ASKED_AT` down the thread, with an answer's first line under it. */
function ask() {
  const row = document.createElement('div')
  row.setAttribute('data-message-id', 'q1')
  row.setAttribute('data-scroll-anchor', 'true')
  row.getBoundingClientRect = () => ({ top: ASKED_AT - scrollTop, bottom: ASKED_AT + 60 - scrollTop, left: 0, right: 0, width: 0, height: 60, x: 0, y: ASKED_AT - scrollTop, toJSON: () => ({}) })
  log.prepend(row)
  height = ASKED_AT + 100
}
/** Message Scroller pins the question: near the top, with room held under it to the view's bottom. */
const pinned = () => { scrollTop = PIN; spacerHeight = Math.max(0, Math.ceil(PIN + client - height)) }

beforeEach(() => {
  scrollTop = 0; height = 400; spacerHeight = 0; wheels = 0; client = CLIENT
  scroller.autoScroll = []; scroller.peek = []
  frames = []; resizes = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => frames.push(cb))
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames[id - 1] = null })
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resizes.push(cb) } observe() {} disconnect() {} })
  // Message Scroller's calls on the stand-in: `scrollToMessage` lines the question up `scrollMargin` below the top and
  // sizes the room under the thread to end at the view's bottom; `scrollToEnd` drops the room and goes to the end.
  scroller.api.scrollToMessage = (_id, o) => { scrollTop = ASKED_AT - o.scrollMargin; spacerHeight = Math.max(0, Math.ceil(scrollTop + client - height)) }
  scroller.api.scrollToEnd = () => { spacerHeight = 0; scrollTop = Math.max(0, height - client) }
  vp = document.createElement('div')
  Object.defineProperty(vp, 'scrollTop', { get: () => scrollTop })
  Object.defineProperty(vp, 'scrollHeight', { get: () => Math.max(height + spacerHeight, client) })
  Object.defineProperty(vp, 'clientHeight', { get: () => client })
  Object.defineProperty(vp, 'clientWidth', { get: () => 588 })
  vp.getBoundingClientRect = () => ({ top: 0, bottom: client, left: 0, right: 600, width: 600, height: client, x: 0, y: 0, toJSON: () => ({}) })
  log = document.createElement('div')
  const spacer = document.createElement('div')
  spacer.setAttribute('data-message-scroller-spacer', '')
  Object.defineProperty(spacer, 'offsetHeight', { get: () => spacerHeight })
  Object.defineProperty(spacer, 'hidden', { get: () => spacerHeight === 0 })
  log.append(spacer)
  vp.append(log)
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
  vi.unstubAllGlobals()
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

test('something opened at the very end that takes more than a frame to load holds the view too', () => {
  height = 1400
  mount(false)
  toEnd()
  act(() => { holdView(vp, { opening: true }) })
  // Its steps are still being read: the view is at the very end when the frame is checked.
  flush()
  expect(following(), 'still at the end, nothing opened yet').toBe(false)
  grow(300)
  expect(following(), 'the steps are in').toBe(false)
  toEnd()
  expect(following(), 'the reader went back to the end').toBe(true)
})

test('a wheel down at the very end at rest moves nothing, so following comes back after the frame; a wheel up does not bring it back', () => {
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

test('Message Scroller is told how far the turn before peeks above a pinned question: where the pin puts it is ours to check', () => {
  mount(false)
  expect(scroller.peek.at(-1)).toBe(PIN_PEEK_PX)
  expect(PIN - ASKED_AT).toBe(-PIN_PEEK_PX)
})

test('a wheel while the question is pinned, then the answer grows past the view: the room under it goes as the answer fills it, and the end is reachable', () => {
  ask()
  const f = mount(false)
  act(() => { pinned() })
  scrollTo(PIN)
  f.set(true)
  const room = spacerHeight
  expect(room, 'room held under the question').toBeGreaterThan(0)
  act(() => { vp.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -40 })) })
  flush()
  grow(300)
  expect(spacerHeight, 'the room shrinks by what the answer filled').toBe(room - 300)
  expect(scrollTop, 'the view does not move').toBe(PIN)
  grow(500)
  expect(spacerHeight, 'no room left once the answer runs past the view').toBe(0)
  expect(scrollTop).toBe(PIN)
  f.set(false)
  toEnd()
  expect(following(), 'the reader at the end: following comes back').toBe(true)
})

test('a script moving the view while the question is pinned (as a scrollbar drag does) holds: Message Scroller hears the reader took over', () => {
  ask()
  const f = mount(false)
  act(() => { pinned() })
  scrollTo(PIN)
  f.set(true)
  flush()
  // Message Scroller keeping the question where it pinned it is not the reader.
  expect(wheels, 'at the pin').toBe(0)
  const room = spacerHeight
  scrollTo(PIN - 200)
  flush()
  expect(wheels, 'told the reader took over').toBeGreaterThan(0)
  expect(scrollTop, 'the view holds').toBe(PIN - 200)
  expect(spacerHeight, 'the room the view left behind goes').toBe(room - 200)
})

test('the reader at the very end of a pinned answer at rest: following, not the pin', () => {
  ask()
  const f = mount(false)
  act(() => { pinned() })
  scrollTo(PIN)
  f.set(true)
  grow(1000)
  // Message Scroller keeps the question pinned as the answer grows: no room left under it.
  act(() => { pinned() })
  f.set(false)
  const ends = vi.fn(scroller.api.scrollToEnd)
  scroller.api.scrollToEnd = ends
  toEnd()
  flush()
  expect(ends, 'Message Scroller goes from the pin to following the end').toHaveBeenCalled()
  expect(following()).toBe(true)
})

test('a chat that mounts with its answer live (opened again mid-answer) is released after Message Scroller pins it, so a drag holds', () => {
  ask()
  height = ASKED_AT + 900
  pinned()
  mount(true)
  resized()
  expect(wheels, 'told the reader has it once the chat has opened at its question').toBe(1)
  scrollTo(PIN - 150)
  flush()
  expect(scrollTop, 'the drag holds').toBe(PIN - 150)
})

test("at rest at the very end, a move up Message Scroller doesn't hear (an overlay scrollbar's drag) takes over; catching up with growth doesn't", () => {
  height = 1400
  mount(false)
  toEnd()
  flush()
  expect(following()).toBe(true)
  // The thread grows under the reader at the end, and Message Scroller catches up: not the reader.
  grow(200)
  toEnd()
  flush()
  expect([following(), wheels]).toEqual([true, 0])
  // Dragged up with no wheel, touch, key or press in a gutter.
  scrollTo(scrollTop - 300)
  flush()
  expect(following(), 'following ends').toBe(false)
  expect(wheels, 'Message Scroller hears the reader took over').toBe(1)
  // Back at the very end: following again.
  toEnd()
  expect(following()).toBe(true)
})

test('a pointer down in the scrollbar or a scroll key outside a field takes over; typing in a field does not', () => {
  ask()
  const f = mount(false)
  act(() => { pinned() })
  scrollTo(PIN)
  f.set(true)
  flush()
  act(() => { vp.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 300, clientY: 100 })) })
  expect(wheels, 'a click in the thread').toBe(0)
  act(() => { vp.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 594, clientY: 100 })) })
  expect(wheels, 'in the scrollbar').toBe(1)
  const field = document.createElement('textarea')
  document.body.append(field)
  act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'PageDown' })) })
  expect(wheels, 'a key in a field').toBe(1)
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'PageDown' })) })
  expect(wheels, 'a scroll key on the page').toBe(2)
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' })) })
  expect(wheels, 'not a scroll key').toBe(2)
})

test('a send: its question and the live answer land in one commit, and the pin holds as the answer grows until the reader takes over', () => {
  // The reader at the end of a short chat, following, nothing pinned.
  const f = mount(false)
  toEnd()
  flush()
  // The send: the question's row and the live answer in one commit. Following left on is ended (the signal) before
  // Message Scroller pins the new question.
  act(() => { ask() })
  f.set(true)
  expect(wheels, 'following left on is ended').toBe(1)
  act(() => { pinned() })
  scrollTo(PIN)
  flush()
  const room = spacerHeight
  expect(room, 'room held under the question').toBeGreaterThan(0)
  const lines = vi.fn(scroller.api.scrollToMessage)
  scroller.api.scrollToMessage = lines
  // The answer's first lines: Message Scroller keeps the question pinned, nothing gives its room back.
  grow(1)
  grow(40)
  expect(lines, 'the room is not given back').not.toHaveBeenCalled()
  expect(wheels, 'the signal was not the reader letting go').toBe(1)
  expect(scrollTop, 'the view holds at the pin').toBe(PIN)
  // The reader takes over: from then on the room goes as the answer fills it.
  act(() => { vp.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -40 })) })
  flush()
  const left = spacerHeight
  grow(100)
  expect(spacerHeight, 'the room shrinks by what the answer filled').toBe(left - 100)
  expect(scrollTop).toBe(PIN)
})

test('at rest, a chat open at its end that grows in back-to-back frames keeps following: Message Scroller catching up is not the reader', () => {
  ask()
  height = ASKED_AT + 900
  mount(false)
  toEnd()
  flush()
  expect(following()).toBe(true)
  // A frame: the thread grows, and Message Scroller follows it to the end after FollowGate has looked.
  act(() => { height += 200; resizes.forEach(cb => cb()) })
  toEnd()
  // The next frame: it grows again before FollowGate looks, so the view is just short of the end.
  act(() => { height += 200; resizes.forEach(cb => cb()) })
  flush()
  expect(following(), 'still following').toBe(true)
  expect(wheels, 'no take-over told').toBe(0)
})

test('the composer changing the view\'s height while the question is pinned keeps the pin; a move off it after does not', () => {
  ask()
  const f = mount(false)
  act(() => { pinned() })
  scrollTo(PIN)
  f.set(true)
  flush()
  expect(wheels, 'at the pin').toBe(0)
  // The composer shrinks: the view grows 100 px, and the browser clamps the scroll to the thread's new end.
  act(() => { client = CLIENT + 100 })
  scrollTo(height + spacerHeight - client)
  resized()
  expect(wheels, 'the clamp is not the reader').toBe(0)
  // Message Scroller pins the question again, with the room sized to the taller view.
  act(() => { pinned() })
  scrollTo(PIN)
  flush()
  expect(wheels, 'pinned again').toBe(0)
  scrollTo(PIN - 200)
  flush()
  expect(wheels, 'a move off the pin at the same height is the reader taking over').toBeGreaterThan(0)
  expect(scrollTop, 'the view holds').toBe(PIN - 200)
})

test('a turn whose notes fold, with no scroll before it: the room the fold held goes with the next move, a script\'s included', () => {
  ask()
  const f = mount(false)
  act(() => { pinned() })
  scrollTo(PIN)
  f.set(true)
  flush()
  grow(100)
  f.set(false)
  // The fold (FoldHold): Message Scroller lines the turn up where the card stays still, 80 px off the pin, with room held
  // to the view's bottom, and the view is held (holdView's wheel).
  act(() => { scroller.api.scrollToMessage('turn', { scrollMargin: ASKED_AT - (PIN - 80) }); holdView(vp) })
  scrollTo(PIN - 80)
  flush()
  const room = spacerHeight
  expect(room, 'room held under the folded answer').toBeGreaterThan(0)
  // A scrollbar drag up past that room: no wheel, touch or key.
  scrollTo(PIN - 80 - room - 200)
  flush()
  expect(spacerHeight, 'the room is given back').toBe(0)
  expect(scrollTop, 'the view holds').toBe(PIN - 80 - room - 200)
  toEnd()
  expect(following(), 'the reader at the very end: following comes back').toBe(true)
})
