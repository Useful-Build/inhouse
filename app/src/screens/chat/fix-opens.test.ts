// @vitest-environment jsdom
// What a fix's task shows as it opens, from the press on. Ways it could fail, written first:
//  - the empty New Task screen draws under the task's title while its first turn waits for a runner (the history is read
//    and empty, and nothing of the run has shown yet);
//  - the task opens on nothing at all: neither its first line nor a loading state;
//  - a task that really is empty never shows the New Task screen again;
//  - a fix started in Slack, opened before its first message is in, offers prompts that are refused there.
// Every change of the page is looked at, so a screen that shows for one frame is caught; the clock is the test's own.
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
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
Element.prototype.scrollTo = () => undefined
Element.prototype.scrollBy = () => undefined
Element.prototype.scrollIntoView = () => undefined

const { agent, demo } = await import('../../agent')
const { useUi } = await import('../../state/store')
const { TooltipProvider } = await import('@/components/ui/tooltip')
const { Chats } = await import('../Chats')
const { emptyView } = await import('./notes')
// Warm, so the history is in long before the first turn starts: the case the empty screen showed in.
await Promise.all([(agent as unknown as MockAgent).preload(), import('../../agent/mock-fixes'), import('../../agent/mock-actions'), import('./run'), (await import('./markdown')).preloadMarkdown()])

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const NEW_TASK = 'What should we work on today?'
const FIRST_LINE = 'Your Inhouse agent started on this problem from Today.'

let root: ReturnType<typeof createRoot>
let host: HTMLDivElement
beforeEach(() => {
  store.clear()
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  demo!.reset()
  useUi.setState({ history: {}, views: {}, runs: {}, extras: [], stash: {}, started: [] })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks() })

const draw = () => act(async () => root.render(createElement(TooltipProvider, null, createElement(Chats))))
const loading = () => host.querySelector('[data-chat-loading]') !== null
const shows = (text: string) => host.textContent!.includes(text)

test('a fix opens on its own first line, before its first turn starts, and never on the New Task screen', async () => {
  const { taskId } = await agent.startFix('oversell', 'sonnet')
  useUi.getState().openChat(taskId)
  await draw()
  const seen: string[] = []
  const look = () => { seen.push(shows(NEW_TASK) ? 'new task' : shows(FIRST_LINE) ? 'first line' : loading() ? 'loading' : 'nothing') }
  look()
  const watch = new MutationObserver(look)
  watch.observe(host, { childList: true, subtree: true, characterData: true })
  // Past the first turn's start (400 ms) and into its first step.
  for (let i = 0; i < 100; i++) await act(async () => { await vi.advanceTimersByTimeAsync(10) })
  watch.disconnect()
  look()
  expect([...new Set(seen)]).toEqual(['first line'])
})

test('a stored task with a run that has shown nothing yet is loading; with no run it is empty', async () => {
  const { taskId } = await agent.startFix('oversell', 'sonnet')
  const ready = { [taskId]: { messages: [], files: [], next: null, state: 'ready' as const } }
  const run = { runId: 'r_1', turnId: null, token: -1, sent: [], sends: 0, asked: null }
  // The run's first frame is in (a view exists) and the turn's own isn't: over the socket they come apart.
  useUi.setState({ page: 'chats', fresh: false, chatId: taskId, history: ready, runs: { [taskId]: run }, views: { [taskId]: emptyView() } })
  await draw()
  expect([loading(), shows(NEW_TASK)]).toEqual([true, false])
  await act(async () => useUi.setState({ runs: {} }))
  expect([loading(), shows(NEW_TASK)]).toEqual([false, true])
})

test('a fix from Slack with nothing in it yet offers nothing to ask', async () => {
  const { taskId } = await agent.startFix('oversell', 'sonnet')
  useUi.setState({ page: 'chats', fresh: false, chatId: taskId, history: { [taskId]: { messages: [], files: [], next: null, state: 'ready', slack: 'https://slack.com/app_redirect?channel=C0DEMO0005' } } })
  await draw()
  await act(async () => useUi.setState({ runs: {}, views: {} }))
  expect([shows(NEW_TASK), host.querySelector('textarea')]).toEqual([false, null])
})
