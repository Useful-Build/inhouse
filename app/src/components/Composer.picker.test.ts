// @vitest-environment jsdom
// The product's "+" on the composer. Ways it could break, written first:
//  - with files the only choice, a press opens a menu of one item, or says it will, instead of the file picker;
//  - a press takes focus from the field, so an open empty box closes behind the picker;
//  - the menu doesn't come back when there is a second choice: on a phone, or with a record to attach;
//  - a press while dictating opens the picker and leaves the recording running, instead of cancelling it;
//  - a window widened with the phone's menu open leaves the box believing a menu is still open, so Escape does nothing,
//    or the menu opens by itself once the window is narrow again;
//  - code that hands focus to "+" looks for its old name and finds nothing.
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
Element.prototype.scrollIntoView = () => {}

// The product build has no demo controls; its agent is the sample one here.
vi.mock('../agent', async original => ({ ...await original<typeof import('../agent')>(), demo: null }))
// Dictation as it is, until a test says it's recording.
const dictation = vi.hoisted(() => ({ cancel: null as (() => void) | null }))
vi.mock('./use-dictation', async original => {
  const real = await original<typeof import('./use-dictation')>()
  return { useDictation: (host: Parameters<typeof real.useDictation>[0]) => {
    const idle = real.useDictation(host)
    return dictation.cancel ? { ...idle, control: { cancel: dictation.cancel }, view: { ...idle.view, phase: 'recording' } } : idle
  } }
})
const { agent } = await import('../agent')
const { useUi } = await import('../state/store')
const { focusAttach } = await import('../lib/focus-field')
const { Composer } = await import('./Composer')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot>
let host: HTMLDivElement
async function mount({ phone = false, example = false } = {}) {
  const base = agent.read()
  const data = example ? base : { ...base, tools: { ...base.tools, attachExamples: undefined } }
  vi.spyOn(agent, 'read').mockImplementation(() => data)
  useUi.setState({ page: 'today', phone, todayDraft: '', todayAbout: null, atts: [], composerFocus: 0, chatId: null, modelSel: null })
  await act(async () => root.render(createElement(TooltipProvider, null,
    createElement(Composer, { variant: 'today', showToolsLabel: true, docked: true, flex: {} }))))
}
beforeEach(() => { store.clear(); host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); dictation.cancel = null; vi.restoreAllMocks() })

const plus = () => host.querySelector<HTMLButtonElement>('[data-composer-attach]')!
const field = () => host.querySelector<HTMLTextAreaElement>('textarea')!
const box = () => host.querySelector<HTMLElement>('[data-composer]')!
const menu = () => document.querySelector('[role="menu"]')
const key = (el: Element, name: string) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) })

test('with files the only choice, one press opens the file picker, with no menu, and the field keeps focus', async () => {
  await mount()
  const picked = vi.spyOn(host.querySelector<HTMLInputElement>('input[type=file]')!, 'click')
  expect(plus().getAttribute('aria-label')).toBe('Upload files')
  expect(plus().hasAttribute('aria-haspopup')).toBe(false)
  expect(plus().hasAttribute('aria-expanded')).toBe(false)
  act(() => field().focus())
  expect(plus().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))).toBe(false)
  act(() => plus().click())
  expect(picked).toHaveBeenCalledTimes(1)
  expect(menu()).toBeNull()
  expect(document.activeElement).toBe(field())
})

test('while dictating, a press cancels the dictation and opens no file picker', async () => {
  const cancel = vi.fn()
  dictation.cancel = cancel
  await mount()
  const picked = vi.spyOn(host.querySelector<HTMLInputElement>('input[type=file]')!, 'click')
  expect(plus().getAttribute('aria-label')).toBe('Cancel dictation')
  act(() => plus().click())
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(picked).not.toHaveBeenCalled()
  expect(menu()).toBeNull()
})

test.each([
  ['on a phone', { phone: true }, 'Attach, tools and model'],
  ['with a record to attach', { example: true }, 'Attach'],
])('%s, "+" keeps its menu', async (_, how, label) => {
  await mount(how)
  const picked = vi.spyOn(host.querySelector<HTMLInputElement>('input[type=file]')!, 'click')
  expect(plus().getAttribute('aria-label')).toBe(label)
  expect(plus().getAttribute('aria-haspopup')).toBe('menu')
  key(plus(), 'Enter')
  expect(menu()?.textContent).toContain('Upload files')
  expect(picked).not.toHaveBeenCalled()
})

test("a window widened with the phone's menu open closes with Escape as usual, and narrowed again opens no menu", async () => {
  await mount({ phone: true })
  key(plus(), 'Enter')
  expect(menu()).not.toBeNull()
  act(() => useUi.setState({ phone: false }))
  expect(menu()).toBeNull()
  act(() => field().focus())
  expect(box().getAttribute('data-composer-flex')).toBe('open')
  key(field(), 'Escape')
  expect(box().getAttribute('data-composer-flex')).toBe('rest')
  act(() => useUi.setState({ phone: true }))
  expect(menu()).toBeNull()
})

test('focus handed to "+" finds it, whatever it is called', async () => {
  await mount()
  act(() => focusAttach(box()))
  expect(document.activeElement).toBe(plus())
})
