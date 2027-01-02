// @vitest-environment jsdom
// The low stock card's line on Today, over the demo's real agent. Ways it could break, written first: the card has no line, or
// one with something to press; another card has one; too few days, or days that don't read, leave an empty frame; a chart
// that can't be drawn takes the card with it; a fix that went through shows the line over what it came to.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { Problem } from '../../agent'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { agent, demo } = await import('../../agent')
const { scenesReady } = await import('../../agent/mock-data')
const { useUi } = await import('../../state/store')
const { Today } = await import('../Today')
const { CardRoom } = await import('./StockChart')
const { TooltipProvider } = await import('@/components/ui/tooltip')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await Promise.all([import('./StockLine'), import('../../charts'), import('./FixCard'), scenesReady])

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

// jsdom lays nothing out: the chart's box, as wide as the card's text and as tall as its room.
const SIZES = { clientWidth: 354, clientHeight: 54 }
const real = Object.keys(SIZES).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)!] as const)
beforeAll(() => { for (const [k, size] of Object.entries(SIZES)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => size }) })
afterAll(() => { for (const [k, was] of real) Object.defineProperty(Element.prototype, k, was) })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { demo!.reset(); act(() => demo!.setDemo({ scenario: 'Busy morning' })); host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

const render = async (el: Parameters<typeof root.render>[0]) => {
  await act(async () => { root.render(el) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve)) })
}
const runout = (): Problem => agent.read().problems.find(p => p.id === 'runout')!

test('the demo\'s low stock card draws its days, told in a sentence, with nothing to press; no other card does', async () => {
  act(() => useUi.setState({ page: 'today', phone: false, todayDraft: '', todayAbout: null, chatId: null }))
  await render(createElement(TooltipProvider, null, createElement(Today)))
  const charts = [...host.querySelectorAll<HTMLElement>('[data-card-chart]')]
  expect(charts.map(c => c.closest<HTMLElement>('[data-finding]')?.dataset.finding)).toEqual(['runout'])
  expect(charts[0]!.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Stock fell from 38 to 12 since Nov 8 and reaches zero on Nov 20.')
  expect([...charts[0]!.querySelectorAll('text')].map(t => t.textContent)).toEqual(['12 left today', 'Nov 8', 'Nov 16', 'Nov 20'])
  expect(charts[0]!.querySelectorAll('button, a, [tabindex]')).toHaveLength(0)
})

test('without days, or with days that make no line, the card keeps its spare room and no frame', async () => {
  const p = runout()
  const { stockDays, ...none } = p
  for (const card of [none, { ...p, stockDays: [] }, { ...p, stockDays: [...stockDays!].reverse() }]) {
    await render(createElement(CardRoom, { p: card }))
    expect(host.innerHTML).toBe('<div data-card-room="true" class="min-h-2 flex-1"></div>')
  }
})

test('a chart that can\'t be drawn leaves the card as it is without one', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  const p = runout()
  await render(createElement(CardRoom, { p: { ...p, stockDays: p.stockDays!.map(d => ({ ...d, left: NaN })) } }))
  expect(host.innerHTML).toBe('<div data-card-room="true" class="min-h-2 flex-1"></div>')
  expect(said).toHaveBeenCalledWith("Inhouse: could not draw a card's chart.", expect.any(Error))
})
