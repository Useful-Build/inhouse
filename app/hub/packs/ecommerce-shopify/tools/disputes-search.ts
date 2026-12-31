import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { CAPS } from '../documents'
import { DISPUTES_SCOPE, permissionMissing, PROTECTED_CAPS, PROTECTED_LIMITS } from '../protected-documents'
import { DISPUTE_STATUSES } from '../scope/protected-reads'
import { cap, capNullable, enumValue, instant, money, nextCursor, nullableInstant, runProtected, within, zCursor, zId, zPage, type Cut } from '../shape'

const L = PROTECTED_LIMITS.disputes

// `all` is the tool's own word for no status filter: the fixed read then gets no status at all.
const STATUSES = [...DISPUTE_STATUSES, 'all'] as const

const input = z.strictObject({
  status: z.enum(STATUSES).optional().describe('needs_response (default): the store must still send evidence. under_review: evidence is in and the bank is deciding. won, lost, accepted: closed. all: every case.'),
  first: z.number().int().min(1).max(L.maxFirst).optional().describe(`Cases per page, 1 to ${L.maxFirst} (default ${L.defaultFirst}).`),
  after: zCursor.optional().describe('nextCursor from the previous page, with the same status.'),
})
type Input = z.infer<typeof input>

const parser = z.object({
  disputes: z.object({
    nodes: z.array(
      z.object({
        id: zId,
        status: z.string(),
        type: z.string(),
        initiatedAt: z.string(),
        evidenceDueBy: z.string().nullable(),
        evidenceSentOn: z.string().nullable(),
        finalizedOn: z.string().nullable(),
        amount: z.object({ amount: z.string(), currencyCode: z.string() }),
        reasonDetails: z.object({ reason: z.string(), networkReasonCode: z.string().nullable() }),
        order: z.object({ name: z.string() }).nullable(),
      }),
    ),
    pageInfo: zPage,
  }),
})
type Data = z.infer<typeof parser>

function map(d: Data, first: number) {
  const cut: Cut = { truncated: false }
  const items = within(d.disputes.nodes, first).map(n => ({
    id: n.id,
    status: enumValue(n.status),
    type: enumValue(n.type),
    openedAt: instant(n.initiatedAt),
    evidenceDueBy: nullableInstant(n.evidenceDueBy),
    evidenceSentOn: nullableInstant(n.evidenceSentOn),
    finalizedOn: nullableInstant(n.finalizedOn),
    amount: money(n.amount.amount, n.amount.currencyCode),
    reason: enumValue(n.reasonDetails.reason),
    networkReasonCode: capNullable(cut, n.reasonDetails.networkReasonCode, PROTECTED_CAPS.reasonCode),
    orderName: n.order === null ? null : cap(cut, n.order.name, CAPS.orderName),
  }))
  return { items, nextCursor: nextCursor(d.disputes.pageInfo), truncated: cut.truncated }
}

const argsFor = (i: Input) => {
  const status = i.status ?? 'needs_response'
  return { first: i.first ?? L.defaultFirst, ...(status === 'all' ? {} : { status }), ...(i.after === undefined ? {} : { after: i.after }) }
}

export const disputesSearch: ToolDef<Input> = {
  name: 'disputes_search',
  description:
    'List Shopify Payments chargebacks and inquiries, by default the ones still waiting for the store to respond. Each case: id, status (such as NEEDS_RESPONSE, UNDER_REVIEW, WON, LOST, ACCEPTED), ' +
    'type (CHARGEBACK or INQUIRY), openedAt, evidenceDueBy (the deadline to send evidence; null when none is set), evidenceSentOn, finalizedOn, amount, reason, networkReasonCode and orderName ' +
    "(null when the case isn't tied to an order). The order they come in isn't by deadline: read every page (nextCursor) before saying which is due first. " +
    'Only cases from Shopify Payments are here; another payment provider keeps its own. Nothing about the cardholder or the evidence is available.',
  needsScope: {
    scope: DISPUTES_SCOPE,
    description: `List Shopify Payments chargebacks and inquiries: each case's status, amount, reason, order and the deadline to send evidence. ${permissionMissing(DISPUTES_SCOPE)}`,
  },
  mode: 'read',
  input,
  run: (ctx, i) => {
    const args = argsFor(i)
    return runProtected(ctx, 'DisputesSearch', args, parser, d => map(d, args.first))
  },
}

export const disputesSearchParser = parser
export const disputesArgsFor = argsFor
