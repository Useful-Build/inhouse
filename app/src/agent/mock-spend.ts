// The demo's one card for a call that spends: an image to generate on a tool connected by address, with the price that
// tool quoted. Its words come from sample-data/actions.json; the title is made as the product makes it.
import actionsRaw from '@sample/actions.json'
import { plainToolCall } from '../../shared/plain-tool-call'
import { spendTitle } from '../../shared/spend'
import { instantOf } from '../lib/format'
import { demoAt } from './demo-clock'
import type { ActionCard } from './types'

/** How far ahead the demo's price stands: past any visit, so the card shows the price (a real quote lasts minutes). */
const DEMO_PRICE_MS = 30 * 86_400_000

/** The card as the signed-in admin's agent asks it, with Approve and No only: every spend asks. */
export function spendRow(askedBy: string) {
  const s = actionsRaw.spend, makes = 'image' as const, askedAt = demoAt(s.askedAt)
  const { what, model, count, credits, balance, after } = s
  const can: ActionCard['can'] = { allowOnce: false, alwaysAllow: false, approve: true, deny: true, undo: false, resolve: false, withdraw: false }
  const card: ActionCard = {
    id: s.id, rev: 1, kind: 'exact', state: 'waiting', title: spendTitle({ makes, count }, { tool: s.connection.label })!, lines: s.lines, tool: s.connection, records: 1, reachesCustomer: false,
    reversible: false, guardrail: 'unreviewed', reviewed: true, chatId: null, askedBy, askedAt, serverNow: askedAt, can, nudgeAlways: false, approverKind: 'person',
    plain: plainToolCall(s.tool, { slug: s.connection.accountId.slice(4), label: s.connection.label }),
    spend: { makes, what, model, count, price: { credits, balance, after, until: instantOf(askedAt.ms + DEMO_PRICE_MS) } },
  }
  return { sendAtMs: null, items: [], waitingCan: can, only: 'admin' as const, card }
}
