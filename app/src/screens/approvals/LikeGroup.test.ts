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

const tags = (orders: string[], read: boolean): ActionCard => ({
  ...card(0, ''), id: `ac_${orders[0]}`, title: `Tag ${orders.length} orders as “vip”`, lines: [`Orders: ${orders.join(', ')}`],
  like: { what: 'tagging orders “vip”' }, detail: read ? { rows: orders.map(n => ({ ref: `Order ${n}`, order: `#${n}`, amount: '$20.00' })) } : null,
} as unknown as ActionCard)

const rowsOfGroup = (cards: ActionCard[]): string[] => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  act(() => root.render(createElement(LikeGroup, { cards, hints: false, onOpenChat: () => {}, onUpdate: () => {}, onAnswered: () => {} })))
  const rows = [...host.querySelectorAll('[data-like-card] > span')].map(r => [...r.children].map(c => c.textContent).join(' | '))
  act(() => root.unmount())
  host.remove()
  return rows
}

test('each row of a grouped card for several orders names its own orders', () => {
  expect(rowsOfGroup([tags(['90001', '90002'], true), tags(['90003', '90004'], true)])).toEqual([
    'Tag 2 orders as “vip” | #90001, $20.00, #90002, $20.00', 'Tag 2 orders as “vip” | #90003, $20.00, #90004, $20.00',
  ])
})

test('a grouped row whose orders were not read names them by the card’s own line, once', () => {
  expect(rowsOfGroup([tags(['90001', '90002'], false), tags(['90003', '90004'], false)])).toEqual([
    'Tag 2 orders as “vip” | Orders: 90001, 90002', 'Tag 2 orders as “vip” | Orders: 90003, 90004',
  ])
})

test('a grouped row for one order leaves its number to the title', () => {
  const one = (n: string): ActionCard => ({ ...tags([n], true), title: `Add a tag to order ${n}`, lines: ['Tag: vip'] })
  expect(rowsOfGroup([one('90001'), one('90003')])).toEqual(['Add a tag to order 90001 | $20.00', 'Add a tag to order 90003 | $20.00'])
})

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
