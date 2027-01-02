// @vitest-environment jsdom
// What a failed page says about what a reload keeps: a file attached to a message is held by this page only, and offline
// a reload has nothing to load.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const net = vi.hoisted(() => ({ offline: false }))
vi.mock('./agent', () => ({ demo: null, agent: { subscribe: () => () => undefined, offline: () => net.offline } }))
vi.mock('./state/store', () => ({ useUi: {} }))
vi.mock('./report-error', () => ({ demoCrash: () => null, reportError: () => undefined }))

const { ErrorBoundary, RouteBoundary } = await import('./ErrorBoundary')
const { dropFile, keepFile } = await import('./state/pending-files')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
let file: string | null = null
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(() => {
  act(() => root?.unmount()); root = null; host.remove()
  if (file) dropFile(file)
  file = null
  net.offline = false
  vi.restoreAllMocks()
})

const CHUNK = 'Failed to fetch dynamically imported module'
function crash(message: string, whole = false): string {
  const Broken = (): never => { throw new Error(message) }
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  const child = createElement(Broken)
  act(() => root!.render(whole
    ? createElement(ErrorBoundary, { children: child })
    : createElement(RouteBoundary, { name: 'Library', resetKey: '', children: child })))
  return host.textContent!
}
const attach = () => { file = keepFile(new File(['x'], 'notes.txt')) }

test("a page whose file failed to load says an attached file won't be kept", () => {
  attach()
  expect(crash(CHUNK)).toContain("Your other changes are kept, but an attached file won't be.")
})

test("the whole-app crash screen says an attached file won't be kept", () => {
  attach()
  expect(crash('boom', true)).toContain("an attached file won't be.")
})

test('with no file attached the changes are simply kept', () => {
  expect(crash(CHUNK)).toContain('The rest of the app still works. Your changes are kept.')
})

test('offline, a page whose file failed to load says to reload once back online', () => {
  net.offline = true
  expect(crash(CHUNK)).toContain("You're offline, so reload once you're back online.")
})
