// @vitest-environment jsdom
// The fold's hold (U-02), on a stand-in layout: every element's top is set by the test, the view's scroll is a plain number.
// Ways it could break, written first:
//  - it takes the view's scroll from the last render, so a reader who scrolled up after it (or Message Scroller following
//    the words) is yanked back down, or the view jumps by what was followed, at turn end;
//  - on a brand-new chat it holds the card by adding room above the first question, which stays (a blank gap above the
//    question, still there after the folded steps open) instead of sliding the card into its new place.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const scroller = vi.hoisted(() => ({ scrollToMessage: vi.fn() }))
vi.mock('@/components/ui/message-scroller', () => ({ useMessageScroller: () => scroller }))
const { FoldHold } = await import('./fold-hold')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let vp: HTMLDivElement, log: HTMLDivElement, row: HTMLDivElement, card: HTMLDivElement, host: HTMLDivElement
/** Each element's top in the content (the view's own top is 0 on screen). */
const at = new Map<Element, number>()
let scrollTop = 0

function place(el: Element, top: () => number) {
  el.getBoundingClientRect = () => { const t = top(); return { top: t, bottom: t + 40, left: 0, right: 0, width: 0, height: 40, x: 0, y: t, toJSON: () => ({}) } }
}

beforeEach(() => {
  scrollTop = 0
  at.clear()
  vp = document.createElement('div')
  Object.defineProperty(vp, 'scrollTop', { get: () => scrollTop, set: (v: number) => { scrollTop = v } })
  Object.defineProperty(vp, 'clientHeight', { get: () => 900 })
  place(vp, () => 0)
  log = document.createElement('div')
  log.setAttribute('role', 'log')
  row = document.createElement('div')
  row.setAttribute('data-message-id', 'turn:q:0')
  card = document.createElement('div')
  card.setAttribute('data-part-id', 't1.2')
  for (const el of [row, card]) place(el, () => at.get(el)! - scrollTop)
  row.append(card)
  log.append(row)
  vp.append(log)
  document.body.append(vp)
  host = document.createElement('div')
  document.body.append(host)
  // Message Scroller puts the row `scrollMargin` below the view's top.
  scroller.scrollToMessage.mockReset().mockImplementation((_id: string, o: { scrollMargin: number }) => { scrollTop = Math.max(0, at.get(row)! - o.scrollMargin) })
})
afterEach(() => { document.body.replaceChildren() })

function mount() {
  const root = createRoot(host)
  const viewport = { current: vp }
  const render = (ended: boolean) => act(() => root.render(createElement(FoldHold, { target: { rowId: 'turn:q:0', cardId: 't1.2', ended }, viewport })))
  return { render, unmount: () => act(() => root.unmount()) }
}

test('the hold reads where the view is now, not where it was at the last render: a reader who scrolled up stays there', async () => {
  at.set(row, 700)
  at.set(card, 1000)
  scrollTop = 600
  const m = mount()
  await m.render(false)
  // After the last part's render, the reader scrolls up (no render of the thread).
  scrollTop = 200
  vp.dispatchEvent(new Event('scroll'))
  // Turn end: two notes fold, the card is 100 px higher in the content.
  at.set(card, 900)
  await m.render(true)
  expect(scroller.scrollToMessage).toHaveBeenCalledTimes(1)
  // The card stays where the reader saw it (800 px down the view): the view moves up by the 100 px the card did.
  expect(scrollTop).toBe(100)
  expect(at.get(card)! - scrollTop).toBe(800)
  m.unmount()
})

test('a first question in a new chat: the card slides into place, and no room is added above the question', async () => {
  at.set(row, 60)
  at.set(card, 400)
  scrollTop = 0
  const animate = vi.fn()
  card.animate = animate
  const m = mount()
  await m.render(false)
  // Turn end: the notes fold, the card is 250 px higher; the view can't scroll above the top.
  at.set(card, 150)
  await m.render(true)
  expect(log.style.paddingTop).toBe('')
  expect(scrollTop).toBe(0)
  // It slides from where it was (250 px lower) to its place.
  expect(animate).toHaveBeenCalledTimes(1)
  expect(animate.mock.calls[0][0][0]).toEqual({ transform: 'translateY(250px)' })
  m.unmount()
})
