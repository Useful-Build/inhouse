// @vitest-environment jsdom
// The mode picker's switch. Ways it could break, written first:
//  - a mode an Admin turned off is still offered, or leaves a hole in the track;
//  - with one mode left, the button still opens a menu with nothing to pick, or "Pick another model" opens one and the box
//    then believes a menu is open for good;
//  - a key picks nothing, picks past an end, or wraps round to the other end; Enter or Escape leaves it open;
//  - a screen reader hears no line, or every mode's line;
//  - a drag picks the wrong word, picks nothing on the way, or a press the browser takes back picks one;
//  - glass stays, or frames keep running, once the pill has landed; opening the menu draws;
//  - with less motion on, the pill still slides or turns to glass.
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
let lessMotion = false
vi.stubGlobal('matchMedia', (query: string) => ({
  get matches() { return lessMotion && query.includes('prefers-reduced-motion') },
  media: query, addEventListener: () => {}, removeEventListener: () => {},
}))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
vi.stubGlobal('Path2D', class { roundRect() {} })
Element.prototype.scrollIntoView = () => {}
Element.prototype.setPointerCapture = () => {}

// jsdom draws nothing: this stands in for a canvas and counts the pictures put on it.
let drawn = 0
const gradient = { addColorStop: () => {} }
HTMLCanvasElement.prototype.getContext = (() => new Proxy({}, {
  get: (_, name) => name === 'createLinearGradient' ? () => gradient : name === 'drawImage' ? () => { drawn++ } : () => {},
  set: () => true,
})) as unknown as HTMLCanvasElement['getContext']

const { agent, demo } = await import('../agent')
const { useUi } = await import('../state/store')
const { Composer } = await import('./Composer')
const { ModePicker } = await import('./ModePicker')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot>
let host: HTMLDivElement
const picks: string[] = []
beforeEach(() => {
  store.clear(); demo!.reset(); picks.length = 0; drawn = 0; lessMotion = false
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks() })

const MODES = ([['fable', 'Expert', 'Hard problems.'], ['opus', 'Smart', 'Best for everyday work.'], ['sonnet', 'Fast', 'Quick questions.']] as const)
  .map(([id, label, sub]) => ({ id, label, sub, model: 'Opus 5.6', effort: 'medium' as const, on: true }))

/** The picker as the message box holds it, its menu open on Smart. */
function Held({ modes }: { modes: typeof MODES }) {
  const [sel, setSel] = useState('opus')
  const [open, setOpen] = useState(true)
  return createElement(ModePicker, { modes, sel, open, onOpenChange: setOpen, menu: {}, onPick: (id: string) => { picks.push(id); setSel(id) } })
}
const show = (modes = MODES) => { vi.useFakeTimers(); act(() => root.render(createElement(Held, { modes }))) }

const menu = () => document.querySelector('[role="dialog"][aria-label="Model"]')
const words = () => [...document.querySelectorAll<HTMLElement>('[data-mode-switch] [role="radio"]')]
const checked = () => words().filter(w => w.getAttribute('aria-checked') === 'true').map(w => w.textContent)
const line = (w: HTMLElement) => document.getElementById(w.getAttribute('aria-describedby')!)!
const press = (key: string) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
const pill = () => document.querySelector<HTMLElement>('[data-mode-pill]')!
const glass = () => document.querySelector<HTMLElement>('[data-mode-glass]')!
const settle = () => act(() => { vi.runAllTimers() })
const frames = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

/** A pointer on the track, which is 78px a word from 3px in. */
const at = { Fast: 42, Smart: 120, Expert: 198 }
function pointer(type: string, x: number) {
  const track = document.querySelector<HTMLElement>('[data-mode-switch]')!
  track.getBoundingClientRect = () => new DOMRect(0, 0, words().length * 78 + 6, 34)
  act(() => { track.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: 17, button: 0, pointerId: 1 })) })
}

describe('what it offers', () => {
  test('the modes stand Fast, Smart, Expert with the picked one checked, focused and its line alone to hear', () => {
    show()
    expect(words().map(w => w.textContent)).toEqual(['Fast', 'Smart', 'Expert'])
    expect(checked()).toEqual(['Smart'])
    expect(document.activeElement?.textContent).toBe('Smart')
    expect(words().map(w => [line(w).textContent, line(w).getAttribute('aria-hidden')])).toEqual([
      ['Quick questions.', 'true'], ['Best for everyday work.', null], ['Hard problems.', 'true'],
    ])
  })

  test('with a mode off the track holds the others side by side, and the last one is still the end', () => {
    show(MODES.filter(m => m.label !== 'Expert'))
    expect(words().map(w => w.textContent)).toEqual(['Fast', 'Smart'])
    press('End')
    expect(checked()).toEqual(['Smart'])
    pointer('pointerdown', at.Fast); pointer('pointerup', at.Fast)
    expect(checked()).toEqual(['Fast'])
  })

  test('with one mode left its name stands alone: no button and no menu', () => {
    show(MODES.filter(m => m.label === 'Smart'))
    expect(host.querySelector('button')).toBeNull()
    expect(menu()).toBeNull()
    expect(host.textContent).toBe('Model: Smart')
  })
})

describe('keys', () => {
  test('the arrows, Home and End pick at once, move focus with the pick and stop at the ends', () => {
    show()
    const after = (key: string) => { press(key); expect(document.activeElement?.textContent).toBe(checked()[0]); return checked()[0] }
    expect(['ArrowRight', 'ArrowRight', 'ArrowLeft', 'Home', 'ArrowLeft', 'End', 'ArrowUp', 'ArrowDown'].map(after))
      .toEqual(['Expert', 'Expert', 'Smart', 'Fast', 'Fast', 'Expert', 'Smart', 'Expert'])
    expect(menu()).not.toBeNull()
  })

  test.each(['Enter', 'Escape'])('%s closes it and keeps the pick', key => {
    show()
    press('ArrowLeft'); press(key); settle()
    expect(menu()).toBeNull()
    expect(host.querySelector('button')!.getAttribute('aria-label')).toBe('Model: Fast')
    expect(document.activeElement).toBe(host.querySelector('button'))
  })
})

describe('the pointer', () => {
  test('a press on a word picks it and the menu stays open', () => {
    show()
    pointer('pointerdown', at.Expert); pointer('pointerup', at.Expert)
    expect(picks).toEqual(['fable'])
    expect(menu()).not.toBeNull()
  })

  test('dragging the pill picks each word as it gets there and lands on the last one', () => {
    show()
    pointer('pointerdown', at.Smart)
    for (let x = at.Smart; x >= at.Fast; x -= 6) { frames(16); pointer('pointermove', x) }
    expect(picks).toEqual(['sonnet'])
    for (let x = at.Fast; x <= at.Expert + 60; x += 6) { frames(16); pointer('pointermove', x) }
    frames(200)
    pointer('pointerup', at.Expert + 60); settle()
    expect(picks).toEqual(['sonnet', 'opus', 'fable'])
    expect(pill().style.transform).toBe('translateX(156px)')
  })

  test('a key pressed while the pill is held wins: letting go leaves the pill on the picked word', () => {
    show()
    pointer('pointerdown', at.Smart); frames(100)
    press('ArrowRight'); frames(100)
    pointer('pointerup', at.Smart); settle()
    expect(checked()).toEqual(['Expert'])
    expect(picks).toEqual(['fable'])
    expect(pill().style.transform).toBe('translateX(156px)')
  })

  test('a mode turned off in the middle of a drag ends the drag, its grabbing cursor too', () => {
    show()
    pointer('pointerdown', at.Smart); pointer('pointermove', at.Smart - 20)
    const track = document.querySelector('[data-mode-switch]')!
    expect(track.hasAttribute('data-dragging')).toBe(true)
    act(() => root.render(createElement(Held, { modes: MODES.filter(m => m.label !== 'Expert') })))
    expect(track.hasAttribute('data-dragging')).toBe(false)
  })

  test('a press the browser takes back picks nothing', () => {
    show()
    pointer('pointerdown', at.Expert); pointer('pointercancel', at.Expert); settle()
    expect(picks).toEqual([])
    expect(checked()).toEqual(['Smart'])
  })
})

describe('the glass', () => {
  test('nothing draws until the pill moves; it clears on the way, and is plain and still once it lands', () => {
    show(); settle()
    expect(drawn).toBe(0)
    expect(pill().style.transform).toBe('translateX(78px)')
    press('End'); frames(80)
    expect(drawn).toBeGreaterThan(0)
    expect(Number(glass().style.opacity)).toBeGreaterThan(.5)
    expect(Number(pill().style.opacity)).toBeLessThan(1)
    settle()
    expect([pill().style.transform, pill().style.opacity, glass().style.opacity]).toEqual(['translateX(156px)', '1', '0'])
    expect(glass().hidden).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  test('a held pill lifts to glass before it moves, and lets go to plain with no pick', () => {
    show(); settle()
    pointer('pointerdown', at.Smart); frames(150)
    expect(Number(glass().style.opacity)).toBe(1)
    pointer('pointerup', at.Smart); settle()
    expect(glass().style.opacity).toBe('0')
    expect(picks).toEqual([])
  })

  test('with less motion on, the pill is at the picked word at once, by key or by drag, and never glass', () => {
    lessMotion = true
    show()
    press('End')
    expect(pill().style.transform).toBe('translateX(156px)')
    pointer('pointerdown', at.Expert); pointer('pointermove', at.Expert - 10); pointer('pointermove', at.Smart - 10)
    expect(pill().style.transform).toBe('translateX(78px)')
    pointer('pointerup', at.Smart - 10)
    expect(picks).toEqual(['fable', 'opus'])
    expect([drawn, glass().style.opacity, pill().style.opacity]).toEqual([0, '0', '1'])
  })
})

describe('in the message box', () => {
  async function box(labels: readonly string[]) {
    const base = agent.read()
    const data = { ...base, models: base.models.filter(m => labels.includes(m.label)) }
    vi.spyOn(agent, 'read').mockImplementation(() => data)
    useUi.setState({ page: 'chats', phone: false, fresh: true, chatDraft: '', atts: [], chatId: null, modelSel: null })
    await act(async () => root.render(createElement(TooltipProvider, null, createElement(Composer, { variant: 'chat', showToolsLabel: true }))))
  }

  test('"Pick another model" opens the picker', async () => {
    await box(['Expert', 'Smart', 'Fast'])
    expect(menu()).toBeNull()
    act(() => useUi.getState().openModelMenu())
    expect(menu()).not.toBeNull()
  })

  test('"Pick another model" with one mode left puts the caret in the field and opens nothing', async () => {
    await box(['Smart'])
    act(() => { (document.activeElement as HTMLElement).blur() })
    act(() => useUi.getState().openModelMenu())
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('textarea'))
  })
})
