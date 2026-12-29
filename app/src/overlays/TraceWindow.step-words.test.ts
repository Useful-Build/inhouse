// @vitest-environment jsdom
// The step words that load after the chat's code (shared/step-later.ts). Ways it could fail: a task already on screen
// keeps the old words because nothing draws it again when they arrive; a first load that failed is never tried again, or
// is left as an unhandled rejection.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})

// The first load fails (offline), and the next one waits until the test lets it through.
const gate = vi.hoisted(() => ({ loads: 0, open: () => {} }))
vi.mock('../../shared/step-later', async original => {
  if (gate.loads++ === 0) throw new Error('offline')
  await new Promise<void>(resolve => { gate.open = resolve })
  return original()
})
// Kept in a plain list: a mock's calls are cleared when the test starts, and the first load fails before that.
const warnings: unknown[] = []
console.warn = (...said: unknown[]) => { warnings.push(said[0]) }

const { demo } = await import('../agent')
const { useUi } = await import('../state/store')
const { stepLater } = await import('../screens/chat/step-data')
const { TraceWindow } = await import('./TraceWindow')
const { TooltipProvider } = await import('@/components/ui/tooltip')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await vi.importActual('../../shared/step-later')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
const rows = () => [...document.body.querySelectorAll('[data-testid="trace-row"]')].map(r => r.textContent ?? '')
const shows = (words: string) => rows().some(r => r.includes(words))

test('a finished task drawn before the words are in gets them once they are, after a first load that failed', async () => {
  await vi.waitFor(() => expect(warnings).toContain('Inhouse: could not load the step words.'))
  expect(stepLater.get()).toBeUndefined()
  demo!.reset()
  useUi.setState({ traceId: 'ticket-refund' })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(TraceWindow))))
  await flush()
  expect(shows('Running a script')).toBe(true)

  await vi.waitFor(() => expect(gate.loads).toBe(2))
  await act(async () => { gate.open(); await stepLater.load() })
  expect(shows('Working through your data')).toBe(true)
  expect(shows('Running a script')).toBe(false)
  act(() => root.unmount())
  host.remove()
})
