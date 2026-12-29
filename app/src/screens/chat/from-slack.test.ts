// @vitest-environment jsdom
// A task that began in Slack, opened in the demo's app. Ways it could break, written first:
//  - it still has a composer, so an answer meant for one person lands where others read it;
//  - it gets one back once Slack is off, and Slack is on again before the answer; or it's then a dead end;
//  - another task loses its composer;
//  - opening it in the app never asks where it's from, or keeps the old answer after Slack is turned off;
//  - a send that gets through anyway (an old tab) starts a turn, or fails without saying why.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { agent, demo } = await import('../../agent')
await (await import('../../agent/testing/warm-engine')).warmMockEngine()
const { useUi } = await import('../../state/store')
const { AskedHere } = await import('./from-slack')
await import('./SlackReply')
const { sendFailureText } = await import('./turn-text')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await Promise.all([
  import('../../agent/mock-actions'),
  import('../../agent/mock-jobs'),
  import('../../agent/mock-slack'),
  import('./markdown/renderer'),
  import('./run'),
])

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
/** The foot of a task as its own page of history says it stands. */
async function foot(chatId: string) {
  act(() => root?.unmount())
  host = document.createElement('div')
  root = createRoot(host)
  const { slack } = await agent.getChat(chatId)
  await act(async () => root!.render(createElement(AskedHere, { chatId, slack, children: 'the composer' })))
  await act(async () => { await vi.dynamicImportSettled() })
  return host.textContent
}
beforeEach(() => { store.clear(); demo!.reset() })
afterEach(() => { act(() => root?.unmount()); root = null; vi.restoreAllMocks() })

test('the task in Slack points there, and every other keeps its composer', async () => {
  expect(await foot('order-note')).toContain('This task is in Slack. Reply in its thread there.Open Slack')
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  act(() => host.querySelector('button')!.click())
  expect(open).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/slack\.com\//), '_blank', 'noopener')
  const other = (await agent.listChats()).items.find(c => c.id !== 'order-note')!
  expect(await foot(other.id)).toBe('the composer')
})

test('a send that gets there anyway is refused in plain words, and with Slack off it still is: a new task is the way on', async () => {
  const send = () => agent.send('order-note', { clientTurnKey: 'k_slack_1', text: 'hi', model: 'sonnet', attachments: [] }).then(() => null, (e: unknown) => e as { code: string; reason?: string })
  const refused = await send()
  expect(refused).toMatchObject({ code: 'conflict', reason: 'in_slack' })
  expect(sendFailureText(refused!)).toBe('This task is from Slack. Reply in its thread there, or start a new task.')
  const { rev } = await agent.slack.read()
  await agent.slack.save({ on: false, channelIds: [], ifRev: rev })
  expect(await send()).toMatchObject({ reason: 'in_slack' })
  expect(await foot('order-note')).toContain('Start a new task to go on.New task')
  act(() => host.querySelector('button')!.click())
  expect(useUi.getState()).toMatchObject({ page: 'chats', fresh: true })
})

test('opened in the app, it says where it is from, and says so again once Slack is off', async () => {
  const place = () => useUi.getState().history['order-note']?.slack
  const settled = () => vi.waitFor(() => expect(useUi.getState().history['order-note']).toMatchObject({ state: 'ready' }))
  useUi.getState().openChat('order-note')
  await settled()
  expect(place()).toMatch(/^https:\/\/slack\.com\//)
  const { rev } = await agent.slack.read()
  await agent.slack.save({ on: false, channelIds: [], ifRev: rev })
  useUi.getState().openChat('order-note')
  await vi.waitFor(() => expect(place()).toBeNull())
})
