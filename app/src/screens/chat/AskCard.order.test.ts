// @vitest-environment jsdom
// A purchase order's card, rendered. Ways it could break, written first: a product, a cost or the total isn't on it (or the
// total is of the rows shown); it says money moves, something "goes out" or a customer is told; it never says that nothing
// is sent; once answered it keeps its table, or its panel shows less than the card.
import { TooltipProvider } from '@/components/ui/tooltip'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { orderCard, orderReady } from '../../../shared/purchase-order'
import { cardWords } from '../../lib/format'

const NOW = Date.parse('2026-11-16T15:00:00Z')
vi.mock('../../agent', () => ({ agent: { action: vi.fn(), onActionUpdated: () => () => undefined, onApprovalsChanged: () => () => undefined, subscribe: () => () => undefined, me: () => ({ memberId: 'm_A' }) } }))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('./card-fold', () => ({ noteShownAction: () => undefined, notePress: () => undefined, actionRead: () => undefined, lastCard: () => undefined, useCardFolds: () => 0 }))
vi.mock('../../state/store', () => ({ useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }), useUi: (pick: (s: { showToast: () => void; dismissToast: () => void }) => unknown) => pick({ showToast: () => undefined, dismissToast: () => undefined }) }))
vi.mock('../../state/display', () => ({ display: () => ({ locale: 'en-US', timeZone: 'America/New_York' }), nowOf: () => ({ iso: new Date(NOW).toISOString(), ms: NOW }) }))
const { AskCard } = await import('./AskCard')
const { answeredToast, buttonsOf, captionOf, factsOf, kickerOf, outcomeOf } = await import('./ask-card')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const at = { iso: new Date(NOW).toISOString(), ms: NOW }
const line = (title: string, sku: string | null, quantity: number, unitCost: number) => ({ title, sku, quantity, unitCost })
const ORDER = { supplier: 'Kestrel Supply', currency: 'USD', expectedOn: '2026-11-30', lines: [line('Ridge 30L Pack, Olive', 'RDG-30-OLV', 636, 3850), line('Ridge 30L Pack, Slate', 'RDG-30-SLT', 240, 3850), line('Ridge rain cover', null, 120, 620)] }
const card = (purchaseOrder: NonNullable<ActionCard['purchaseOrder']> = ORDER, o: Partial<ActionCard> = {}): ActionCard => ({
  id: 'ac_AAAAAAAAAAAAAAAAAAAAAA', rev: 1, kind: 'exact', state: 'waiting', guardrail: 'money', ...orderCard(purchaseOrder, cardWords({ locale: 'en-US', timeZone: 'UTC' })), tool: { accountId: 'inhouse', label: 'Inhouse' },
  records: 1, reachesCustomer: false, reversible: true, chatId: null, askedBy: 'm_A', askedAt: at, serverNow: at, nudgeAlways: false, approverKind: 'person', purchaseOrder,
  can: { allowOnce: false, alwaysAllow: false, approve: true, deny: true, undo: false, resolve: false, withdraw: false }, ...o,
})
const settled = (o: Partial<ActionCard>) => card(ORDER, { can: { ...card().can, approve: false, deny: false }, ...o })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
const show = async (c: ActionCard) => { await act(async () => root.render(createElement(TooltipProvider, null, createElement(AskCard, { actionId: c.id, initial: c })))) }
const table = (el: ParentNode = host) => [...el.querySelectorAll('[data-order-rows] tr')].map(r => [...r.children].map(c => c.textContent))

describe("a purchase order's card", () => {
  test('waiting: every product, the total, the day, and that nothing is sent', async () => {
    await show(card())
    expect(host.querySelector('h3')!.textContent).toBe('Order 996 units from Kestrel Supply')
    expect(table()).toEqual([
      ['Item', 'Units', 'Each', 'Cost'], ['Ridge 30L Pack, OliveRDG-30-OLV', '636', '$38.50', '$24,486.00'], ['Ridge 30L Pack, SlateRDG-30-SLT', '240', '$38.50', '$9,240.00'],
      ['Ridge rain cover', '120', '$6.20', '$744.00'], ['Total', '996', '', '$34,470.00'],
    ])
    expect(host.querySelector('[data-order-expected]')!.textContent).toBe('ExpectedMon, Nov 30, 14 days from today')
    expect([host.querySelector('[data-card-tool]')!.textContent, host.querySelector('[data-card-kicker]')!.textContent]).toEqual(['Purchase order', 'Needs your approval'])
    expect(host.querySelector('[data-card-caption]')!.textContent).toBe('Nothing is sent to the supplier. You get the file and a message to send.')
    expect(host.querySelector('.sr-only')!.textContent).toBe('Nothing is sent to the supplier. You get the file and a message to send.')
    expect(host.querySelector('[data-card-risk]')).toBeNull()
    expect(host.querySelector('[data-card-rows]')).toBeNull()
  })
  test('a day worked out from the delivery days moves with the approval, and no card says a day that has passed is to come', async () => {
    const expected = () => host.querySelector('[data-order-expected]')!.textContent
    // Asked on Nov 9: 14 days from then would be Nov 23.
    await show(card({ ...ORDER, expectedOn: '2026-11-23', deliveryDays: 14 }))
    expect(expected()).toBe('ExpectedMon, Nov 30, if approved today')
    act(() => root.render(null))
    await show(card({ ...ORDER, expectedOn: '2026-11-13' }))
    expect(expected()).toBe('ExpectedFri, Nov 13, already passed')
    act(() => root.render(null))
    await show(settled({ state: 'denied', purchaseOrder: { ...ORDER, expectedOn: '2026-11-23', deliveryDays: 14 } }))
    expect(host.querySelector('[data-order-line]')!.textContent).toBe('3 items, $34,470, expected 14 days after approval')
  })
  test('a long one shows its first products with the whole total, and all of them in its panel', async () => {
    const lines = Array.from({ length: 14 }, (_, i) => line(`Item ${i + 1}`, null, 10, 100))
    await show(card({ ...ORDER, lines }))
    expect([table().length, table().at(-1)]).toEqual([12, ['Total', '140', '', '$140.00']])
    const more = host.querySelector<HTMLButtonElement>('[data-card-more] button')!
    expect(more.textContent).toBe('Show 4 more')
    await act(async () => { more.click() })
    await vi.waitFor(() => expect(table(document.querySelector('[role="dialog"]')!)).toHaveLength(16), { timeout: 10_000 })
  })
  test('made: one line and what became of it', async () => {
    await show(settled({ state: 'sent', result: orderReady(7, 'Kestrel Supply') }))
    expect(host.querySelector('[data-order-line]')!.textContent).toBe('3 items, $34,470, expected Mon, Nov 30')
    expect(host.querySelector('[data-order-rows]')).toBeNull()
    expect(host.querySelector('[data-card-outcome]')!.textContent).toBe('PO-7 is ready. Nothing was sent to Kestrel Supply.')
  })
  test('no word of it says it goes out, moves money or reaches anyone', () => {
    const states = (['waiting', 'approved', 'sending', 'sent', 'failed', 'needs_check', 'undone', 'denied', 'withdrawn', 'expired'] as const).map(state => settled({ state }))
    const answers = [...buttonsOf(card()), ...buttonsOf(settled({ state: 'needs_check', can: { ...card().can, approve: false, deny: false, resolve: true } }))]
    const said = [
      ...states.flatMap(c => [kickerOf(c), outcomeOf(c) ?? '', ...factsOf(c)]), ...answers.flatMap(b => [b.label, captionOf(card(), b.key).text]),
      ...(['approve', 'deny', 'withdraw', 'sent', 'failed'] as const).map(a => answeredToast(a, { shown: card() })), captionOf(card(), 'withdraw').text,
    ]
    for (const s of said) expect(s).not.toMatch(/\b(go|goes|going|went) out|money|customer|taken back\./i)
    expect(said).toContain('You said no. No order was made.')
    expect(said).toContain("It wasn't made")
  })
})
