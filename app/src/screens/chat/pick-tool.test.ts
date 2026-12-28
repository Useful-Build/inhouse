// @vitest-environment jsdom
// A pick card's tool (pick-tool.tsx). Ways it could break, written first:
//  - a fix card for a tool connected by address (keyed `mcp:<slug>`) asks for a logo file named by that key, which
//    doesn't exist, and draws a broken image;
//  - a custom connection with no known logo draws an image at all, rather than its initials;
//  - a lead's or a tool-to-connect's vendor key loses its logo;
//  - a built-in tool that is paused and whose login also lapsed reads Resume, where the ideas say Reconnect;
//  - a lead that joins two tools shows one logo, or a one-tool lead shows two.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ToolDetail } from '../../agent/types'
import type { Deal } from '../../state/new-task-ideas'
import { PickLogo, PickLogos, pausedOf } from './pick-tool'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

/** A tool connected by address, as the product lists it; `logo` is the vendor logo its address earned. */
const byAddress = (key: string, name: string, logo?: string): ToolDetail => ({
  name, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', accountId: key,
  connection: { id: key, state: 'live', path: 'signin', trusted: true, changed: 0, ...(logo ? { logo } : {}) },
} as ToolDetail)
const draw = (tool: string, details: Record<string, ToolDetail>) => act(() => root.render(createElement(PickLogo, { tool, details })))
const images = () => [...host.querySelectorAll('img')].map(i => i.getAttribute('src'))

test("a tool connected by address draws its vendor's logo, never a file named by its mcp key", () => {
  draw('mcp:payments', { 'mcp:payments': byAddress('mcp:payments', 'Stripe', 'stripe') })
  expect(images()).toEqual(['/logos/stripe.svg'])
})

test('a custom connection with no known logo or icon draws its initials and no image', () => {
  draw('mcp:desk', { 'mcp:desk': byAddress('mcp:desk', 'Acme Desk') })
  expect(images()).toEqual([])
  expect(host.textContent).toBe('AD')
})

test("a vendor key no tool lists yet (a lead's tool, a tool to connect) keeps its own logo", () => {
  draw('klaviyo', {})
  expect(images()).toEqual(['/logos/klaviyo.svg'])
})

test("a fix card's tool reads Resume only when the ideas say it is paused; any other tool by its state", () => {
  const lapsed: Deal = { from: 'unreadable', fix: { tool: 'shopify', name: 'Shopify', paused: false, fact: 'The login expired on Dec 12.' } }
  expect(pausedOf(lapsed, 'shopify', 'paused'), 'paused and its login lapsed: Reconnect').toBe(false)
  const paused: Deal = { from: 'unreadable', fix: { tool: 'mcp:email', name: 'Klaviyo', paused: true, fact: 'An Admin paused it in Connectors.' } }
  expect(pausedOf(paused, 'mcp:email', 'disconnected')).toBe(true)
  expect(pausedOf({ from: 'no-tools' }, 'shopify', 'paused')).toBe(true)
  expect(pausedOf({ from: 'no-tools' }, 'shopify', 'disconnected')).toBe(false)
})

test('a lead that joins two tools shows both logos, the second tucked under the first; a one-tool lead shows one', () => {
  act(() => root.render(createElement(PickLogos, { card: { tool: 'gorgias', also: 'loopreturns' }, details: {} })))
  expect(images()).toEqual(['/logos/gorgias.svg', '/logos/loopreturns.svg'])
  const tiles = host.querySelector('[data-pick-logos]')!.children
  expect(tiles[1]!.className).toContain('ring-card')
  act(() => root.render(createElement(PickLogos, { card: { tool: 'gorgias' }, details: {} })))
  expect(images()).toEqual(['/logos/gorgias.svg'])
  act(() => root.render(createElement(PickLogos, { card: { tool: null }, details: {} })))
  expect(host.innerHTML).toBe('')
})
