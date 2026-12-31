import { z } from 'zod'
import { scopeMissing } from '../../../index/errors'
import type { ToolContext, ToolDef } from '../../../registry/registry'
import { CAPS, DISCOUNT_BY_CODE, DISCOUNTS_SCOPE, DISCOUNTS_SEARCH, LIMITS, type Clause } from '../documents'
import { buildQuery } from '../search'
import { cap, fail, instant, money, nextCursor, nullableInstant, runQuery, within, zCount, zCursor, zPage, type Cut } from '../shape'

const L = LIMITS.discountsSearch
/** Shopify's word for each state: a code that was turned off or ran out of time is `EXPIRED`. */
const STATUS = { active: 'ACTIVE', scheduled: 'SCHEDULED', ended: 'EXPIRED' } as const
const STATUSES = ['active', 'scheduled', 'ended'] as const
const KINDS = { DiscountCodeBasic: 'percent', DiscountCodeBxgy: 'buy_x_get_y', DiscountCodeFreeShipping: 'free_shipping', DiscountCodeApp: 'app' } as const

const input = z.strictObject({
  status: z.enum(STATUSES).optional().describe('Only codes in this state.'),
  code: z.string().regex(/^[^\p{C}\p{Zl}\p{Zp}]{1,100}$/u).optional().describe('One code, in full; upper or lower case.'),
  first: z.number().int().min(1).max(L.maxFirst).optional().describe(`Codes per page, 1 to ${L.maxFirst} (default ${L.defaultFirst}).`),
  after: zCursor.optional().describe('nextCursor from the previous page, with the same filters.'),
})
type Input = z.infer<typeof input>

const zDiscount = z.object({
  __typename: z.enum(['DiscountCodeBasic', 'DiscountCodeBxgy', 'DiscountCodeFreeShipping', 'DiscountCodeApp']),
  status: z.enum(['ACTIVE', 'SCHEDULED', 'EXPIRED']),
  startsAt: z.string(),
  endsAt: z.string().nullable(),
  usageLimit: zCount.nullable(),
  appliesOncePerCustomer: z.boolean(),
  asyncUsageCount: zCount,
  codesCount: z.object({ count: zCount }).nullable(),
  codes: z.object({ nodes: z.array(z.object({ code: z.string() })) }),
  // A percent or amount discount alone answers it, one or the other.
  customerGets: z.object({ value: z.object({
    percentage: z.number().min(0).max(1).optional(),
    amount: z.object({ amount: z.string(), currencyCode: z.string() }).optional(),
  }) }).optional(),
})
const parser = z.object({ discountNodes: z.object({ nodes: z.array(z.object({ discount: zDiscount })), pageInfo: zPage }) })
const byCodeParser = z.object({ codeDiscountNodeByCode: z.object({ codeDiscount: zDiscount }).nullable() })

export function variablesFor(i: Input): Record<string, unknown> {
  const clauses: Clause[] = [{ kind: 'eq', field: 'method', value: 'code' }]
  if (i.status !== undefined) clauses.push({ kind: 'eq', field: 'status', value: STATUS[i.status].toLowerCase() })
  return { first: i.first ?? L.defaultFirst, ...(i.after === undefined ? {} : { after: i.after }), query: buildQuery(clauses) }
}

/** `asked`: the code a lookup was for, which may be any of the discount's codes, not only its first. */
function row(x: z.infer<typeof zDiscount>, asked?: string) {
  const cut: Cut = { truncated: false }
  const { percentage, amount } = x.customerGets?.value ?? {}
  const own = x.codes.nodes[0]?.code ?? fail('a discount with no code')
  return {
    code: cap(cut, asked === undefined || asked.toLowerCase() === own.toLowerCase() ? own : asked, CAPS.discountCode),
    moreCodes: Math.max(0, (x.codesCount?.count ?? 1) - 1),
    status: STATUSES.find(s => STATUS[s] === x.status) ?? fail('status'),
    kind: amount === undefined ? KINDS[x.__typename] : 'amount',
    percentOff: percentage === undefined ? null : Math.round(percentage * 10_000) / 100,
    amountOff: amount === undefined ? null : money(amount.amount, amount.currencyCode),
    startsAt: instant(x.startsAt),
    endsAt: nullableInstant(x.endsAt),
    uses: x.asyncUsageCount,
    usageLimit: x.usageLimit,
    oncePerCustomer: x.appliesOncePerCustomer,
    truncated: cut.truncated,
  }
}

function one(ctx: ToolContext, code: string, status: Input['status']) {
  return runQuery(ctx, DISCOUNT_BY_CODE, { code }, byCodeParser, d => {
    const found = d.codeDiscountNodeByCode === null ? [] : [row(d.codeDiscountNodeByCode.codeDiscount, code)]
    return { items: found.filter(r => status === undefined || r.status === status), nextCursor: null }
  })
}

function list(ctx: ToolContext, i: Input) {
  const first = i.first ?? L.defaultFirst
  return runQuery(ctx, DISCOUNTS_SEARCH, variablesFor(i), parser, d => ({
    items: within(d.discountNodes.nodes, first).map(n => row(n.discount)),
    nextCursor: nextCursor(d.discountNodes.pageInfo),
  }))
}

/** `permission`: said while the connection can't read codes; empty once it can. */
const describe = (permission: string): string =>
  `List the store's discount codes, newest first. ${permission}Filters (all optional): status (active, scheduled, ended) and code (one code in full; on its own, an empty list means the store doesn't have it). ` +
  `Returns at most \`first\` codes (1 to ${L.maxFirst}, default ${L.defaultFirst}) and nextCursor; pass it as \`after\` with the same filters for the next page. ` +
  'Each: code, status, kind (percent, amount, buy_x_get_y, free_shipping, app), percentOff or amountOff in minor units, startsAt, endsAt (null: no end), ' +
  'uses so far (it can run a little behind the orders), usageLimit in all (null: no limit), oncePerCustomer and moreCodes (how many other codes share the ' +
  'same discount and end with it). Automatic discounts, which need no code, aren\'t in it. Which customers a code is for is never available.'

export const discountsSearch: ToolDef<Input> = {
  name: 'discounts_search',
  description: describe(`The store hasn't given Inhouse the ${DISCOUNTS_SCOPE} permission yet, so this answers nothing until an Admin adds it to Inhouse's Shopify app, and then it can take up to half a day to show here: tell the person that. `),
  withScope: { scope: DISCOUNTS_SCOPE, description: describe('') },
  mode: 'read',
  input,
  run: async (ctx, i) => {
    const r = await (i.code === undefined ? list(ctx, i) : one(ctx, i.code, i.status))
    // Shopify's refusal, by the permission it is for: the plain rejection would read as a bad request.
    return !r.ok && r.error.code === 'upstream_rejected' && r.error.message.includes('ACCESS_DENIED') ? scopeMissing(DISCOUNTS_SCOPE) : r
  },
}

export { byCodeParser as discountByCodeParser, parser as discountsSearchParser }
