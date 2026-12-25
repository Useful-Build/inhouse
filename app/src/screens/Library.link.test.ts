// @vitest-environment jsdom
// A link to a Library file, opened over the list kept from an earlier visit while this visit's read is out. Ways it could
// break: a file saved since the last visit is called missing and its link dropped; a file that is gone never says so.
import { act, createElement } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.mock('@/components/ui/tooltip', async () => {
  const { createElement: h, Fragment: F } = await import('react')
  const pass = ({ children }: { children?: ReactNode }) => h(F, null, children)
  return { TooltipProvider: pass, Tooltip: pass, TooltipTrigger: pass, TooltipContent: () => null }
})
const store = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } })
vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }))

const { agent } = await import('../agent')
const { useUi } = await import('../state/store')
const { Library } = await import('./Library')
await (await import('../agent/mock-data')).libraryReady

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot>
beforeEach(() => {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  useUi.getState().patch({ libraryView: 'list', phone: false, toasts: [] })
})
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; vi.restoreAllMocks(); location.hash = '' })

test.each([['saved since the last visit opens once the read is in', true], ['that is gone is called missing only once the read is in', false]])('a link to a file %s', async (_, saved) => {
  const kept = agent.listFiles()
  const made = { ...kept[0]!, id: 'f_made', name: 'made.csv' }
  let files = kept
  const tell = new Set<() => void>()
  let land!: () => void
  const read = new Promise<void>(resolve => { land = resolve })
  vi.spyOn(agent, 'listFiles').mockImplementation(() => files)
  vi.spyOn(agent, 'subscribe').mockImplementation(l => { tell.add(l); return () => { tell.delete(l) } })
  vi.spyOn(agent, 'libraryVisit').mockReturnValue(read)
  location.hash = '#/library/f_made'
  await act(async () => root.render(createElement(Library)))
  expect(location.hash).toBe('#/library/f_made')
  expect(useUi.getState().toasts).toEqual([])
  await act(async () => { if (saved) { files = [made, ...kept]; tell.forEach(l => l()) } land(); await read })
  expect(location.hash).toBe(saved ? '#/library/f_made' : '#/library')
  expect(useUi.getState().toasts).toHaveLength(saved ? 0 : 1)
  expect(document.querySelector('[role="dialog"]') !== null).toBe(saved)
})
