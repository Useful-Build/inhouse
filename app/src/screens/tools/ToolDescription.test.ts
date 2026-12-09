// @vitest-environment jsdom
// A tool's description in its row: one line, and Show more only when that line is cut. jsdom lays nothing out, so each
// test says how wide the line's text is and how wide its box is. Ways it could break, written first:
//  - every row gets Show more, even one whose text fits;
//  - a line that fits at one width and is cut at a narrower one never gets Show more;
//  - opening it replaces the button, so focus drops to the page;
//  - the text is put in as markup, so a vendor's tag becomes an element.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ToolDescription } from './ToolDescription'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

// How wide the line's text is and its box, as a layout would say; the observer is called back by the test.
const size = { text: 0, box: 0 }
let observed: (() => void) | null = null
let host: HTMLDivElement, root: Root

beforeEach(() => {
  size.text = 0; size.box = 300
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observed = cb } observe() {} disconnect() { observed = null } })
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(() => size.text)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => size.box)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const render = (text: string) => act(() => root.render(createElement(ToolDescription, { text, of: 'Search channels' })))
const button = () => host.querySelector('button')
const line = () => host.querySelector('[data-tool-description] > span')!

test('a line that fits has no Show more', () => {
  size.text = 200
  render('Reads messages from a channel.')
  expect(line().textContent).toBe('Reads messages from a channel.')
  expect(button()).toBeNull()
})

test('a cut line gets Show more, which opens the whole text in place and closes it again, focus kept', () => {
  size.text = 900
  render('## Search\n**stripe_data_search**: Start here.\n\n---\n\nThen `execute_metric`. ❌ Not for refunds.')
  const b = button()!
  expect(b.textContent).toBe('Show more')
  expect(b.getAttribute('aria-label')).toBe('Show more of Search channels')
  expect(b.getAttribute('aria-expanded')).toBe('false')
  expect(b.getAttribute('aria-controls')).toBe(line().id)
  expect(line().className).toContain('truncate')

  b.focus()
  act(() => b.click())
  expect(button()).toBe(b)
  expect(document.activeElement).toBe(b)
  expect(b.textContent).toBe('Show less')
  expect(b.getAttribute('aria-expanded')).toBe('true')
  expect(host.querySelector('[data-tool-description]')!.getAttribute('data-tool-description')).toBe('open')
  expect(line().className).toContain('whitespace-pre-line')
  // Plain text, paragraphs kept.
  expect(line().textContent).toBe('Search\nstripe_data_search: Start here.\n\nThen execute_metric. Not for refunds.')

  act(() => b.click())
  expect(button()).toBe(b)
  expect(b.textContent).toBe('Show more')
  expect(line().className).toContain('truncate')
})

test('a line cut only once the row narrows gets Show more then, and loses it when the row widens', () => {
  size.text = 250
  render('Reads messages from a channel, newest first.')
  expect(button()).toBeNull()
  size.box = 200
  act(() => observed!())
  expect(button()?.textContent).toBe('Show more')
  size.box = 400
  act(() => observed!())
  expect(button()).toBeNull()
})

test("a vendor's tags are text, never elements", () => {
  size.text = 900
  render('Use <img> and <b>bold</b>, <i onclick="x()">here</i>')
  act(() => button()!.click())
  expect(host.querySelector('img, b, i')).toBeNull()
  expect(line().textContent).toBe('Use <img> and bold, here')
})

test('no description renders nothing', () => {
  // Nothing but emoji, rules or a table's rule line is no description either: no empty line, no Show more.
  for (const text of ['  ❌  ', '---', '❌ ✅\n***\n|---|---|']) {
    render(text)
    expect(host.innerHTML, JSON.stringify(text)).toBe('')
  }
})
