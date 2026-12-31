// Code mode's own query goes through SignIn.query's prepareRead before any token is opened, so widenQuery and
// widenSearchBounds must never throw on a document the field check passed. Failure modes: a bound at the first or last
// instant the query grammar holds rounds past the 4-digit year; a literal, variable value or variable default throws
// while widening.
import fc from 'fast-check'
import { test } from '@fast-check/vitest'
import { expect } from 'vitest'
import type { Clause, EqClause, EqField } from '../documents'
import { buildQuery } from '../search'
import { checkShopifyFields } from './fields'
import type { SearchRoot } from './search-query'
import { widenQuery, widenSearchBounds } from './widen-bounds'

const VALUE = fc.stringMatching(/^[A-Za-z0-9 _.:+@-]{0,12}$/)
const EQ_KEYS: Record<SearchRoot, EqField[]> = {
  orders: ['financial_status', 'fulfillment_status', 'return_status', 'sku', 'name', 'status', 'id'],
  products: ['status', 'sku', 'id'],
  productVariants: ['sku'],
  collections: ['id'],
  discountNodes: ['method', 'status'],
}
const INSTANT_EDGE = ['0000-01-01T00:00:00Z', '0000-01-01T00:00:30Z', '9999-12-31T23:59:00Z', '9999-12-31T23:59:30Z', '9999-12-31T23:59:59Z']
const LAST_MS = 253_402_300_799_000

const instant = fc.oneof(
  fc.constantFrom(...INSTANT_EDGE),
  fc.integer({ min: 0, max: LAST_MS }).map(ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')),
)

const eqClause = (root: SearchRoot, allowNegate = true): fc.Arbitrary<EqClause> =>
  fc
    .record({ field: fc.constantFrom(...EQ_KEYS[root]), value: VALUE, negate: allowNegate ? fc.boolean() : fc.constant(false) })
    .map(({ field, value, negate }) => (negate ? { kind: 'eq', field, value, negate: true } : { kind: 'eq', field, value }))

function queryFor(root: SearchRoot): fc.Arbitrary<string> {
  const eq = eqClause(root)
  const clauses: fc.Arbitrary<Clause>[] = [
    eq,
    fc.array(eqClause(root, false), { minLength: 2, maxLength: 3 }).map(of => ({ kind: 'any', of })),
  ]
  if (root === 'orders') {
    clauses.push(
      fc
        .record({ field: fc.constantFrom('processed_at' as const, 'updated_at' as const), op: fc.constantFrom('>=' as const, '<' as const), at: instant })
        .map(({ field, op, at }): Clause => ({ kind: 'range', field, op, at })),
    )
  }
  if (root === 'products') {
    clauses.push(VALUE.map((value): Clause => ({ kind: 'phrase', value })))
    clauses.push(fc.integer({ min: -1_000_000, max: 1_000_000 }).map((value): Clause => ({ kind: 'below', field: 'inventory_total', value })))
  }
  return fc.array(fc.oneof(...clauses), { minLength: 1, maxLength: 4 }).map(cs => buildQuery(cs)!)
}

/** A field the check lets each root read: a discount's own id isn't one. */
const NODE: Record<SearchRoot, string> = { orders: 'id', products: 'id', productVariants: 'id', collections: 'id', discountNodes: 'discount { __typename }' }

const docFor = (root: SearchRoot, q: string, form: number): { doc: string; variables: Record<string, unknown> | undefined } => {
  const lit = JSON.stringify(q)
  if (form === 0) return { doc: `query { ${root}(first: 5, query: ${lit}) { nodes { ${NODE[root]} } } }`, variables: undefined }
  if (form === 1) return { doc: `query($q: String) { ${root}(first: 5, query: $q) { nodes { ${NODE[root]} } } }`, variables: { q } }
  return { doc: `query($q: String = ${lit}) { ${root}(first: 5, query: $q) { nodes { ${NODE[root]} } } }`, variables: {} }
}

const cases = fc.constantFrom<SearchRoot>('orders', 'products', 'productVariants', 'discountNodes').chain(root =>
  fc.tuple(fc.constant(root), queryFor(root), fc.integer({ min: 0, max: 2 })),
)

test.prop([cases], { numRuns: 400 })(
  'every query the field check passes widens without throwing, as a literal, a variable value or a variable default',
  ([root, q, form]) => {
    const { doc, variables } = docFor(root, q, form)
    expect(checkShopifyFields(doc, variables).ok, doc).toBe(true)
    const widenedQuery = widenQuery(root, q)
    expect(typeof widenedQuery).toBe('string')
    const widened = widenSearchBounds(doc, variables)
    expect(typeof widened.document).toBe('string')
  },
)
