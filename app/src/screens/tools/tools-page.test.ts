// @vitest-environment jsdom
// The Tools page over the app's real store and the demo's real agent, when its tools read fails. Ways it could break,
// written first:
//  - a failed read leaves the page blank under the search box, with no error and no Retry;
//  - a failed read still offers the catalog's Connect (which tools are connected isn't known then);
//  - Retry doesn't bring the list back.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { MockAgent } from '../../agent/mock'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { agent, demo } = await import('../../agent')
// The demo entry's client is the mock, with its test hook for a failed read.
const mock = agent as MockAgent
const { useUi } = await import('../../state/store')
const { Tools } = await import('../Tools')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove() })
beforeEach(() => {
  store.clear()
  demo!.reset()
  useUi.setState({ page: 'apps', phone: false })
})

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve)) })
const buttons = (name: string) => [...host.querySelectorAll('button')].filter(b => b.textContent?.trim() === name)

test('a failed tools read says so with Retry, offers no Connect, and Retry brings the list back', async () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Tools))))
  await flush()
  expect(host.querySelector('[role=alert]')).toBeNull()
  expect(host.textContent).toContain('Connected')

  act(() => mock.failRead('tools'))
  await flush()
  expect(host.querySelector('[role=alert]')?.textContent).toContain("Couldn't load your tools.")
  expect(buttons('Connect')).toEqual([])
  expect(host.textContent).not.toContain('Not connected')

  await act(async () => buttons('Retry')[0]!.click())
  await flush()
  expect(host.querySelector('[role=alert]')).toBeNull()
  expect(host.textContent).toContain('Connected')
})
