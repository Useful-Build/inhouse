// The demo's purchase order: the card a fix of a low stock card proposes, in the server's words (shared/purchase-order.ts).
import { arrivesOn, orderCard, orderReady, orderUnits } from '../../shared/purchase-order'
import { plusDays } from '../../shared/reorder'
import { cardWords, instantOf, moneyOf } from '../lib/format'
import { demoDateOf } from './demo-clock'
import type { ActionCard } from './types'

/** An order as the sample data writes it: `each` in dollars, `inDays` until the stock should arrive. */
export interface ProposedOrder { supplier: string; inDays: number; lines: { title: string; sku: string; quantity: number; each: number }[] }

const WORDS = cardWords({ locale: 'en-US', timeZone: 'UTC' })
/** What the card says once the order is made at `atMs`. */
export const orderMade = (o: NonNullable<ActionCard['purchaseOrder']>, atMs: number): string => orderReady(1, o.supplier, WORDS.day(arrivesOn(o, demoDateOf(instantOf(atMs)))))

/** The card as the signed-in person's agent asks it, with Approve and No only: every order asks. */
export function orderRow(o: ProposedOrder, own: { id: string; chatId: string; askedBy: string; atMs: number }) {
  const { atMs, ...ids } = own
  const askedAt = instantOf(atMs)
  const purchaseOrder = {
    supplier: o.supplier, currency: 'USD', expectedOn: plusDays(demoDateOf(askedAt), o.inDays), deliveryDays: o.inDays,
    lines: o.lines.map(({ title, sku, quantity, each }) => ({ title, sku, quantity, unitCost: moneyOf(each, 'USD').minor })),
  }
  if (orderUnits(purchaseOrder) === 0) throw new Error('Sample data: a purchase order with nothing on it.')
  const can: ActionCard['can'] = { allowOnce: false, alwaysAllow: false, approve: true, deny: true, undo: false, resolve: false, withdraw: false }
  const card: ActionCard = {
    ...ids, rev: 1, kind: 'exact', state: 'waiting', ...orderCard(purchaseOrder, WORDS), tool: { accountId: 'inhouse', label: 'Inhouse' }, records: 1,
    reachesCustomer: false, reversible: true, guardrail: 'money', askedAt, serverNow: askedAt, can, nudgeAlways: false, approverKind: 'person', purchaseOrder,
  }
  return { sendAtMs: null, items: [], waitingCan: can, card }
}
