// @vitest-environment jsdom
// Where focus goes when a dialog closes. Ways it can fail: a menu opened just after the dialog closed loses its focus and
// shuts; a menu that is closing keeps focus that belongs to what opened the dialog; the opener doesn't get it back.
import { afterEach, expect, test } from 'vitest'
import { restoreFocus } from './dialogs'

afterEach(() => { document.body.innerHTML = '' })
const page = (menu: 'open' | 'closed') => {
  document.body.innerHTML = `<main tabindex="-1"><button id="opener">Block</button></main><div role="menu" data-state="${menu}"><div role="menuitem" tabindex="-1" id="item">Needs approval</div></div>`
  return { opener: document.getElementById('opener')!, item: document.getElementById('item')! }
}

test('gives focus back to what opened the dialog', () => {
  const { opener } = page('closed')
  restoreFocus(opener)
  expect(document.activeElement).toBe(opener)
})
test('leaves the focus in a menu opened since the dialog closed', () => {
  const { opener, item } = page('open')
  item.focus()
  restoreFocus(opener)
  expect(document.activeElement).toBe(item)
})
test('takes it from a menu that is closing', () => {
  const { opener, item } = page('closed')
  item.focus()
  restoreFocus(opener)
  expect(document.activeElement).toBe(opener)
})
