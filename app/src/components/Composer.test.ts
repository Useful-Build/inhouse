// @vitest-environment jsdom
// Today's opening composer over the app's real store and the demo's real agent: when it opens and takes focus. Ways it
// could break, written first:
//  - a focus request handled while another composer was mounted replays when Today opens, so Today arrives open and focused;
//  - a request made while this composer is mounted doesn't focus the field, or a second one doesn't;
//  - a store reset to 0 focuses the field;
//  - a card already attached at mount takes focus on arrival;
//  - typed words close the box (or spaces alone open it);
//  - a card restored without its words ('' until they load) takes focus when they arrive, or lets a send out bare;
//  - a press on a file's remove in the open box lets the field blur (Safari, which won't focus the button, then closes
//    the empty box and takes the row away before the click);
//  - a first message that takes minutes to write asks for its session once, so the session is gone by Send (it waits
//    60 s); or it asks on every key, on an emptied field, or while nobody types; or a started chat, whose session waits
//    15 minutes, asks again and again.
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

const { agent, demo } = await import('../agent')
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

const render = (flex: { about?: string | null; quote?: string | null }) => root!.render(createElement(TooltipProvider, null,
  createElement(Composer, { variant: 'today', showToolsLabel: true, docked: true, flex })))
async function mount(flex: { about?: string | null; quote?: string | null } = {}) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => render(flex))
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

  test('a card restored without its words holds Send, and its words arriving do not focus the field', async () => {
    act(() => useUi.setState({ todayDraft: 'What should I do about it?' }))
    await mount({ about: '', quote: '' })
    const send = () => host.querySelector<HTMLButtonElement>('[data-composer-send]')!
    await vi.waitFor(() => expect(host.querySelector('[data-composer-model]')).not.toBeNull())
    expect(send().disabled).toBe(true)
    await act(async () => render({ about: 'Trail Shell Jacket (M, Olive) is oversold by 5', quote: '14 open orders.' }))
    expect(host.querySelector('[data-composer-about]')?.textContent).toContain('Trail Shell Jacket')
    expect(document.activeElement).not.toBe(field())
    expect(send().disabled).toBe(false)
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

describe('the open box', () => {
  test('clearing a long draft while focused shrinks the box back to its open height', async () => {
    await mount()
    const f = field()
    act(() => f.focus())
    expect(box().getAttribute('data-composer-flex')).toBe('open')
    const openHeight = box().style.height
    // jsdom has no layout or CSS transitions: emulate the field's scroll height and the old height a height transition
    // still holds while the field is measured, so the shrink only reads true when measurement has no transition.
    let heldHeight = 44
    Object.defineProperty(f, 'scrollHeight', {
      configurable: true,
      get: () => {
        const content = f.value === '' ? 0 : f.value.split('\n').length * 22 + 8
        const boxHeight = f.style.transition === 'none' ? Number.parseFloat(f.style.height) || 0 : heldHeight
        return Math.max(boxHeight, content)
      },
    })
    const setValue = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(f, value)
        f.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    await setValue(Array.from({ length: 12 }, (_, i) => `Line ${i + 1}`).join('\n'))
    expect(Number.parseFloat(box().style.height)).toBeGreaterThan(Number.parseFloat(openHeight))
    heldHeight = Number.parseFloat(f.style.height)
    expect(heldHeight).toBeGreaterThan(44)
    await setValue('')
    expect(document.activeElement).toBe(f)
    expect(box().style.height).toBe(openHeight)
  })

  test("a press on a file's remove keeps the field's focus, and the click still removes it", async () => {
    act(() => useUi.setState({ atts: [{ name: 'orders.csv', meta: '1 KB', icon: 'table_view' }] }))
    await mount()
    act(() => field().focus())
    expect(box().getAttribute('data-composer-flex')).toBe('open')
    const remove = box().querySelector<HTMLButtonElement>('button[aria-label="Remove orders.csv"]')!
    expect(remove.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))).toBe(false)
    await act(async () => { remove.click() })
    expect(useUi.getState().atts).toEqual([])
    expect(document.activeElement).toBe(field())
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

describe('the session asked for ahead while a message is written', () => {
  const SECOND = 1_000
  let now = 1_800_000_000_000
  let began = 0
  let asked: number[] = []
  const at = () => asked.map(t => (t - began) / SECOND)
  beforeEach(() => {
    // Past every earlier ask: prestart.ts remembers them between tests.
    now += 3_600_000
    began = now
    asked = []
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    // The demo client has none.
    Object.assign(agent, { prepareChat: () => { asked.push(now); return true } })
  })
  afterEach(() => { Object.assign(agent, { prepareChat: undefined }) })

  const setField = (v: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), v)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
  /** One key a second, `seconds` of them, after what's in the field. */
  const type = (seconds: number) => { for (let i = 0; i < seconds; i++) { setField(`${field().value}x`); now += SECOND } }
  async function mountChat() {
    host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Composer, { variant: 'chat', showToolsLabel: true }))))
  }

  test("five minutes of typing on Today asks every 35 s, so the new chat's 60 s session never runs out", async () => {
    await mount()
    expect(at()).toEqual([])
    type(300)
    expect(at()).toEqual([0, 35, 70, 105, 140, 175, 210, 245, 280])
  })

  test('a first key on Today before the models are read asks once they arrive, with no further key', async () => {
    const full = agent.read()
    // One object each: the screen's reads must not change between renders.
    const unread = { ...full, models: [] }
    let models = false
    const listeners = new Set<() => void>()
    const subscribe = agent.subscribe.bind(agent)
    vi.spyOn(agent, 'read').mockImplementation(() => (models ? full : unread))
    vi.spyOn(agent, 'subscribe').mockImplementation(l => {
      listeners.add(l)
      const off = subscribe(l)
      return () => { listeners.delete(l); off() }
    })
    await mount()
    type(1)
    expect(at()).toEqual([])
    models = true
    await act(async () => { for (const l of [...listeners]) l() })
    expect(at()).toEqual([1])
  })

  test('a new task asks on open and every 35 s of typing', async () => {
    act(() => useUi.setState({ page: 'chats', fresh: true, chatDraft: '' }))
    await mountChat()
    expect(at()).toEqual([0])
    type(100)
    expect(at()).toEqual([0, 35, 70])
  })

  test('nothing is asked while nobody types, nor by emptying the field; the next key asks', async () => {
    await mount()
    type(5)
    now += 300 * SECOND
    expect(at()).toEqual([0])
    setField('')
    expect(at()).toEqual([0])
    type(1)
    expect(at()).toEqual([0, 305])
  })

  test("a started chat's session waits 15 minutes: typing in it asks once", async () => {
    act(() => useUi.setState({ page: 'chats', fresh: false, chatId: agent.read().chat.chats[0]!.id, chatDraft: '' }))
    await mountChat()
    type(100)
    expect(at()).toEqual([0])
  })
})
