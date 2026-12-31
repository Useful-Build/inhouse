// @vitest-environment jsdom
// A batch's answer from its full list, against the card that opened it. Ways it could break, written first: the card
// draws the count it grew to over the answer that went out, or the list stays open after its answer.
// And a refund's card, whose Approve could be pressed with an item or a line only in its panel; and a cancel's, whose "No refund is issued" was behind Show more.
import { TooltipProvider } from '@/components/ui/tooltip'
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'

const fake = vi.hoisted(() => ({ action: vi.fn(), answerAction: vi.fn(), actionItems: vi.fn() }))
vi.mock('../../agent', () => ({
  agent: {
    action: fake.action, answerAction: fake.answerAction, actionItems: fake.actionItems,
    onActionUpdated: () => () => undefined, onApprovalsChanged: () => () => undefined, subscribe: () => () => undefined, me: () => ({ role: 'member' }),
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('./card-fold', () => ({ noteAction: () => undefined, noteShownAction: () => undefined, notePress: () => undefined, actionRead: () => undefined, lastCard: () => undefined, useCardFolds: () => 0 }))
vi.mock('../../state/store', () => ({ useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }), useUi: (pick: (s: { showToast: () => void }) => unknown) => pick({ showToast: () => undefined }) }))
const { AskCard } = await import('./AskCard')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const AC = 'ac_AAAAAAAAAAAAAAAAAAAAAA'
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const NOW = 1_800_000_000_000
const NONE = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const LINES = Array.from({ length: 10 }, (_, i) => `Order ${3901 + i} (store-a): add VIP`)
const ROWS = Array.from({ length: 10 }, (_, i) => ({ ref: `#${3901 + i}`, change: 'add VIP' }))
const batch = (n: number, o: Partial<ActionCard> = {}): ActionCard => ({
  id: AC, rev: 1, kind: 'exact', state: 'waiting', title: `Tag ${n} orders as VIP`, lines: LINES, guardrail: 'bulk', records: n,
  tool: { accountId: 'shopify:store', label: 'Shopify' }, reachesCustomer: false, reversible: true,
  chatId: 'c_EEEEEEEEEEEEEEEEEEEEEE', askedBy: 'm_A', askedAt: instant(NOW - 1000), serverNow: instant(NOW),
  can: { ...NONE, approve: true, deny: true }, nudgeAlways: false, approverKind: 'person',
  batch: { itemCount: n, firstLines: LINES, firstRows: ROWS, totals: { records: n, units: n, unitsLabel: 'orders' } }, ...o,
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  for (const f of [fake.action, fake.answerAction, fake.actionItems]) f.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
const label = (b: HTMLButtonElement) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
const buttons = () => [...host.querySelectorAll('button')].map(label)

test('an answer from the full list leaves the card drawing the answers it was opened on, not the count it grew to', async () => {
  fake.actionItems.mockResolvedValue({ items: [] })
  fake.action.mockResolvedValue(batch(14))
  fake.answerAction.mockResolvedValueOnce(batch(12, { rev: 2, state: 'approved', sendAt: instant(NOW), can: NONE }))
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(AskCard, { actionId: AC, initial: batch(12) }))))
  await flush()
  await import('./BatchSheet')
  await act(async () => { [...host.querySelectorAll('button')].find(b => label(b) === 'See all 12')!.click() })
  await act(async () => { await vi.waitFor(() => { if (!document.querySelector('[data-batch-sheet]')) throw new Error('the list has not opened') }, { timeout: 5000, interval: 10 }) })
  // The card reads itself and grows to 14 while the list is open.
  for (let i = 0; i < 5; i++) await act(async () => { vi.advanceTimersByTime(1000) })
  await flush()
  expect(buttons()).toContain('Approve all 14')
  const approve = [...document.querySelectorAll('[data-sheet-actions] button')].find(b => b.textContent === 'Approve all 12') as HTMLButtonElement
  await act(async () => { approve.click() })
  await flush()
  expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'approve', { upTo: 12, totals: { records: 12, units: 12 } })
  expect(buttons()).toContain('Approve all 12')
  expect(buttons()).not.toContain('Approve all 14')
  expect(document.querySelector('[data-batch-sheet]')).toBeNull()
})

test('a refund shows every item and every line beside its Approve, with nothing behind Show more', async () => {
  const lines = ['3 items, shipping $5.00.', '2 × line 90011', '1 × line 90012', 'Restock the items: no.', 'Shopify is asked to email the customer about the refund: yes.']
  const refund: ActionCard = {
    ...batch(1), batch: undefined, guardrail: 'money', title: 'Refund $42.00 (USD) on order 9001', lines, approverKind: 'admins', reversible: false,
    detail: { rows: [{ ref: 'Order 9001', order: 'KES-3901', customer: 'Alex Moore', amount: '$42.00', currency: 'USD' }, { ref: 'Line 90011', product: 'Linen shirt, M', sku: 'LIN-M', quantity: 2 }, { ref: 'Line 90012', product: 'Canvas tote', quantity: 1 }] },
  }
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(AskCard, { actionId: AC, initial: refund }))))
  expect([...host.querySelectorAll('[data-card-detail] [data-row]')].map(r => r.textContent)).toEqual(['KES-3901Alex Moore$42.00', '2 × Linen shirt, MLIN-M', '1 × Canvas tote'])
  expect([...host.querySelectorAll('[data-card-rows] li')].map(l => l.textContent)).toEqual([lines[0], lines[3], lines[4]])
  expect(host.querySelector('[data-card-more]')).toBeNull()
})

test('a cancel shows all it does and doesn\'t do beside its Approve; a long price list keeps the usual two rows', async () => {
  const exact: ActionCard = { ...batch(1), batch: undefined, guardrail: 'customer', reachesCustomer: true, reversible: false }
  const lines = ['This can’t be undone.', 'No refund is issued. Use Refund for that.', 'Restock the items: no.', 'The customer isn’t emailed.', 'Reason: fraud']
  const show = (card: ActionCard) => act(async () => root.render(createElement(TooltipProvider, null, createElement(AskCard, { key: card.id, actionId: card.id, initial: card }))))
  const shown = () => [...host.querySelectorAll('[data-card-rows] li')].map(l => l.textContent)
  await show({ ...exact, title: 'Cancel order 9001', lines, detail: { rows: [{ ref: 'Order 9001', order: 'KES-3901', customer: 'Alex Moore', amount: '$42.00', currency: 'USD' }] } })
  expect(shown()).toEqual(lines)
  expect(host.querySelector('[data-card-more]')).toBeNull()
  expect(host.querySelector('[data-card-caption]')?.textContent).toBe('It goes out now, exactly as shown.')
  const prices = Array.from({ length: 9 }, (_, i) => `Variant ${i + 1}: $40.00 → $32.00`)
  await show({ ...exact, id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', title: 'Change prices on product 1', lines: prices })
  expect(shown()).toEqual(prices.slice(0, 2))
  expect(host.querySelector('[data-card-more]')?.textContent).toBe('and 7 moreShow 7 more')
})
