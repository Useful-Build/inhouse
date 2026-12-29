// @vitest-environment jsdom
// Removing a tool from its own page, over the real app, store and demo agent: the list is read again before the remove
// answers, so the route guard meets a key that is gone and must not call it a page that doesn't exist.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia
Element.prototype.scrollTo = () => {}
history.replaceState(null, '', '#/tools/mcp:larkdesk')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const { useUi } = await import('./state/store')
const { TooltipProvider } = await import('@/components/ui/tooltip')
const { default: App } = await import('./App')
// The tool's page is its own chunk: loaded here, so the test waits for the app and never for a slow import.
await import('./screens/Tools')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await Promise.all([
  import('./agent/mock-actions'),
  import('./agent/mock-connections'),
  import('./agent/mock-slack'),
])

const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
afterAll(() => { act(() => root.unmount()); host.remove() })

const button = (within: ParentNode, name: string) => [...within.querySelectorAll('button')].find(b => b.textContent === name)
const click = (b: HTMLElement) => act(async () => { b.click() })

test('removing a tool says only that it is removed, never that its page does not exist', async () => {
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(App))))
  const remove = await vi.waitFor(() => { const b = host.querySelector<HTMLButtonElement>('[data-remove-tool]'); expect(b).not.toBeNull(); return b! })
  await click(remove)
  await click(button(document.querySelector('[role="alertdialog"], [role="dialog"]')!, 'Remove')!)
  await vi.waitFor(() => expect(useUi.getState().toasts.map(t => t.text).join(' | ')).toContain('is removed.'))
  await act(async () => {})
  expect(useUi.getState().page).toBe('apps')
  expect(useUi.getState().toasts.map(t => t.text)).toEqual([expect.stringMatching(/is removed\.$/)])
})
