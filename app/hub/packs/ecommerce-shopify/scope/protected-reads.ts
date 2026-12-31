// The Shopify connector's own fixed reads, as the SignIn sends them (signin/provider.ts `ProtectedRead`): a name and
// checked arguments in, one of protected-documents.ts' documents and its variables out. No caller's document or query
// text is ever part of what is sent: an email or an order name sits inside one quoted search value, a dispute status is
// a word from a closed list, and the ShopifyQL is built from closed lists (shopifyql.ts).
// A read that names a customer is refused here, inside the account's SignIn, unless the call carries the product's word
// that it may read customer details. So the block holds for every caller of the SignIn, not only for the tool above it.
import { z } from 'zod'
import type { ProtectedRead } from '../../../signin/provider'
import { ANALYTICS_QUERY, CUSTOMER_BY_EMAIL, CUSTOMER_BY_ORDER, CUSTOMER_OPERATIONS, DISPUTES_SEARCH, PROTECTED_CAPS, PROTECTED_LIMITS, type ProtectedOperation } from '../protected-documents'
import { quoteValue } from '../search'
import { CURSOR } from '../shape'
import { AnalyticsSpecSchema, buildShopifyQl } from './shopifyql'

/** One address, no spaces or quotes: it is sent inside a quoted search value (search.ts `quoteValue` escapes the rest). */
export const CUSTOMER_EMAIL = /^[^\s@"\\]{1,64}@[^\s@"\\]{1,190}$/
/** An order name as the order tools take it. */
export const ORDER_NAME = /^#?[A-Za-z0-9-]{1,32}$/

/** A dispute's status as the search filter reads it. Docs read 2026-12-31: .../queries/disputes (`status:needs_response`). */
export const DISPUTE_STATUSES = ['needs_response', 'under_review', 'won', 'lost', 'accepted'] as const

const customerByEmail = z.strictObject({ email: z.string().max(PROTECTED_CAPS.email).regex(CUSTOMER_EMAIL) })
const customerByOrder = z.strictObject({ orderName: z.string().regex(ORDER_NAME) })
const disputesSearch = z.strictObject({
  status: z.enum(DISPUTE_STATUSES).optional(),
  first: z.number().int().min(1).max(PROTECTED_LIMITS.disputes.maxFirst),
  after: z.string().regex(CURSOR).optional(),
})

type Read<A> = { document: string; args: z.ZodType<A>; variables(args: A): Record<string, unknown> }
const read = <A>(r: Read<A>): Read<unknown> => r as Read<unknown>

const READS: Readonly<Record<ProtectedOperation, Read<unknown>>> = {
  CustomerByEmail: read({ document: CUSTOMER_BY_EMAIL, args: customerByEmail, variables: a => ({ query: `email:${quoteValue(a.email)}` }) }),
  CustomerByOrder: read({ document: CUSTOMER_BY_ORDER, args: customerByOrder, variables: a => ({ query: `name:${quoteValue(a.orderName)}` }) }),
  DisputesSearch: read({
    document: DISPUTES_SEARCH,
    args: disputesSearch,
    variables: a => ({ first: a.first, ...(a.after === undefined ? {} : { after: a.after }), ...(a.status === undefined ? {} : { query: `status:${a.status}` }) }),
  }),
  AnalyticsQuery: read({ document: ANALYTICS_QUERY, args: AnalyticsSpecSchema, variables: a => ({ query: buildShopifyQl(a) }) }),
}

export function shopifyProtectedRead(name: string, args: unknown, policy: { customerDetails: boolean }): ProtectedRead {
  if (!Object.hasOwn(READS, name)) return { ok: false, why: 'unknown' }
  const operation = name as ProtectedOperation
  // Before the arguments are looked at: a blocked call gets one answer whatever it asked.
  if (CUSTOMER_OPERATIONS.includes(operation) && policy.customerDetails !== true) return { ok: false, why: 'blocked' }
  const r = READS[operation]
  const parsed = r.args.safeParse(args)
  if (!parsed.success) return { ok: false, why: 'args' }
  return { ok: true, document: r.document, variables: r.variables(parsed.data) }
}
