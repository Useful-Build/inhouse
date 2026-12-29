// @vitest-environment jsdom
// The cards an answer carries, whose code loads outside Today's first load. Ways it could break, written first:
//  - a card that arrives before its code never shows;
//  - a stored chat's page, or a sample task, with one shows before the code is in, so the card pops in under the reader;
//  - a task with none waits for code it doesn't need.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { MessagePart } from '../../agent/types'
import type { MadePart } from './MadeCards'

let act: typeof import('react').act
let createElement: typeof import('react').createElement
let createRoot: typeof import('react-dom/client').createRoot
let AgentPart: typeof import('./Parts').AgentPart
let useSampleWaits: typeof import('./made-part').useSampleWaits
let code: typeof import('./card-code')
// Each test starts with none of the cards' code loaded.
beforeEach(async () => {
  vi.resetModules()
  ;({ act, createElement } = await import('react'))
  ;({ createRoot } = await import('react-dom/client'))
  ;({ AgentPart } = await import('./Parts'))
  ;({ useSampleWaits } = await import('./made-part'))
  code = await import('./card-code')
})

vi.mock('./markdown', async () => ({ Markdown: (await import('./markdown/renderer')).Markdown }))

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

type Known = MadePart | Extract<MessagePart, { type: 'text' }>
const part: MadePart = { type: 'table', table: { title: 'Late orders', summary: '1 order', rows: [{ order: '1042', age: '3 days', why: 'Waiting on stock', value: '$40' }], sources: [] } }
const card = () => createElement(AgentPart, { id: 'a', trace: 't', part })

afterEach(() => { document.body.innerHTML = '' })

test('a card that arrives first shows once its code is in; a page that waited for the code draws it in its first frame', async () => {
  expect(code.madeCode.get()).toBeUndefined()
  expect(code.cardReady()).toBe(false)
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(card()))
  await act(async () => { await code.madeCode.load() })
  expect(host.textContent).toContain('Waiting on stock')
  act(() => root.unmount())

  await code.preloadCard()
  expect(code.cardReady()).toBe(true)
  const again = createRoot(host)
  act(() => again.render(card()))
  expect(host.textContent).toContain('Waiting on stock')
  act(() => again.unmount())
})

test('a sample task with a card waits until its code is in; one with none never does', async () => {
  const Probe = ({ parts }: { parts: Known[] }) => (useSampleWaits([{ role: 'user', text: 'Q' }, { role: 'agent', trace: 't', model: 'sonnet', parts }]) ? 'waits' : 'draws')
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const text: Known = { type: 'text', text: 'Only words.' }
  act(() => root.render(createElement(Probe, { parts: [text] })))
  expect(host.textContent).toBe('draws')
  expect(code.madeCode.get()).toBeUndefined()
  act(() => root.render(createElement(Probe, { parts: [text, part] })))
  expect(host.textContent).toBe('waits')
  await act(async () => { await code.madeCode.load() })
  expect(host.textContent).toBe('draws')
  act(() => root.unmount())
})
