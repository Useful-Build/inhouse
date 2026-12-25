// @vitest-environment jsdom
// A task that holds a part this tab's code doesn't know still shows what it does know, and the part it doesn't is one
// quiet line with a button that reloads the page.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { AgentPart } from './Parts'
import { historyMessages } from './turn-text'
import { emptyView } from './notes'
import { reduce } from './view'
import { ANSWERS, SOCKET } from '../../agent/http/schemas'
import type { ChatMessage } from '../../agent/types'

vi.mock('../../state/store', () => ({
  useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }),
  useCtx: () => ({ agent: { settings: {} } }),
  useUi: () => undefined,
}))
vi.mock('./markdown', async () => ({ Markdown: (await import('./markdown/renderer')).Markdown }))

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const TURN = 't_AAAAAAAAAAAAAAAAAAAAAA'
const row = (pos: number, part: unknown) => ({ id: `${TURN}.${pos}`, role: 'agent', part, trace: TURN, turnId: TURN, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', pos, at: { iso: new Date(3000).toISOString(), ms: 3000 } })

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = '' })

async function show(messages: readonly ChatMessage[]) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(messages.map(m => m.role === 'agent' && createElement(AgentPart, { key: m.id, id: m.id, part: m.part, trace: m.trace }))))
  return { host, root }
}

test('live, the line shows as the part arrives, in the place and under the id the stored one has', async () => {
  const at = { iso: new Date(3000).toISOString(), ms: 3000 }
  const parts = [{ type: 'text', text: 'Saved for the team.' }, { type: 'fromTheNextBuild', card: {} }]
  const view = parts.reduce((v, part, n) => reduce(v, SOCKET.event.parse({ type: 'part', turnId: TURN, messageId: `${TURN}.${n}`, part, model: 'sonnet', at }), at), emptyView())
  const { messages } = ANSWERS.routineRunChat.parse({ messages: parts.map((p, n) => row(n, p)), files: [], nextCursor: null })
  expect(view.messages.map(m => m.id)).toEqual(historyMessages(messages).map(m => m.id))
  const { host, root } = await show(view.messages)
  expect(host.textContent).toBe('Saved for the team.Reload to see this partReload')
  await act(async () => root.unmount())
})

test('the known part shows, then "Reload to see this part" with a button that reloads', async () => {
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  const { messages } = ANSWERS.routineRunChat.parse({ messages: [row(0, { type: 'text', text: 'Saved for the team.' }), row(1, { type: 'fromTheNextBuild', card: {} })], files: [], nextCursor: null })
  const { host, root } = await show(historyMessages(messages))
  expect(host.textContent).toBe('Saved for the team.Reload to see this partReload')
  const button = [...host.querySelectorAll('button')].find(b => b.textContent === 'Reload')!
  await act(async () => { button.click() })
  expect(reload).toHaveBeenCalledOnce()
  await act(async () => root.unmount())
})
