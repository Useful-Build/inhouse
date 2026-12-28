// @vitest-environment jsdom
// Handling the last card, on a day that never needed the scenes: their code arrives only now. Its own file, so nothing
// has loaded it yet. It would fail if the switch hid while the list loads, or focus fell to the top of the page.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { demo } = await import('../../agent')
const { scenesReady } = await import('../../agent/mock-data')
const { useUi } = await import('../../state/store')
const { Today } = await import('../Today')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

test('the switch stays and focus lands on the cards when the last one is handled', async () => {
  await scenesReady
  act(() => demo!.setDemo({ scenario: 'Busy morning', viewAs: 'admin' }))
  act(() => useUi.setState({ page: 'today', phone: false, todayDraft: '', todayAbout: null, chatId: null }))
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(Today))))
  // The dock of a card with a fix is its own chunk.
  await act(async () => { await import('./FixCard') })
  await act(async () => { await new Promise(resolve => setTimeout(resolve)) })
  const done = () => [...host.querySelectorAll<HTMLButtonElement>('[role=toolbar] button')].find(b => b.textContent?.endsWith('Done'))
  for (let left = 6; left > 0; left--) {
    const b = done()
    if (!b) throw new Error(`no Done with ${left} left: ${host.textContent}`)
    act(() => b.click())
  }
  const tabs = host.querySelector<HTMLElement>('[data-today-switch]')!
  expect(tabs.closest('[style*="display: none"], .invisible')).toBeNull()
  expect(document.activeElement).toBe(host.querySelector('[data-today-view]'))
  await act(async () => { await import('./scenes/Body') })
  expect(host.querySelector('[data-scene=handled]')).not.toBeNull()
  act(() => root.unmount())
  host.remove()
})
