// @vitest-environment jsdom
// Where focus is once a composer menu has closed. Ways it could break, written first:
//  - someone already typing in the field loses focus to the menu's button, so Enter opens the menu again and the message is never sent;
//  - with focus nowhere else, it isn't given back to the menu's button, and a keyboard user is dropped at the top of the page.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
// Radix scrolls and focuses its items; jsdom has no layout to scroll.
Element.prototype.scrollIntoView = () => {}

const { demo } = await import('../agent')
const { useUi } = await import('../state/store')
const { Composer } = await import('./Composer')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot>
let host: HTMLDivElement
beforeEach(async () => {
  store.clear()
  demo!.reset()
  useUi.setState({ page: 'today', phone: false, todayDraft: '', todayAbout: null, atts: [], composerFocus: 0, chatId: null, modelSel: null })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(createElement(TooltipProvider, null,
    createElement(Composer, { variant: 'today', showToolsLabel: true, docked: true, flex: {} }))))
  await vi.waitFor(() => expect(host.querySelector('[data-composer-model]')).not.toBeNull())
})
afterEach(() => { vi.useRealTimers(); act(() => root.unmount()); host.remove() })

const field = () => host.querySelector<HTMLTextAreaElement>('textarea')!
const model = () => host.querySelector<HTMLButtonElement>('[data-composer-model]')!
const press = (el: Element, key: string) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })

/** Opens the model menu and picks Fast. The menu is gone when this returns; its focus return, a timer, hasn't run yet. */
function pickFast() {
  vi.useFakeTimers()
  act(() => model().focus())
  press(model(), 'Enter')
  act(() => { vi.runAllTimers() })
  const fast = [...document.querySelectorAll('[role="menuitemradio"]')].find(i => i.textContent?.includes('Fast'))!
  press(fast, 'Enter')
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(model().getAttribute('aria-label')).toBe('Model: Fast')
}

test('someone in the field before the menu gives focus back stays there, so the next keys reach their message', () => {
  pickFast()
  act(() => field().focus())
  act(() => { vi.runAllTimers() })
  expect(document.activeElement).toBe(field())
})

test('with focus nowhere else, a closed menu gives it back to its button', () => {
  pickFast()
  expect(document.activeElement).toBe(document.body)
  act(() => { vi.runAllTimers() })
  expect(document.activeElement).toBe(model())
})
