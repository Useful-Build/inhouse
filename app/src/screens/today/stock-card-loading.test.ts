// @vitest-environment jsdom
// The low stock card before its line's code is in. Ways it could break, written first: the card has no room for the line until
// then, so it jumps and its detail is fitted to the wrong size; the room is another element after, so what watches its size
// watches nothing; code that won't load leaves an empty frame, or takes the card with it.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

type Code = typeof import('./StockLine')

// jsdom lays nothing out: the line's box, as wide as the card's text and as tall as its room.
const SIZES = { clientWidth: 354, clientHeight: 54 }
const was = Object.keys(SIZES).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)!] as const)
beforeAll(() => { for (const [k, size] of Object.entries(SIZES)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => size }) })
afterAll(() => { for (const [k, d] of was) Object.defineProperty(Element.prototype, k, d) })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.doUnmock('./StockLine'); vi.restoreAllMocks() })

/** The card's room, drawn with its line's code still on the way: `end` brings it in, or fails it. */
async function waiting() {
  let code!: { resolve: (m: Code) => void; reject: (e: Error) => void }
  const loading = new Promise<Code>((resolve, reject) => { code = { resolve, reject } })
  vi.resetModules()
  vi.doMock('./StockLine', () => loading)
  // Loaded afresh, since a page that had the code once keeps it.
  const [{ agent, demo }, { scenesReady }, { CardRoom }] = await Promise.all([import('../../agent'), import('../../agent/mock-data'), import('./StockChart')])
  await scenesReady
  const real = await vi.importActual<Code>('./StockLine')
  act(() => demo!.setDemo({ scenario: 'Busy morning' }))
  const p = agent.read().problems.find(x => x.id === 'runout')!
  await act(async () => { root.render(createElement(CardRoom, { p })) })
  return { room: host.firstElementChild!, end: (settle: (c: typeof code, real: Code) => void) => act(async () => { settle(code, real); await vi.dynamicImportSettled() }) }
}

test('the card holds the line\'s room before its code is in, and the line comes into that same room', async () => {
  const { room, end } = await waiting()
  const box = room.querySelector('[data-card-chart]')!
  expect(box.childElementCount).toBe(0)
  const before = [room.className, box.className]
  await end((c, real) => c.resolve(real))
  expect(host.querySelector('[data-card-chart]')).toBe(box)
  expect(box.querySelector('svg')!.getAttribute('aria-label')).toBe('Stock fell from 38 to 12 since Nov 8 and reaches zero on Nov 20.')
  expect([room.className, box.className]).toEqual(before)
})

test('code that won\'t load gives the room back: the card is the one without a line', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { end } = await waiting()
  await end(c => c.reject(new Error('offline')))
  expect(host.innerHTML).toBe('<div data-card-room="true" class="min-h-2 flex-1"></div>')
  expect(said).toHaveBeenCalledWith("Inhouse: could not load a card's chart.", expect.any(Error))
})
