// @vitest-environment jsdom
// Today's opening composer over the app's real store and the demo's real agent: when it opens and takes focus. Ways it
// could break, written first:
//  - a focus request handled while another composer was mounted replays when Today opens, so Today arrives open and focused;
//  - a request made while this composer is mounted doesn't focus the field, or a second one doesn't;
//  - a store reset to 0 focuses the field;
//  - a card already attached at mount takes focus on arrival;
//  - typed words close the box (or spaces alone open it).
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { demo } = await import('../agent')
const { useUi } = await import('../state/store')
const { Composer } = await import('./Composer')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
const close = () => { act(() => root?.unmount()); root = null; host?.remove() }
afterEach(() => { close(); vi.restoreAllMocks() })
beforeEach(() => {
  store.clear()
  demo!.reset()
  useUi.setState({ page: 'today', phone: false, todayDraft: '', todayAbout: null, atts: [], composerFocus: 0, chatId: null, modelSel: null })
})

async function mount(flex: { about?: string | null; quote?: string | null } = {}) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null,
    createElement(Composer, { variant: 'today', showToolsLabel: true, docked: true, flex }))))
}
const box = () => host.querySelector<HTMLElement>('[data-composer]')!
const field = () => host.querySelector<HTMLTextAreaElement>('textarea')!

describe('opening on arrival', () => {
  test('a focus request, unmount, then mount as Today: at rest and not focused', async () => {
    await mount()
    act(() => { useUi.getState().setComposerText('A question on another page', { focus: true }) })
    expect(document.activeElement).toBe(field())
    close()
    act(() => useUi.setState({ page: 'today', todayDraft: '' }))
    await mount()
    expect(box().getAttribute('data-composer-flex')).toBe('rest')
    expect(document.activeElement).not.toBe(field())
  })

  test('a store reset to 0 does not focus the field', async () => {
    act(() => useUi.setState({ composerFocus: 2 }))
    await mount()
    act(() => useUi.setState({ composerFocus: 0 }))
    expect(box().getAttribute('data-composer-flex')).toBe('rest')
    expect(document.activeElement).not.toBe(field())
  })

  test('a card already attached at mount opens the box without focusing the field', async () => {
    await mount({ about: 'A chargeback is due in 2 days', quote: 'A chargeback is due in 2 days.' })
    expect(box().getAttribute('data-composer-flex')).toBe('open')
    expect(document.activeElement).not.toBe(field())
  })

  test('draft words open the box without focusing the field; spaces alone stay at rest', async () => {
    act(() => useUi.setState({ todayDraft: 'Where is order 4821?' }))
    await mount()
    expect(box().getAttribute('data-composer-flex')).toBe('open')
    expect(document.activeElement).not.toBe(field())
    close()
    act(() => useUi.setState({ todayDraft: '  \n ' }))
    await mount()
    expect(box().getAttribute('data-composer-flex')).toBe('rest')
  })
})

describe('quiet controls at rest', () => {
  test('focus on a trigger stays at rest; field focus opens the box', async () => {
    await mount()
    const attach = host.querySelector<HTMLButtonElement>('button[aria-label="Attach"]')!
    act(() => attach.focus())
    expect(box().getAttribute('data-composer-flex')).toBe('rest')
    act(() => field().focus())
    expect(box().getAttribute('data-composer-flex')).toBe('open')
  })

  test('files at rest show as one compact chip; its remove clears them and stays at rest', async () => {
    act(() => useUi.setState({ atts: [
      { name: 'orders.csv', meta: '1 KB', icon: 'table_view' },
      { name: 'stock.csv', meta: '1 KB', icon: 'table_view' },
    ] }))
    await mount()
    expect(box().getAttribute('data-composer-flex')).toBe('rest')
    const note = host.querySelector('[data-composer-rest-note]')!
    expect(note.textContent).toContain('2 files')
    const remove = note.querySelector<HTMLButtonElement>('button[aria-label="Remove all files"]')!
    await act(async () => { remove.click() })
    expect(useUi.getState().atts).toEqual([])
    expect(host.querySelector('[data-composer-rest-note]')).toBeNull()
    expect(box().getAttribute('data-composer-flex')).toBe('rest')
  })
})

describe('focus requests while mounted', () => {
  test('a request focuses the field at its end, and so does a second one', async () => {
    await mount()
    act(() => { useUi.getState().setComposerText('First question', { focus: true }) })
    expect(document.activeElement).toBe(field())
    expect([field().selectionStart, field().selectionEnd]).toEqual(['First question'.length, 'First question'.length])
    field().blur()
    act(() => { useUi.getState().setComposerText('Second question', { focus: true }) })
    expect(document.activeElement).toBe(field())
    expect([field().selectionStart, field().selectionEnd]).toEqual(['Second question'.length, 'Second question'.length])
  })
})
