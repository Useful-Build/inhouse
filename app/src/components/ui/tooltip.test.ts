// @vitest-environment jsdom
// Every tooltip closes itself 3 seconds after it shows. Ways it could break, written first:
//  - it stays up while the pointer rests or the trigger keeps focus (Radix's own behaviour);
//  - it opens again by itself right after closing, so it flickers;
//  - a controlled tooltip (the switch's reason, a chat row, the rail) isn't told, so it stays open;
//  - the timer restarts on every render of the owner, so a busy screen keeps it up.
import { act, createElement, useState, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { TOOLTIP_SHOWN_MS, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true
// The tooltip's floating position measures its trigger; jsdom has no layout.
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

let root: ReturnType<typeof createRoot> | null = null
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.useRealTimers() })

const tip = () => document.querySelector('[role="tooltip"]')
const trigger = () => document.querySelector<HTMLButtonElement>('[data-slot="tooltip-trigger"]')!
/** The app's provider, with these timings, around `el` (its children are the third argument, as in JSX). */
const provider = (timing: Omit<ComponentProps<typeof TooltipProvider>, 'children'>, el: ReturnType<typeof createElement>) =>
  createElement(TooltipProvider, timing as ComponentProps<typeof TooltipProvider>, el)
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

function render(el: ReturnType<typeof createElement>) {
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root!.render(provider({ delayDuration: 0 }, el)))
}
const parts = (rest: object = {}) => [
  createElement(TooltipTrigger, { key: 't', ...rest }, 'Search'),
  createElement(TooltipContent, { key: 'c' }, 'Search chats'),
]

test('a tooltip opened by focus closes after 3 seconds and stays closed while focus stays', () => {
  render(createElement(Tooltip, null, ...parts()))
  act(() => trigger().focus())
  expect(tip()?.textContent).toContain('Search chats')
  pass(TOOLTIP_SHOWN_MS - 1)
  expect(tip()).not.toBeNull()
  pass(1)
  expect(tip()).toBeNull()
  expect(document.activeElement).toBe(trigger())
  pass(10 * TOOLTIP_SHOWN_MS)
  expect(tip()).toBeNull()
  // A new focus shows it again.
  act(() => { trigger().blur(); trigger().focus() })
  expect(tip()).not.toBeNull()
})

test('a controlled tooltip is told to close, and its owner re-rendering does not restart the time', () => {
  const told: boolean[] = []
  let rerender = () => {}
  function Owner() {
    const [open, setOpen] = useState(true)
    const [, setTick] = useState(0)
    rerender = () => setTick(t => t + 1)
    return createElement(Tooltip, { open, onOpenChange: (o: boolean) => { told.push(o); setOpen(o) } }, ...parts())
  }
  render(createElement(Owner))
  expect(tip()).not.toBeNull()
  pass(TOOLTIP_SHOWN_MS / 2)
  act(() => rerender())
  pass(TOOLTIP_SHOWN_MS / 2)
  expect(tip()).toBeNull()
  expect(told).toEqual([false])
})

test('after one closes itself, the next tooltip the pointer reaches still waits its open delay', () => {
  const two = createElement('div', null,
    createElement(Tooltip, { key: 'a' }, createElement(TooltipTrigger, { id: 'tip-a' }, 'Search'), createElement(TooltipContent, null, 'Search chats')),
    createElement(Tooltip, { key: 'b' }, createElement(TooltipTrigger, { id: 'tip-b' }, 'Bell'), createElement(TooltipContent, null, 'Notifications')))
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root!.render(provider({ delayDuration: 500, skipDelayDuration: 300 }, two)))
  const over = (t: string) => act(() => { document.getElementById(`tip-${t}`)!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })) })
  const leave = (t: string) => act(() => { document.getElementById(`tip-${t}`)!.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false, pointerType: 'mouse' })) })
  over('a')
  pass(500)
  expect(tip()?.textContent).toContain('Search chats')
  pass(TOOLTIP_SHOWN_MS)
  expect(tip()).toBeNull()
  // The pointer still moving over it doesn't bring it back: only a new hover does.
  over('a')
  pass(1000)
  expect(tip()).toBeNull()
  leave('a')
  // Past Radix's skip window (300 ms), a new tooltip waits the full delay again: no label flashes on the way past.
  pass(1000)
  over('b')
  expect(tip()).toBeNull()
  pass(499)
  expect(tip()).toBeNull()
  pass(1)
  expect(tip()?.textContent).toContain('Notifications')
})
