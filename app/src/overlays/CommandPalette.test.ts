// @vitest-environment jsdom
// The search window while the first task list is still loading, or failed: it must never say there are no tasks.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { HttpAgent } from '../agent/http/client'
import type { Answer } from '../agent/http/testing/fake-server'

vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => undefined
  window.matchMedia = (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
})

const { chatRow, iso, reads, refusal, server } = await import('../agent/http/testing/fake-server')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement

/** The palette on its Tasks tab over a client whose first list is answered by `first`. */
async function palette(first: () => Answer | Promise<Answer>) {
  const s = server({ ...reads() })
  const fetch: typeof s.fetch = async (input, init) => {
    if (!String(input).includes('/api/chats?limit=50')) return s.fetch(input, init)
    const a = await first()
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { 'content-type': 'application/json' } })
  }
  vi.resetModules()
  vi.doMock('@client', async () => {
    const { HttpAgent: Client } = await import('../agent/http/client')
    return { default: { agent: new Client({ fetch }), demo: null, now: () => 1_000_000 } }
  })
  const { agent } = await import('../agent')
  const { useUi } = await import('../state/store')
  const loaded = (agent as HttpAgent).whenLoaded()
  const { CommandPalette } = await import('./CommandPalette')
  const { TooltipProvider } = await import('@/components/ui/tooltip')
  useUi.setState({ palette: true })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(CommandPalette))))
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-filter="tasks"]')!.click() })
  return { loaded }
}
const text = () => document.body.textContent!
const says = (words: string) => vi.waitFor(async () => { await act(async () => undefined); expect(text()).toContain(words) })

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined) })
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); document.body.innerHTML = ''; vi.restoreAllMocks() })

test('while the first list loads, search says it is loading and not that there are no tasks', async () => {
  await palette(() => new Promise<Answer>(() => {}))
  await says('Loading your tasks…')
  expect(text()).not.toContain('No tasks yet.')
})

test('a failed first list offers to try again, and the tasks show once it answers', async () => {
  let fail = true
  const { loaded } = await palette(() => (fail ? refusal(503, 'unavailable') : { body: { items: [chatRow('c1', { title: 'Spring supplier shortlist', at: iso(1) })], nextCursor: null } }))
  await act(async () => { await loaded })
  await says("Couldn't load your tasks. Try again")
  expect(text()).not.toContain('No tasks yet.')
  fail = false
  await act(async () => { document.querySelector<HTMLElement>('[data-value="tasks:retry"]')!.click() })
  await says('Spring supplier shortlist')
})
