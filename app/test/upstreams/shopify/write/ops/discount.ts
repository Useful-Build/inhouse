// The fake's discount codes: the lookup by code (any case) and the two mutations, a percent code made and any code ended,
// under the operation names the hub sends. Strict as Shopify's input is: every field the hub sends and no other. A code the
// fake doesn't hold reads null; a code taken in any case is refused as `TAKEN`. Ending one leaves it in the store. It has no
// clock, so a code it makes reads active. Each needs its discounts permission. No npm packages (bundled into the hub's test build).
import type { FakeShopifyWriteUpstream } from '../server.js'
import { obj, type FakeWriteOp } from './types.js'

/** `terms`: what a percent or amount discount answers beyond the rest; null for the other kinds. */
export type FakeDiscount = {
  id: string
  code: string
  type: 'DiscountCodeBasic' | 'DiscountCodeBxgy' | 'DiscountCodeFreeShipping' | 'DiscountCodeApp'
  status: 'ACTIVE' | 'SCHEDULED' | 'EXPIRED'
  startsAt: string
  endsAt: string | null
  usageLimit: number | null
  oncePerCustomer: boolean
  uses: number
  /** How many codes the discount has, this one included. */
  codes: number
  terms: { percentage: number; combines: boolean } | null
}

const id = (n: number) => `gid://shopify/DiscountCodeNode/${n}`
/** An active code with its uses, an ended one, one of a discount with three codes and a free shipping one (all invented). */
export const startDiscounts = (): FakeDiscount[] => [
  { id: id(901), code: 'WELCOME10', type: 'DiscountCodeBasic', status: 'ACTIVE', startsAt: '2026-01-01T00:00:00Z', endsAt: '2027-01-31T22:59:00Z', usageLimit: 1000, oncePerCustomer: true, uses: 214, codes: 1, terms: { percentage: 0.1, combines: false } },
  { id: id(902), code: 'SPRING10', type: 'DiscountCodeBasic', status: 'EXPIRED', startsAt: '2026-03-01T00:00:00Z', endsAt: '2026-04-01T00:00:00Z', usageLimit: 500, oncePerCustomer: true, uses: 31, codes: 1, terms: { percentage: 0.1, combines: false } },
  { id: id(903), code: 'PARTNER-A', type: 'DiscountCodeBasic', status: 'ACTIVE', startsAt: '2026-01-01T00:00:00Z', endsAt: null, usageLimit: null, oncePerCustomer: false, uses: 5, codes: 3, terms: { percentage: 0.15, combines: true } },
  { id: id(904), code: 'FREESHIP', type: 'DiscountCodeFreeShipping', status: 'ACTIVE', startsAt: '2026-01-01T00:00:00Z', endsAt: null, usageLimit: null, oncePerCustomer: false, uses: 0, codes: 1, terms: null },
]

const COMMON = 'status startsAt endsAt usageLimit appliesOncePerCustomer asyncUsageCount codesCount { count }'
const under = (fake: FakeShopifyWriteUpstream, code: unknown) => fake.discounts.find(d => d.code.toLowerCase() === String(code).toLowerCase())
const refused = (root: string, field: string[], code: string, message: string) => ({ [root]: { codeDiscountNode: null, userErrors: [{ field, code, message }] } })

export const fakeDiscountByCode: FakeWriteOp<'shopify.discount.by_code'> = {
  key: 'shopify.discount.by_code',
  kind: 'query',
  name: 'DiscountByCode',
  document: () => `query DiscountByCode($code: String!) { codeDiscountNodeByCode(code: $code) { id codeDiscount { __typename
    ... on DiscountCodeBasic { ${COMMON} combinesWith { orderDiscounts productDiscounts shippingDiscounts } context { __typename } minimumRequirement { __typename }
      customerGets { items { __typename } value { __typename ... on DiscountPercentage { percentage } } } }
    ... on DiscountCodeBxgy { ${COMMON} } ... on DiscountCodeFreeShipping { ${COMMON} } ... on DiscountCodeApp { ${COMMON} } } } }`,
  root: 'codeDiscountNodeByCode',
  cost: () => 6,
  needs: 'read_discounts',
  run(fake, v) {
    const d = under(fake, v.code)
    if (!d) return { codeDiscountNodeByCode: null }
    const c = d.terms?.combines ?? false
    return {
      codeDiscountNodeByCode: {
        id: d.id,
        codeDiscount: {
          __typename: d.type, status: d.status, startsAt: d.startsAt, endsAt: d.endsAt, usageLimit: d.usageLimit, appliesOncePerCustomer: d.oncePerCustomer,
          asyncUsageCount: d.uses, codesCount: { count: d.codes },
          ...(d.terms === null ? {} : {
            combinesWith: { orderDiscounts: c, productDiscounts: c, shippingDiscounts: c }, context: { __typename: 'DiscountBuyerSelectionAll' }, minimumRequirement: null,
            customerGets: { items: { __typename: 'AllDiscountItems' }, value: { __typename: 'DiscountPercentage', percentage: d.terms.percentage } },
          }),
        },
      },
    }
  },
}

/** The exact input the hub sends, with everything but the terms fixed: any other shape is refused. */
function terms(input: Record<string, unknown>): { code: string; percentage: number; startsAt: string; endsAt: string; usageLimit: number; once: boolean } | null {
  const { title, code, startsAt, endsAt, usageLimit, appliesOncePerCustomer: once, ...rest } = input
  const percentage = obj(obj(rest.customerGets).value).percentage
  const fixed = JSON.stringify(rest) === JSON.stringify({
    context: { all: 'ALL' }, customerGets: { value: { percentage }, items: { all: true } },
    combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false },
  })
  return fixed && typeof code === 'string' && title === code && typeof percentage === 'number' && percentage > 0 && percentage <= 1
    && typeof startsAt === 'string' && typeof endsAt === 'string' && typeof usageLimit === 'number' && typeof once === 'boolean'
    ? { code, percentage, startsAt, endsAt, usageLimit, once } : null
}

export const fakeDiscountCreate: FakeWriteOp<'shopify.discount.create'> = {
  key: 'shopify.discount.create',
  kind: 'mutation',
  name: 'DiscountCreate',
  document: () => 'mutation DiscountCreate($discount: DiscountCodeBasicInput!) { discountCodeBasicCreate(basicCodeDiscount: $discount) { codeDiscountNode { id } userErrors { field code message } } }',
  root: 'discountCodeBasicCreate',
  cost: () => 10,
  needs: 'write_discounts',
  run(fake, variables, refuse) {
    const no = (field: string, code: string, message: string) => refused('discountCodeBasicCreate', ['basicCodeDiscount', field], code, message)
    if (refuse) return no('code', 'INVALID', 'Refused by fake write upstream (discountCodeBasicCreate)')
    const t = terms(obj(variables.discount))
    if (t === null) return no('title', 'INVALID', 'Not accepted by the fake')
    if (under(fake, t.code)) return no('code', 'TAKEN', 'Code must be unique. Please try a different code.')
    if (Date.parse(t.endsAt) <= Date.parse(t.startsAt)) return no('endsAt', 'END_DATE_BEFORE_START_DATE', 'Ends at needs to be after starts at')
    const made: FakeDiscount = {
      id: id(1000 + fake.discounts.length), code: t.code, type: 'DiscountCodeBasic', status: 'ACTIVE', startsAt: t.startsAt, endsAt: t.endsAt, usageLimit: t.usageLimit,
      oncePerCustomer: t.once, uses: 0, codes: 1, terms: { percentage: t.percentage, combines: false },
    }
    fake.discounts.push(made)
    return { discountCodeBasicCreate: { codeDiscountNode: { id: made.id }, userErrors: [] } }
  },
}

export const fakeDiscountEnd: FakeWriteOp<'shopify.discount.end'> = {
  key: 'shopify.discount.end',
  kind: 'mutation',
  name: 'DiscountEnd',
  document: () => 'mutation DiscountEnd($id: ID!) { discountCodeDeactivate(id: $id) { codeDiscountNode { id } userErrors { field code message } } }',
  root: 'discountCodeDeactivate',
  cost: () => 10,
  needs: 'write_discounts',
  run(fake, variables, refuse) {
    if (refuse) return refused('discountCodeDeactivate', ['id'], 'INVALID', 'Refused by fake write upstream (discountCodeDeactivate)')
    const d = fake.discounts.find(x => x.id === variables.id)
    if (!d) return refused('discountCodeDeactivate', ['id'], 'INVALID', 'Code discount does not exist.')
    d.status = 'EXPIRED'
    return { discountCodeDeactivate: { codeDiscountNode: { id: d.id }, userErrors: [] } }
  },
}
