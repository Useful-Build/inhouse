// @vitest-environment jsdom
// The app's tooltip trigger, which every tooltip goes through. Ways it could break, written first:
//  - a focus the browser doesn't show (a window putting focus on its Close, a menu giving focus back) opens a tooltip;
//  - keyboard focus stops opening one;
//  - a trigger that appears under the pointer just pressed (Send turning into Stop, a folded card moving the thread)
//    opens its tooltip on the next tiny move;
//  - a pointer that has moved away from the press never opens one again.
import { act, createElement, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PRESS_SLOP_PX, Tooltip, TooltipContent, TooltipTrigger } from './tooltip'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true
// The tooltip's floating position measures its trigger; jsdom has no layout.
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

let root: ReturnType<typeof createRoot> | null = null
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.useRealTimers(); vi.restoreAllMocks() })

const tip = () => document.querySelector('[role="tooltip"]')
const trigger = () => document.querySelector<HTMLButtonElement>('[data-slot="tooltip-trigger"]')!

function render() {
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root!.render(createElement(TooltipProvider, { delayDuration: 0 } as ComponentProps<typeof TooltipProvider>,
    createElement(Tooltip, null, createElement(TooltipTrigger, null, 'Send'), createElement(TooltipContent, null, 'Send when done')))))
}
const point = (type: 'pointerdown' | 'pointermove', el: Element, x: number, y: number) =>
  act(() => { el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y })); vi.advanceTimersByTime(1) })

test('focus opens a tooltip only when the browser shows that focus (a keyboard)', () => {
  render()
  // jsdom treats every focus as visible: here the browser decides a focus that came after a click isn't.
  const matches = Element.prototype.matches
  const spy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, s: string) { return s === ':focus-visible' ? false : matches.call(this, s) })
  act(() => trigger().focus())
  expect(document.activeElement).toBe(trigger())
  expect(tip()).toBeNull()
  act(() => trigger().blur())
  spy.mockRestore()
  act(() => trigger().focus())
  expect(tip()?.textContent).toContain('Send when done')
})

test('a trigger under the spot just pressed opens only once the pointer moves away from it', () => {
  render()
  // Pressed elsewhere (the Send that turned into this trigger), then the pointer twitches over the new trigger.
  point('pointerdown', document.body, 100, 100)
  point('pointermove', trigger(), 100 + PRESS_SLOP_PX * 0.6, 100 + PRESS_SLOP_PX * 0.6)
  expect(tip()).toBeNull()
  point('pointermove', trigger(), 100, 100 - PRESS_SLOP_PX)
  expect(tip()).toBeNull()
  // Past the slop it opens, and coming back to the pressed spot doesn't hold it off again.
  point('pointermove', trigger(), 100 + PRESS_SLOP_PX + 1, 100)
  expect(tip()?.textContent).toContain('Send when done')
  point('pointermove', trigger(), 100, 100)
  expect(tip()).not.toBeNull()
})

test('a pointer that moved away from the press before reaching a trigger opens it at once', () => {
  render()
  point('pointerdown', document.body, 100, 100)
  point('pointermove', document.body, 140, 100)
  point('pointermove', trigger(), 103, 100)
  expect(tip()?.textContent).toContain('Send when done')
})
