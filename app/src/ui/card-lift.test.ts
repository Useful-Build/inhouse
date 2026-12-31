// @vitest-environment jsdom
// A card that lifts under the pointer. Way it can fail: the element that takes the hover is the one that moves, so a
// pointer resting at its edge loses it, the card drops back under the pointer, and it shakes.
import { act, createElement, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AddButton, PluginCard } from '../screens/plugin-card'
import { TryAsking } from './detail'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement | null = null
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove() })

const draw = (node: ReactElement) => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root!.render(createElement(TooltipProvider, null, node)))
}

function expectStillTarget(hover: HTMLElement, group: string) {
  expect(hover.classList).toContain(group)
  expect(hover.className).not.toContain('translate')
  const face = hover.querySelector(':scope > [data-card-face]')!
  expect(face.classList).toContain(`group-hover/${group.split('/')[1]}:-translate-y-0.5`)
  // A bare `hover:` on the lifted layer would be the same shake again.
  expect([...face.classList].filter(c => c.startsWith('hover:'))).toEqual([])
}

test('a plugin card lifts a layer inside the box that takes the hover', () => {
  draw(createElement(PluginCard, { tile: null, name: 'Gorgias', onOpen: () => {}, cardHooks: { 'data-tool-row': true } }))
  expectStillTarget(host!.querySelector<HTMLElement>('[data-tool-row]')!, 'group/card')
})

// jsdom lays nothing out, so this pins the classes: the face lifts 2px, and its cover reaches 2px further down then.
test("a lifted plugin card's covers reach the still box's bottom, and only while it's lifted", () => {
  const end = createElement(AddButton, { cover: true, label: 'Add Gorgias', tip: false })
  draw(createElement(PluginCard, { tile: null, name: 'Gorgias', onOpen: () => {}, end }))
  const covers = [host!.querySelector('[data-card-open]')!, host!.querySelector('[aria-label="Add Gorgias"]')!]
  for (const cover of covers) {
    expect(cover.classList).toContain('motion-safe:group-hover/card:after:-bottom-0.5')
    expect(cover.classList).toContain('motion-safe:group-has-aria-expanded/card:after:-bottom-0.5')
    expect(cover.classList).not.toContain('after:-bottom-0.5')
  }
})

// A scale would make the button the box its cover is measured from, so mid-press the card body would no longer be it.
test('the "+" that covers its card never scales when pressed; one beside a card that opens does', () => {
  for (const cover of [true, false]) {
    draw(createElement(AddButton, { cover, label: 'Add Gorgias', tip: false }))
    expect(host!.querySelector('[aria-label="Add Gorgias"]')!.classList.contains('active:scale-97')).toBe(!cover)
    act(() => root!.unmount()); root = null; host!.remove()
  }
})

test('a Try asking card lifts a layer inside its button', () => {
  draw(createElement(TryAsking, { questions: ['What sold today?'], onAsk: () => {} }))
  expectStillTarget(host!.querySelector<HTMLElement>('[data-try-asking]')!, 'group/ask')
})
