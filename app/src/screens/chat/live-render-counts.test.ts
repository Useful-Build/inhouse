// @vitest-environment jsdom
// Count guard (docs/ci.md, "Count guards"): the thread's redraws while an answer's words stream into a long chat, counted
// with no clock. Each batch of words once redrew the whole thread (every turn's layout and every drawn row, work in step
// with the chat's length, about 20 times a second); now only the live notes read the words, and the thread follows the kind
// of line (words, writing, thinking) alone. Ways it could fail, written first:
//  - a batch of words redraws the thread or its rows again (the live turn read in the thread's own component);
//  - a new subscriber to the live words, or a value that changes with each batch, reaches the thread through a prop or a hook.
// A step, a part and the turn's end do redraw the thread. Each once parsed every finished answer on screen again:
//  - a prop made anew on each draw reaches Streamdown, whose memo compares it by identity, so no answer is ever skipped;
//  - one reaches the text part, so every finished text is drawn again with the thread;
//  - the skip goes too far: a finished answer misses what does change under it (the websites it may link to, its diagrams' numbers).
// The numbers are pinned here (they are 0: nothing of the thread is redrawn by a batch of words, no finished answer is parsed again).
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { MockAgent } from '../../agent/mock'
import { countGuard } from '../../../shared/testing/count-guard'

const FILE = 'src/screens/chat/live-render-counts.test.ts'
const PATH = 'while an answer streams into a chat of 20 rows'
/** Pinned: redraws of the thread, and of its rows, across the batches of words counted below. */
const THREAD_REDRAWS = 0
const ROW_REDRAWS = 0
/** The batches counted: more than a constant number, so a redraw per batch can't pass as a constant. */
const BATCHES = 12
const PAIRS = 10
const REDRAW_PATH = 'while a whole answer is written under 5 finished ones'
/** Pinned: parses of the finished answers across that answer, and draws of their text across thread redraws that change none. */
const FINISHED_PARSES = 0
const FINISHED_TEXT_DRAWS = 0

const counts = vi.hoisted(() => ({ thread: 0, rows: 0, texts: 0, parses: 0 }))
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

/** The finished answers' words start so; the answer being written has none of them. */
const FINISHED = 'Finished answer'
vi.mock('./reveal', async importOriginal => {
  const actual = await importOriginal<typeof import('./reveal')>()
  // Called once by each draw of a text part.
  return { ...actual, useRevealed: (...a: Parameters<typeof actual.useRevealed>) => { if (a[0].startsWith(FINISHED)) counts.texts++; return actual.useRevealed(...a) } }
})
vi.mock('./markdown/plugins', async importOriginal => {
  const actual = await importOriginal<typeof import('./markdown/plugins')>()
  const { textOf } = await import('./markdown/policy')
  // A step of every parse of a text.
  return { ...actual, rehypeNumberBlocks: (...a: Parameters<typeof actual.rehypeNumberBlocks>) => {
    const step = actual.rehypeNumberBlocks(...a)
    return (tree: Parameters<typeof step>[0]) => { if (textOf(tree).startsWith(FINISHED)) counts.parses++; return step(tree) }
  } }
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
const { preloadMarkdown } = await import('./markdown')
// The demo loads its chat engine and stores with the first read: warm, so the fake clock never runs its steps out while
// the answer waits on a real module load (on a loaded runner the load took longer than every step).
await (agent as unknown as MockAgent).preload()
// The store loads the chat's run code with the first send: warm too, so the answer doesn't wait on that real load while
// the fake clock's 10 s pass.
await import('./run')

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
  // A chat of 20 rows (a question and its answer, 10 times) in the new chat the question below is asked in.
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
  expect(host.querySelectorAll('[data-chat-msg]').length, 'the thread starts with its 20 rows').toBe(PAIRS * 2)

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

/** `n` questions, each with its finished answer (`words` after its first ones). */
const finished = (n: number, words: (i: number) => string) => Array.from({ length: n }, (_, i) => [
  { id: `q${i}`, role: 'user' as const, text: `Question ${i}` },
  { id: `a${i}`, role: 'agent' as const, part: { type: 'text' as const, text: `${FINISHED} ${words(i)}`, linksChecked: true as const }, trace: 'generic' as const, model: 'sonnet', at: { iso: new Date().toISOString(), ms: Date.now() } },
]).flat()

test('steps, parts and the end of a turn parse no finished answer again', async () => {
  // The renderer's chunk is in, as the idle prefetch has it on the page.
  await preloadMarkdown()
  useUi.setState({ page: 'chats', fresh: true, extras: finished(5, i => `**${i}**`) })
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(Chats))))
  expect(counts.parses, 'each finished answer is parsed as the chat opens').toBeGreaterThanOrEqual(5)
  const keyed = host.querySelector('[role="log"]')
  await act(async () => { void useUi.getState().ask('Give me the query for last week\'s orders by SKU') })
  // The first send names the new chat, which mounts its thread once more: what is counted starts there.
  expect(host.querySelector('[role="log"]'), 'the thread is the named chat\'s').not.toBe(keyed)
  const from = { ...counts }
  for (let i = 0; i < 600 && host.querySelectorAll('[data-answer-card]').length < 6; i++) await act(async () => { await vi.advanceTimersByTimeAsync(50) })
  expect(host.querySelectorAll('[data-answer-card]').length, 'the answer came and its turn ended').toBe(6)
  expect(counts.thread - from.thread, 'the thread was redrawn on the way').toBeGreaterThan(5)
  expect(counts.parses - from.parses, countGuard(REDRAW_PATH, 'parses of finished answers', FILE)).toBe(FINISHED_PARSES)

  const still = { ...counts }
  for (let i = 0; i < 5; i++) await act(async () => useUi.setState({ feedback: { [`x${i}`]: 'up' } }))
  expect(counts.thread - still.thread, 'each change redraws the thread').toBe(5)
  expect(counts.texts - still.texts, countGuard(REDRAW_PATH, 'draws of finished texts across 5 redraws of the thread', FILE)).toBe(FINISHED_TEXT_DRAWS)
})

test('a finished answer still follows what changes under it: the websites it may link to, its diagrams\' numbers', async () => {
  // The renderer's chunk is in, as the idle prefetch has it on the page.
  await preloadMarkdown()
  // jsdom has no theme to draw a diagram with: its number is what counts here.
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const [q, a] = finished(1, () => 'with a [page](https://late.example.test/x) and\n\n```mermaid\nflowchart LR\nA-->B\n```')
  useUi.setState({ page: 'chats', fresh: true, extras: [q!, a!] })
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(Chats))))
  const link = () => host.querySelector('a[href="https://late.example.test/x"]')
  expect(link(), 'the site is not listed yet').toBeNull()
  await act(async () => { await agent.setSetting('t:webfetch', 'late.example.test') })
  expect(link(), 'the site was listed').not.toBeNull()
  await act(async () => { await agent.setSetting('t:webfetch', '') })
  expect(link(), 'the site was taken off the list').toBeNull()

  // An earlier page brings a diagram above: this one is numbered again.
  const parses = counts.parses
  const above = { ...a!, id: 'a-above', part: { type: 'text' as const, text: 'Above\n\n```mermaid\nflowchart LR\nC-->D\n```' } }
  await act(async () => useUi.setState(s => ({ extras: [{ ...q!, id: 'q-above' }, above, ...s.extras] as typeof s.extras })))
  expect(counts.parses - parses, 'the later diagram was numbered again').toBe(1)
})
