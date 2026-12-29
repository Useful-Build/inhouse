// @vitest-environment jsdom
// Closing Today's composer by pressing something else on the page. It would fail if the box closed on the press while the
// cards waited for the release, so they overshoot and drift back, or if either closed under the pointer.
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

test('a press elsewhere closes the composer and lowers the cards together, once it is released', async () => {
  await scenesReady
  act(() => demo!.setDemo({ scenario: 'Busy morning', viewAs: 'admin' }))
  act(() => useUi.setState({ page: 'today', phone: false, todayDraft: '', todayAbout: null, chatId: null }))
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(Today))))
  const q = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector<T>(sel)!
  const seen = () => [q('[data-composer]').dataset.composerFlex, q('[data-today-lift]').classList.contains('today-lift-ring')]
  const pointer = (type: string) => act(async () => { q('[data-today-date]').dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 })) })

  await act(async () => q('textarea').focus())
  expect(seen()).toEqual(['open', true])
  await pointer('pointerdown')
  await act(async () => q('textarea').blur())
  expect(seen()).toEqual(['open', true])
  await pointer('pointerup')
  await act(async () => { await new Promise(resolve => setTimeout(resolve)) })
  expect(seen()).toEqual(['rest', false])
  act(() => root.unmount())
  host.remove()
})
