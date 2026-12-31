// @vitest-environment jsdom
// Day one's store step, rendered over the app's real store and the demo's real agent. The demo never leaves the store
// unconnected on day one (First day has it being connected), so a browser can't reach this step; it's held here. Ways it
// could break, written first:
//  - someone who may connect tools gets no Connect, or a Connect that goes somewhere other than the store's Tools page;
//  - someone who may not gets a button anyway, or no line saying who can.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { SetupStep } from '../state/today'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})

const { demo } = await import('../agent')
const { useUi } = await import('../state/store')
const { First } = await import('./today/scenes/First')
const { Checklist } = await import('./today/NoCards')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const STEPS: SetupStep[] = [
  { key: 'store', title: 'Connect your store', text: 'Connect Shopify in Plugins > Connectors. There is nothing to install.', state: 'todo', note: null, optional: false },
  { key: 'check', title: 'First check of your store', text: 'Your Inhouse agent reads orders, stock and refunds, then lists what needs you.', state: 'todo', note: 'After Shopify', optional: false },
]

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
const render = async (connects: boolean) => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(Checklist, { steps: STEPS, connects, onHide: () => undefined })))
}
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); document.body.innerHTML = '' })
beforeEach(() => { store.clear(); demo!.reset(); useUi.setState({ page: 'today', appKey: '' }) })

const button = (name: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === name) ?? null
const storeStep = () => document.body.querySelector('[data-setup-step="store"]')!

describe("day one's store step", () => {
  test('whoever may connect tools gets Connect Shopify, and it opens the Shopify page on Tools', async () => {
    await render(true)
    expect(storeStep().querySelector('[data-setup-note]')).toBeNull()
    await act(async () => { button('Connect Shopify')!.click() })
    expect(useUi.getState()).toMatchObject({ page: 'app', appKey: 'shopify' })
  })

  test('anyone else gets no button, and a line saying an admin connects it', async () => {
    await render(false)
    expect(storeStep().querySelector('button')).toBeNull()
    expect(storeStep().querySelector('[data-setup-note]')?.textContent).toBe('Ask Sam to connect Shopify.')
    await act(async () => root!.render(createElement(First, {
      steps: STEPS, connects: false, storeName: 'Shopify', nextLabel: '', setupHidden: false,
      onHideSetup: vi.fn(), onShowSetup: vi.fn(), onAsk: vi.fn(),
    })))
    expect(storeStep().querySelector('[data-setup-note]')?.textContent).toBe('Ask Sam to connect Shopify.')
  })
})
