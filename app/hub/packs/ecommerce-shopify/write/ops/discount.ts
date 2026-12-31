// Discount codes: `shopify.discount.create` (percent off, everything in the store, every customer) and
// `shopify.discount.end`, both `write_discounts` (an optional scope), which includes `read_discounts`.
// Neither mutation takes an idempotency key, so each reads the code first and, after a send with no clear answer, once more:
// - create is refused, `sent: 'no'`, when the code is there already (`code_exists` with these terms, `code_taken` with any
//   others; Shopify's own `TAKEN` for one made in between) or its end has passed since it was asked for (`end_passed`);
// - end is refused when no discount has the code (`code_missing`), it has ended (`code_ended`) or the discount has more codes
//   than this one (`code_shared`: Shopify ends the discount, and every code on it with it).
//
// Docs read 2026-12-31 (Admin GraphQL 2026-10):
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/discountCodeBasicCreate and .../input-objects/DiscountCodeBasicInput
//   (`context`, `customerGets.value.percentage` from 0.00 to 1.00, `combinesWith`)
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/discountCodeDeactivate (the discount stays in the store)
// - https://shopify.dev/docs/api/admin-graphql/latest/queries/codeDiscountNodeByCode (any case; null when there is none)
// - https://shopify.dev/docs/api/admin-graphql/latest/unions/DiscountCode, .../enums/DiscountStatus, .../enums/DiscountErrorCode
import { z } from 'zod'
import type { CardDiscountFacts, WriteResult } from '../../../../index/contract'
import { hubError, lookupError } from '../../../../index/errors'
import { writeErr, type LookupDoc } from '../provider'
import { rootOutcome, type LookupVerdict, type ShopifyWriteOp } from './types'

export const DISCOUNTS_WRITE_SCOPE = 'write_discounts'
const NODE_GID = /^gid:\/\/shopify\/DiscountCodeNode\/[1-9]\d{0,19}$/
/** A code Inhouse makes: letters, digits, hyphens and underscores, so a person can type it and a link can carry it. */
const NEW_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/
/** A code already in the store may hold more: any printable characters on one line. */
const ANY_CODE = /^[^\p{C}\p{Zl}\p{Zp}]{1,100}$/u
const zInstant = z.iso.datetime({ offset: true })

export const DiscountCreateArgsSchema = z.strictObject({
  code: z.string().regex(NEW_CODE),
  percentOff: z.int().min(1).max(100),
  startsAt: zInstant.optional(),
  endsAt: zInstant,
  usageLimit: z.int().min(1).max(10_000),
  oncePerCustomer: z.boolean().optional(),
})
export type DiscountCreateArgs = z.infer<typeof DiscountCreateArgsSchema>
export const DiscountEndArgsSchema = z.strictObject({ code: z.string().regex(ANY_CODE) })
export type DiscountEndArgs = z.infer<typeof DiscountEndArgsSchema>

const COMMON = 'status startsAt endsAt usageLimit appliesOncePerCustomer asyncUsageCount codesCount { count }'
/** Who a discount is for is read by its type alone, never by name: its members are customers. */
export const DISCOUNT_BY_CODE_QUERY = `query DiscountByCode($code: String!) {
  codeDiscountNodeByCode(code: $code) {
    id
    codeDiscount {
      __typename
      ... on DiscountCodeBasic {
        ${COMMON}
        combinesWith { orderDiscounts productDiscounts shippingDiscounts }
        context { __typename }
        minimumRequirement { __typename }
        customerGets { items { __typename } value { __typename ... on DiscountPercentage { percentage } } }
      }
      ... on DiscountCodeBxgy { ${COMMON} }
      ... on DiscountCodeFreeShipping { ${COMMON} }
      ... on DiscountCodeApp { ${COMMON} }
    }
  }
}`
export const discountDoc = (code: string): LookupDoc => ({ query: DISCOUNT_BY_CODE_QUERY, variables: { code } })

const zType = z.object({ __typename: z.string() })
const zDiscount = z.object({
  status: z.enum(['ACTIVE', 'EXPIRED', 'SCHEDULED']),
  startsAt: zInstant,
  endsAt: zInstant.nullable(),
  usageLimit: z.int().min(0).nullable(),
  appliesOncePerCustomer: z.boolean(),
  asyncUsageCount: z.int().min(0),
  codesCount: z.object({ count: z.int().min(0) }).nullable(),
  // A percent or amount discount answers these as well.
  combinesWith: z.object({ orderDiscounts: z.boolean(), productDiscounts: z.boolean(), shippingDiscounts: z.boolean() }).optional(),
  context: zType.optional(),
  minimumRequirement: zType.nullable().optional(),
  customerGets: z.object({ items: zType, value: z.object({ __typename: z.string(), percentage: z.number().min(0).max(1).optional() }) }).optional(),
})
const zNode = z.object({ id: z.string().regex(NODE_GID), codeDiscount: zDiscount })
type Discount = z.infer<typeof zDiscount>
type Found = z.infer<typeof zNode>

/** The discount the store has under the code: null when there is none, undefined when the answer doesn't read. */
function read(data: Record<string, unknown>): Found | null | undefined {
  if (data.codeDiscountNodeByCode === null) return null
  const parsed = zNode.safeParse(data.codeDiscountNodeByCode)
  return parsed.success ? parsed.data : undefined
}

const percentOf = (d: Discount): number | null => {
  const p = d.customerGets?.value.percentage
  return p === undefined ? null : Math.round(p * 10_000) / 100
}
/** Shopify keeps whole seconds. */
const sameSecond = (a: string, b: string): boolean => Math.floor(Date.parse(a) / 1000) === Math.floor(Date.parse(b) / 1000)

/** Whether `d` is the code as it was approved, to the last term. With no start asked for, any start that has come. */
function asAsked(d: Discount, a: DiscountCreateArgs, nowMs: number): boolean {
  return d.status !== 'EXPIRED' && percentOf(d) === a.percentOff
    && d.endsAt !== null && sameSecond(d.endsAt, a.endsAt)
    && (a.startsAt === undefined ? Date.parse(d.startsAt) <= nowMs : sameSecond(d.startsAt, a.startsAt))
    && d.usageLimit === a.usageLimit && d.appliesOncePerCustomer === (a.oncePerCustomer ?? true)
    && d.combinesWith !== undefined && !Object.values(d.combinesWith).some(on => on)
    && d.context?.__typename === 'DiscountBuyerSelectionAll' && d.minimumRequirement === null
    && d.customerGets?.items.__typename === 'AllDiscountItems'
}

const refuse = (detail: string): LookupVerdict<never> => ({ ok: false, result: { ok: false, error: hubError('upstream_rejected', detail), sent: 'no' } })
const unread: LookupVerdict<never> = { ok: false, result: { ok: false, error: lookupError('upstream_unavailable', 'shape'), sent: 'no' } }
const isNode = (n: unknown): boolean => typeof n === 'object' && n !== null && NODE_GID.test(String((n as { id?: unknown }).id))
const finish = (outcome: ReturnType<typeof rootOutcome>, ref: string): WriteResult =>
  outcome === 'done' ? { ok: true, value: { ref } } : outcome === 'refused' ? writeErr('upstream_rejected', 'no') : writeErr('upstream_unavailable', 'unknown')

const createdRef = (a: DiscountCreateArgs) => `discount code ${a.code} created, ${a.percentOff}% off`

export const discountCreate: ShopifyWriteOp<DiscountCreateArgs, null> & { key: 'shopify.discount.create' } = {
  key: 'shopify.discount.create',
  scope: DISCOUNTS_WRITE_SCOPE,
  idempotent: false,
  args: DiscountCreateArgsSchema,
  lookup: {
    document: a => discountDoc(a.code),
    decide(data, a, _granted, nowMs) {
      const found = read(data)
      if (found === undefined) return unread
      if (found !== null) return refuse(asAsked(found.codeDiscount, a, nowMs) ? 'code_exists' : 'code_taken')
      return Date.parse(a.endsAt) <= nowMs ? refuse('end_passed') : { ok: true, value: null }
    },
  },
  document: (a, { nowMs }) => ({
    query: `mutation DiscountCreate($discount: DiscountCodeBasicInput!) {
  discountCodeBasicCreate(basicCodeDiscount: $discount) {
    codeDiscountNode {
      id
    }
    userErrors {
      field
      code
      message
    }
  }
}`,
    variables: {
      discount: {
        title: a.code,
        code: a.code,
        startsAt: a.startsAt ?? new Date(nowMs).toISOString(),
        endsAt: a.endsAt,
        context: { all: 'ALL' },
        customerGets: { value: { percentage: a.percentOff / 100 }, items: { all: true } },
        usageLimit: a.usageLimit,
        appliesOncePerCustomer: a.oncePerCustomer ?? true,
        combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false },
      },
    },
  }),
  read(data, a) {
    const outcome = rootOutcome(data.discountCodeBasicCreate, 'codeDiscountNode', isNode)
    if (outcome === 'refused' && (data.discountCodeBasicCreate as { userErrors: { code?: unknown }[] }).userErrors.some(e => e?.code === 'TAKEN')) return writeErr('upstream_rejected', 'no', 'code_taken')
    return finish(outcome, createdRef(a))
  },
  confirm: {
    document: a => discountDoc(a.code),
    done(data, a, _looked, nowMs) {
      const found = read(data)
      return found && asAsked(found.codeDiscount, a, nowMs) ? createdRef(a) : null
    },
  },
}

const endedRef = (a: DiscountEndArgs) => `discount code ${a.code} ended`

export const discountEnd: ShopifyWriteOp<DiscountEndArgs, { id: string }> & { key: 'shopify.discount.end' } = {
  key: 'shopify.discount.end',
  scope: DISCOUNTS_WRITE_SCOPE,
  idempotent: false,
  args: DiscountEndArgsSchema,
  lookup: {
    document: a => discountDoc(a.code),
    decide(data) {
      const found = read(data)
      if (found === undefined) return unread
      if (found === null) return refuse('code_missing')
      if (found.codeDiscount.status === 'EXPIRED') return refuse('code_ended')
      return found.codeDiscount.codesCount?.count === 1 ? { ok: true, value: { id: found.id } } : refuse('code_shared')
    },
  },
  document: (_a, { looked }) => ({
    query: `mutation DiscountEnd($id: ID!) {
  discountCodeDeactivate(id: $id) {
    codeDiscountNode {
      id
    }
    userErrors {
      field
      code
      message
    }
  }
}`,
    variables: { id: looked.id },
  }),
  read: (data, a, looked) => finish(rootOutcome(data.discountCodeDeactivate, 'codeDiscountNode', n => (n as { id?: unknown } | null)?.id === looked.id), endedRef(a)),
  confirm: {
    document: a => discountDoc(a.code),
    done(data, a, looked) {
      const found = read(data)
      return found?.id === looked.id && found.codeDiscount.status === 'EXPIRED' ? endedRef(a) : null
    },
  },
}

const STATE = { ACTIVE: 'active', SCHEDULED: 'scheduled', EXPIRED: 'ended' } as const

/** What a card says of the code before a person is asked; null when the answer doesn't read. */
export function discountFacts(data: Record<string, unknown>): CardDiscountFacts | null {
  const found = read(data)
  if (!found) return found === null ? { state: 'missing' } : null
  const d = found.codeDiscount
  return {
    state: STATE[d.status], percent: percentOf(d), endsAtMs: d.endsAt === null ? null : Date.parse(d.endsAt),
    uses: d.asyncUsageCount, usageLimit: d.usageLimit, shared: d.codesCount?.count !== 1,
  }
}
