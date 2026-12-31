// @vitest-environment jsdom
// A plugin card's line in full. Ways it could break: a native `title` comes back; a line that is cut short can't be read
// from the keyboard; the line's hook is one the stylesheet gives another card, which hides its words; a line that shows whole is repeated in a tooltip; the "+" that covers its card loses its own words.
// @ts-expect-error node types are not in the app tsconfig; this test only reads the stylesheet.
import { readFileSync } from 'node:fs'
import { act, createElement } from 'react'
import type { ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AddButton, PluginCard } from './plugin-card'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }

const LINE = 'Reads tickets, replies and customer details from your help desk'
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

const draw = (props: Partial<ComponentProps<typeof PluginCard>>) =>
  act(async () => root.render(createElement(TooltipProvider, null, createElement(PluginCard, { tile: null, name: 'Gorgias', line: LINE, ...props }))))
/** jsdom lays nothing out: the line's own width is what the browser would say. */
const cutShort = () => vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('[data-plugin-line]') ? 400 : 0 })
/** What the card's one button says once the keyboard reaches it. */
const tip = async () => {
  await act(async () => { host.querySelector('button')!.focus() })
  return document.querySelector('[role="tooltip"]')?.textContent ?? null
}
const plus = createElement(AddButton, { cover: true, label: 'Connect, Gorgias', tip: 'Connect' })

test('a card that opens shows its cut line on keyboard focus, and has no native title', async () => {
  cutShort()
  await draw({ onOpen: () => {} })
  expect(host.querySelector('[title]')).toBeNull()
  expect(await tip()).toBe(LINE)
})

test('a line that shows whole has no tooltip', async () => {
  await draw({ onOpen: () => {} })
  expect(await tip()).toBeNull()
})

test('the "+" that covers its card shows the cut line, else its own words', async () => {
  await draw({ end: plus })
  expect(await tip()).toBe('Connect')
  act(() => { host.querySelector('button')!.blur() })
  cutShort()
  expect(await tip()).toBe(LINE)
})

// jsdom applies no stylesheet: an approval card's hairline has a `data-` rule of its own that takes its inner span out of the flow.
test("a warning line's hooks are no selector of the stylesheet", async () => {
  await draw({ onOpen: () => {}, warn: true, line: createElement('span', null, 'Its sign-in ended') })
  const css = readFileSync('src/index.css', 'utf8') as string
  const hooks = host.querySelector('[data-card-face] .text-warning-text')!.getAttributeNames().filter(n => n.startsWith('data-'))
  expect(hooks).not.toEqual([])
  expect(hooks.filter(h => css.includes(`[${h}`))).toEqual([])
})
