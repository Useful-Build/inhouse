// @vitest-environment jsdom
// A task that began in Slack, opened in the demo's app. Ways it could break, written first:
//  - it still has a composer, so an answer meant for one person lands where others read it;
//  - another task, or this one once Slack is off, loses its composer;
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
const { AskedHere } = await import('./slack-reply')
const { sendFailureText } = await import('./turn-text')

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

test('a send that gets there anyway is refused in plain words, until Slack is off', async () => {
  const send = () => agent.send('order-note', { clientTurnKey: 'k_slack_1', text: 'hi', model: 'sonnet', attachments: [] })
  const refused = await send().then(() => null, (e: unknown) => e as { code: string; reason?: string })
  expect(refused).toMatchObject({ code: 'conflict', reason: 'in_slack' })
  expect(sendFailureText(refused!)).toBe('This task is in Slack, so reply in its thread there.')
  const { rev } = await agent.slack.read()
  await agent.slack.save({ on: false, channelIds: [], ifRev: rev })
  expect(await foot('order-note')).toBe('the composer')
})
