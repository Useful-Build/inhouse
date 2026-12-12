// @vitest-environment jsdom
// Count guard (docs/ci.md, "Count guards"): the thread's redraws while an answer's words stream into a long chat, counted
// with no clock. Each batch of words once redrew the whole thread (every turn's layout and every drawn row, work in step
// with the chat's length, about 20 times a second); now only the live notes read the words, and the thread follows the kind
// of line (words, writing, thinking) alone. Ways it could fail, written first:
//  - a batch of words redraws the thread or its rows again (the live turn read in the thread's own component);
//  - a new subscriber to the live words, or a value that changes with each batch, reaches the thread through a prop or a hook.
// The numbers are pinned here (they are 0: nothing of the thread is redrawn by a batch of words).
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { MockAgent } from '../../agent/mock'
import { countGuard } from '../../../shared/testing/count-guard'

const FILE = 'src/screens/chat/live-render-counts.test.ts'
const PATH = 'while an answer streams into a chat of 200 rows'
/** Pinned: redraws of the thread, and of its rows, across the batches of words counted below. */
const THREAD_REDRAWS = 0
const ROW_REDRAWS = 0
/** The batches counted: more than a constant number, so a redraw per batch can't pass as a constant. */
const BATCHES = 12
const PAIRS = 100

const counts = vi.hoisted(() => ({ thread: 0, rows: 0 }))
vi.mock('../../ui/agent/row-window', async importOriginal => {
  const actual = await importOriginal<typeof import('../../ui/agent/row-window')>()
  // Called once by each redraw of the thread.
  return { ...actual, useRowWindow: (...a: Parameters<typeof actual.useRowWindow>) => { counts.thread++; return actual.useRowWindow(...a) } }
})
vi.mock('../../ui/agent/thread', async importOriginal => {
  const actual = await importOriginal<typeof import('../../ui/agent/thread')>()
  const { createElement: h } = await import('react')
  return { ...actual, ThreadRow: (p: Parameters<typeof actual.ThreadRow>[0]) => { counts.rows++; return h(actual.ThreadRow, p) } }
})

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
Element.prototype.scrollTo = () => undefined
Element.prototype.scrollBy = () => undefined
Element.prototype.scrollIntoView = () => undefined

const { agent, demo } = await import('../../agent')
const { useUi } = await import('../../state/store')
const { liveWords } = await import('../../state/live-words')
const { TooltipProvider } = await import('@/components/ui/tooltip')
const { Chats } = await import('../Chats')
// The demo loads its chat engine and stores with the first read: warm, so the fake clock never runs its steps out while
// the answer waits on a real module load (on a loaded runner the load took longer than every step).
await (agent as unknown as MockAgent).preload()

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot>
let host: HTMLDivElement
beforeEach(() => {
  store.clear()
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  demo!.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); liveWords.clear() })

test('a batch of live words redraws neither the thread nor its rows', async () => {
  // A chat of 200 rows (a question and its answer, 100 times) in the new chat the question below is asked in.
  const at = Date.now()
  useUi.setState({
    page: 'chats',
    fresh: true,
    extras: Array.from({ length: PAIRS }, (_, i) => [
      { id: `q${i}`, role: 'user' as const, text: `Question ${i}` },
      { id: `a${i}`, role: 'agent' as const, part: { type: 'text' as const, text: `Answer ${i}` }, trace: "generic" as const, model: 'sonnet', at: { iso: new Date(at).toISOString(), ms: at } },
    ]).flat(),
  })
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(Chats))))
  expect(host.querySelectorAll('[data-chat-msg]').length, 'the thread starts with its 200 rows').toBe(PAIRS * 2)

  let batches = 0
  const take = liveWords.take
  vi.spyOn(liveWords, 'take').mockImplementation((chat, frames) => { batches += frames.filter(f => f.kind === 'text').length; take(chat, frames) })
  void useUi.getState().ask('Give me the query for last week\'s orders by SKU')
  // On to the first words on screen.
  for (let i = 0; i < 200 && host.querySelector('[data-live-words]') === null; i++) await act(async () => { await vi.advanceTimersByTimeAsync(50) })
  expect(host.querySelector('[data-live-words]'), 'the answer was written live').not.toBeNull()
  const from = { batches, thread: counts.thread, rows: counts.rows }
  for (let i = 0; i < 200 && batches - from.batches < BATCHES; i++) await act(async () => { await vi.advanceTimersByTimeAsync(50) })
  expect(batches - from.batches, 'enough batches of words came').toBeGreaterThanOrEqual(BATCHES)
  expect(counts.thread - from.thread, countGuard(PATH, `redraws of the thread across ${BATCHES} batches of words`, FILE)).toBe(THREAD_REDRAWS)
  expect(counts.rows - from.rows, countGuard(PATH, `redraws of its rows across ${BATCHES} batches of words`, FILE)).toBe(ROW_REDRAWS)
})
