// @vitest-environment jsdom
// Like requests listed on Approvals. A way it could fail: the title, a row or the words they share keep a stock change's location id
// where the store's name was read.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'

vi.mock('../../agent', () => ({ agent: { subscribe: () => () => undefined }, demo: null }))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('../chat/card-logo', () => ({ CardLogo: () => null }))
vi.mock('../chat/CardAnswers', () => ({ CardAnswers: () => null }))
vi.mock('../../ui', () => ({ Button: () => null, Icon: () => null }))
const { LikeGroup } = await import('./LikeGroup')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const card = (n: number, own: string): ActionCard => ({
  id: `ac_${n}`, rev: 1, kind: 'exact', state: 'waiting', title: `Change ${n}`, lines: ['Location: 601', own], tool: { accountId: 'shopify:x', label: 'Shopify' },
  like: { what: 'adding 5 of stock each at location 601 (Restock)' }, detail: { rows: [{ ref: 'Location 601', product: 'Main warehouse' }] }, can: { approve: true }, approverKind: 'person',
} as unknown as ActionCard)

test('names the location in the words the rows share and on each row', () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  act(() => root.render(createElement(LikeGroup, {
    cards: [card(1, 'Reason: damaged'), card(2, 'Reason: lost')], hints: false, onOpenChat: () => {}, onUpdate: () => {}, onAnswered: () => {},
  })))
  expect(host.querySelector('h3')!.textContent).toBe('Adding 5 of stock each at Main warehouse (Restock)')
  expect(host.textContent).toContain('Location: Main warehouse')
  expect(host.textContent).not.toContain('601')
  act(() => root.unmount())
})
