// @vitest-environment jsdom
// Focus around a window whose code is still loading (the connect dialog's "Opening…" placeholder). Ways it could break,
// written first:
//  - the placeholder takes focus, so the real window remembers the placeholder as its opener and closing it loses focus;
//  - closed before the real window came, the placeholder gives focus back to nobody.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Window } from './index'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot>
let opener: HTMLButtonElement
beforeEach(() => {
  vi.useFakeTimers()
  opener = document.createElement('button')
  const host = document.createElement('div')
  document.body.append(opener, host)
  root = createRoot(host)
  opener.focus()
})
afterEach(() => { act(() => root.unmount()); act(() => { vi.runAllTimers() }); document.body.innerHTML = ''; vi.useRealTimers() })

const show = (what: 'placeholder' | 'real' | null) => {
  act(() => root.render(what === null ? null
    : createElement(Window, { key: what, onClose: () => {}, label: what, keepTrigger: what === 'placeholder', children: what })))
  act(() => { vi.runAllTimers() })
}
const dialog = (label: string) => document.querySelector(`[role="dialog"][aria-label="${label}"]`)

test('the real window keeps focus when it replaces its placeholder, and gives it back to the opener', () => {
  show('placeholder')
  expect(document.activeElement).toBe(dialog('placeholder'))
  show('real')
  expect(document.activeElement).toBe(dialog('real'))
  show(null)
  expect(document.activeElement).toBe(opener)
})

test('a placeholder closed before the real window came gives focus back to the opener', () => {
  show('placeholder')
  show(null)
  expect(document.activeElement).toBe(opener)
})
