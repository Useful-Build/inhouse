// @vitest-environment jsdom
// The long-draft pin, at the DOM it writes. Way it could fail: the lift or the ring is still moving when the middle
// takes its last size, the content's end moves on, and the pin stays short, cutting the front card's actions.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useTodayFit } from './fit'

/** The middle's content height, which jsdom can't lay out. */
let content = 0
let root: Root | null = null

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  document.documentElement.style.fontSize = '16px'
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(500)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300)
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => content)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return new DOMRect(0, 0, 800, this.hasAttribute('data-today-middle') ? 300 : 600)
  })
})
afterEach(() => {
  act(() => root?.unmount())
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.documentElement.style.fontSize = ''
})

function Frame() {
  const frame = useTodayFit('cards', true, false)
  const ring = createElement('div', { 'data-today-ring': true, style: { marginBottom: 0 } })
  const lift = createElement('div', { 'data-today-lift': true }, ring)
  const middle = createElement('div', { 'data-today-middle': true, style: { padding: 0 } }, createElement('div', null, lift))
  return createElement('div', { ref: frame }, middle)
}

function render() {
  const container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  act(() => root!.render(createElement(Frame)))
  return container
}

test.each(['[data-today-lift]', '[data-today-ring]'])('the pin follows the content end that %s moves after the last resize', moving => {
  content = 356
  const container = render()
  const middle = container.querySelector<HTMLElement>('[data-today-middle]')!
  expect(middle.scrollTop).toBe(56)
  content = 357
  container.querySelector(moving)!.dispatchEvent(new Event('transitionend', { bubbles: true }))
  expect(middle.scrollTop).toBe(57)
})

test('a transition elsewhere in the middle leaves a scroll back up alone', () => {
  content = 356
  const container = render()
  const middle = container.querySelector<HTMLElement>('[data-today-middle]')!
  middle.scrollTop = 0
  const inner = document.createElement('button')
  container.querySelector('[data-today-ring]')!.append(inner)
  inner.dispatchEvent(new Event('transitionend', { bubbles: true }))
  expect(middle.scrollTop).toBe(0)
})
