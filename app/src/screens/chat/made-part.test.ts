// @vitest-environment jsdom
// The cards an answer carries, whose code loads outside Today's first load. Ways it could break, written first:
//  - a card that arrives before its code never shows;
//  - a stored chat's page with one shows before the code is in, so the card pops in under the reader.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import type { MadePart } from './MadeCards'
import { AgentPart } from './Parts'
import { cardReady, madeCode, preloadCard } from './card-code'

vi.mock('./markdown', async () => ({ Markdown: (await import('./markdown/renderer')).Markdown }))

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const part: MadePart = { type: 'table', table: { title: 'Late orders', summary: '1 order', rows: [{ order: '1042', age: '3 days', why: 'Waiting on stock', value: '$40' }], sources: [] } }
const card = () => createElement(AgentPart, { id: 'a', trace: 't', part })

afterEach(() => { document.body.innerHTML = '' })

test('a card that arrives first shows once its code is in; a page that waited for the code draws it in its first frame', async () => {
  expect(madeCode.get()).toBeUndefined()
  expect(cardReady()).toBe(false)
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(card()))
  await act(async () => { await madeCode.load() })
  expect(host.textContent).toContain('Waiting on stock')
  act(() => root.unmount())

  await preloadCard()
  expect(cardReady()).toBe(true)
  const again = createRoot(host)
  act(() => again.render(card()))
  expect(host.textContent).toContain('Waiting on stock')
  act(() => again.unmount())
})
