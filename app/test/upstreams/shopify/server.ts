// The recorded Shopify upstream: a dataset fake, not request replay. It answers the tools' operations
// and the recorder's operations by applying each operation's filters, sort and paging to a recorded dataset and slicing
// nested lists to the document's own limits. Differential cases against the live fixture store keep its semantics
// honest (app/test/connectors/shopify/cases.ts).
//
// Bundled into the hub's TEST build through app/hub/testing/index.ts, so: no npm package, relative imports and runtime
// globals only; no clock and no randomness (every answer is a function of the dataset and the request).
import { CARD_STOCK_QUERY, documentHash, OPERATIONS, SHOPIFY_READ_SCOPES, type Clause } from '../../../hub/packs/ecommerce-shopify/documents.ts'
import { checkDataset, type CollectionNode, type Dataset, type DiscountNode, type MoneyBag, type OrderNode, type ProductNode } from './dataset.ts'
import { parseQuery } from './query.ts'
import { answerProtected } from './protected.ts'

/** Found in the test bundle, never in the deployable one (the orchestrator's bundle scan looks for this exact value). */
export const SHOPIFY_UPSTREAM_CANARY = 'INHOUSE_SHOPIFY_UPSTREAM_CANARY_7c2d'

/** The test config's invented credentials (app/wrangler.hub.test.jsonc). No real app has them. */
export const TEST_CLIENT_ID = 'test-client'
export const TEST_CLIENT_SECRET = 'test-only-client-secret-0RW9rVbhXFbVnJw6t1jyOWrJ1E7bMlc6'

export const BUCKET = { maximumAvailable: 2000, restoreRate: 100 } as const
export const TOKEN_LIFETIME_S = 86399
const MAX_FIRST = 250
const MAX_BODY_BYTES = 4 * 1024 * 1024

export type Fault = 'throttled' | 'unauthorized-once' | 'server-error' | 'oversize-body'
export type ShopifyUpstreamOptions = {
  faults?: readonly Fault[]
  /** The scope list the grant answers with (default: the connector's five). Proves scope_mismatch end to end. */
  scope?: readonly string[]
  credentials?: { clientId: string; clientSecret: string }
}

// ---------------------------------------------------------------------------------------------------------------
// A small parser for the selection sets of our own documents (no npm graphql here). Anything it can't read is an
// error, which the fake answers as a GraphQL error.

type Arg = { var: string } | { value: unknown }
/** `on`: the type of the inline fragment the field sits in. */
export type Field = { name: string; args: Record<string, Arg>; selections: Field[] | null; on?: string }

class GqlError extends Error {
  readonly code: string
  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}

function tokenize(src: string): string[] {
  const out: string[] = []
  const re = /\s+|,|(\.\.\.)|([{}():[\]!$=])|("(?:[^"\\]|\\.)*")|(-?\d+)|([_A-Za-z][_0-9A-Za-z]*)/y
  let i = 0
  while (i < src.length) {
    re.lastIndex = i
    const m = re.exec(src)
    if (!m) throw new GqlError(`unreadable document at ${i}`, 'GRAPHQL_PARSE_FAILED')
    const t = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]
    if (t !== undefined) out.push(t)
    i = re.lastIndex
  }
  return out
}

class Parser {
  i = 0
  readonly t: string[]
  constructor(t: string[]) {
    this.t = t
  }
  next(): string {
    const v = this.t[this.i++]
    if (v === undefined) throw new GqlError('unexpected end of document', 'GRAPHQL_PARSE_FAILED')
    return v
  }
  expect(v: string) {
    const got = this.next()
    if (got !== v) throw new GqlError(`expected ${v}, got ${got}`, 'GRAPHQL_PARSE_FAILED')
  }
  peek() {
    return this.t[this.i]
  }
  value(): Arg {
    const v = this.next()
    if (v === '$') return { var: this.next() }
    if (v === '[') {
      const items: unknown[] = []
      while (this.peek() !== ']') {
        const a = this.value()
        if ('var' in a) throw new GqlError('variables in lists are not supported', 'GRAPHQL_PARSE_FAILED')
        items.push(a.value)
      }
      this.expect(']')
      return { value: items }
    }
    if (v.startsWith('"')) return { value: JSON.parse(v) as string }
    if (/^-?\d+$/.test(v)) return { value: Number(v) }
    if (v === 'true' || v === 'false') return { value: v === 'true' }
    return { value: v } // an enum value
  }
  selections(): Field[] {
    this.expect('{')
    const out: Field[] = []
    while (this.peek() !== '}') {
      if (this.peek() === '...') {
        this.next()
        this.expect('on')
        const on = this.next()
        out.push(...this.selections().map(f => ({ ...f, on })))
        continue
      }
      const name = this.next()
      const args: Record<string, Arg> = {}
      if (this.peek() === '(') {
        this.next()
        while (this.peek() !== ')') {
          const k = this.next()
          this.expect(':')
          args[k] = this.value()
        }
        this.expect(')')
      }
      out.push({ name, args, selections: this.peek() === '{' ? this.selections() : null })
    }
    this.expect('}')
    return out
  }
  operation(): Field[] {
    this.expect('query')
    this.next()
    if (this.peek() === '(') {
      let depth = 0
      do {
        const v = this.next()
        if (v === '(') depth++
        if (v === ')') depth--
      } while (depth > 0)
    }
    const s = this.selections()
    if (this.i !== this.t.length) throw new GqlError('one operation per document', 'GRAPHQL_PARSE_FAILED')
    return s
  }
}

export const parseOperation = (document: string): Field[] => new Parser(tokenize(document)).operation()

function argValue(f: Field, name: string, variables: Record<string, unknown>): unknown {
  const a = f.args[name]
  if (a === undefined) return undefined
  return 'var' in a ? variables[a.var] : a.value
}

/** Shopify's cost model, as documented: objects 1, scalars 0, connections and first-sized lists 2 + first × node. */
export function queryCost(fields: Field[], variables: Record<string, unknown>): number {
  let total = 0
  for (const f of fields) {
    if (f.selections === null || f.name === 'pageInfo') continue
    const first = argValue(f, 'first', variables)
    const names = argValue(f, 'names', variables)
    const ids = argValue(f, 'ids', variables)
    if (Array.isArray(ids)) {
      total += ids.length * (1 + queryCost(f.selections, variables))
    } else if (typeof first === 'number') {
      const nodes = f.selections.find(s => s.name === 'nodes')
      const child = 1 + queryCost(nodes?.selections ?? f.selections, variables)
      total += 2 + first * child
    } else if (Array.isArray(names)) {
      total += names.length * (1 + queryCost(f.selections, variables))
    } else {
      total += 1 + queryCost(f.selections, variables)
    }
  }
  return total
}

// ---------------------------------------------------------------------------------------------------------------
// Filters, sorts and paging over the dataset.

const FULFILLMENT: Record<string, string[]> = {
  unfulfilled: ['UNFULFILLED'],
  unshipped: ['UNFULFILLED'],
  fulfilled: ['FULFILLED'],
  shipped: ['FULFILLED'],
  partial: ['PARTIALLY_FULFILLED'],
  scheduled: ['SCHEDULED'],
  on_hold: ['ON_HOLD'],
  request_declined: ['REQUEST_DECLINED'],
}

const ORDER_STATUSES = ['open', 'closed', 'cancelled', 'not_closed']
const lower = (s: string | null | undefined) => (s ?? '').toLowerCase()
const bareName = (s: string) => lower(s.startsWith('#') ? s.slice(1) : s)
const words = (s: string) => lower(s).split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 0)

function orderMatches(o: OrderNode, c: Clause): boolean {
  switch (c.kind) {
    case 'any':
      return c.of.some(x => orderMatches(o, x))
    case 'range': {
      const at = Date.parse(c.field === 'processed_at' ? o.processedAt : o.updatedAt)
      // The live store reads the bound to the minute (`<'…T01:52:41Z'` left out an order at
      // 01:52:32), so the bound is cut to its whole minute here too. A hub that sends a bound off the minute and trusts
      // the answer then misses (or, on `>=`, gains) records offline as it would live.
      const bound = Math.floor(Date.parse(c.at) / 60_000) * 60_000
      return c.op === '>=' ? at >= bound : at < bound
    }
    case 'eq': {
      let hit: boolean
      switch (c.field) {
        case 'financial_status':
          hit = lower(o.displayFinancialStatus) === c.value
          break
        case 'fulfillment_status': {
          const set = FULFILLMENT[c.value]
          if (!set) throw new GqlError(`unknown fulfillment_status ${c.value}`, 'INVALID_SEARCH')
          hit = set.includes(o.displayFulfillmentStatus)
          break
        }
        case 'return_status':
          hit = lower(o.returnStatus) === c.value
          break
        case 'sku':
          hit = o.lineItems.nodes.some(l => l.sku !== null && lower(l.sku) === lower(c.value))
          break
        case 'name':
          hit = bareName(o.name) === bareName(c.value)
          break
        case 'status':
          // Open: neither archived nor cancelled. A recorded order has no closedAt, so it is open.
          if (c.value === 'open') hit = (o.closedAt ?? null) === null && o.cancelledAt === null
          else if (c.value === 'closed') hit = (o.closedAt ?? null) !== null
          else if (c.value === 'not_closed') hit = (o.closedAt ?? null) === null
          else hit = o.cancelledAt !== null
          break
        case 'id':
          hit = numberOf(o.id) === c.value
          break
        default:
          throw new GqlError(`orders can't filter on ${c.field}`, 'INVALID_SEARCH')
      }
      return c.negate ? !hit : hit
    }
    default:
      throw new GqlError(`orders can't filter on ${c.kind}`, 'INVALID_SEARCH')
  }
}

function productMatches(p: ProductNode, c: Clause): boolean {
  switch (c.kind) {
    case 'phrase': {
      if (p.variants.nodes.some(v => v.sku !== null && lower(v.sku) === lower(c.value))) return true
      const want = words(c.value)
      const have = words(p.title)
      if (want.length === 0) return false
      for (let i = 0; i + want.length <= have.length; i++) {
        if (want.every((w, j) => have[i + j]!.startsWith(w))) return true
      }
      return false
    }
    case 'eq':
      if (c.field === 'id') return !c.negate && p.id.slice(p.id.lastIndexOf('/') + 1) === c.value
      if (c.field !== 'status') throw new GqlError(`products can't filter on ${c.field}`, 'INVALID_SEARCH')
      return c.negate ? lower(p.status) !== c.value : lower(p.status) === c.value
    case 'below':
      return p.totalInventory < c.value
    default:
      throw new GqlError(`products can't filter on ${c.kind}`, 'INVALID_SEARCH')
  }
}

function collectionMatches(col: CollectionNode, c: Clause): boolean {
  if (c.kind === 'eq' && c.field === 'id' && !c.negate) return numberOf(col.id) === c.value
  if (c.kind !== 'phrase') throw new GqlError("collections filter on words and id only", 'INVALID_SEARCH')
  const have = words(col.title)
  const want = words(c.value)
  return want.length > 0 && have.some((_, i) => want.every((w, j) => have[i + j]?.startsWith(w) === true))
}

type VariantRow = ProductNode['variants']['nodes'][number] & { product: { id: string; title: string; status: string } }

function variantMatches(v: VariantRow, c: Clause): boolean {
  if (c.kind !== 'eq' || c.field !== 'sku' || c.negate) throw new GqlError('productVariants filter on sku only', 'INVALID_SEARCH')
  return v.sku !== null && lower(v.sku) === lower(c.value)
}

function discountMatches(n: DiscountNode, c: Clause): boolean {
  if (c.kind !== 'eq') return false
  if (c.field === 'method') return c.value === 'code'
  return c.field === 'status' && lower(n.discount.status) === c.value
}

const idNumber = (gid: string) => BigInt(gid.slice(gid.lastIndexOf('/') + 1))
const cmpId = (a: { id: string }, b: { id: string }) => {
  const x = idNumber(a.id)
  const y = idNumber(b.id)
  return x < y ? -1 : x > y ? 1 : 0
}

type Row = { id: string } & Record<string, unknown>
const SORTS: Record<string, { default: string; keys: Record<string, (r: Row) => number | string> }> = {
  orders: {
    default: 'PROCESSED_AT',
    keys: { PROCESSED_AT: r => Date.parse(r.processedAt as string), UPDATED_AT: r => Date.parse(r.updatedAt as string), ID: () => 0 },
  },
  products: {
    default: 'ID',
    keys: { ID: () => 0, TITLE: r => lower(r.title as string), INVENTORY_TOTAL: r => r.totalInventory as number },
  },
  productVariants: { default: 'ID', keys: { ID: () => 0 } },
  collections: { default: 'ID', keys: { ID: () => 0, TITLE: r => lower(r.title as string) } },
  discountNodes: { default: 'CREATED_AT', keys: { CREATED_AT: r => Date.parse(r.createdAt as string) } },
}

function b64url(s: string): string {
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function unb64url(s: string): string {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/')
  return atob(pad + '='.repeat((4 - (pad.length % 4)) % 4))
}

/** Each clause's kind and field must suit the root, checked before any row is read (so an empty dataset still errors). */
function checkClauses(root: string, clauses: Clause[]): void {
  const ok = (c: Clause): boolean => {
    if (root === 'orders') {
      if (c.kind === 'range') return true
      if (c.kind === 'any') return c.of.every(ok)
      if (c.kind !== 'eq') return false
      if (c.field === 'fulfillment_status') return Object.hasOwn(FULFILLMENT, c.value)
      if (c.field === 'status') return ORDER_STATUSES.includes(c.value)
      return c.field === 'financial_status' || c.field === 'return_status' || c.field === 'sku' || c.field === 'name' || c.field === 'id'
    }
    if (root === 'products') return c.kind === 'phrase' || c.kind === 'below' || (c.kind === 'eq' && (c.field === 'status' || c.field === 'id'))
    if (root === 'collections') return c.kind === 'phrase' || (c.kind === 'eq' && c.field === 'id' && !c.negate)
    if (root === 'discountNodes') return c.kind === 'eq' && !c.negate && (c.field === 'method' || (c.field === 'status' && ['active', 'scheduled', 'expired'].includes(c.value)))
    return c.kind === 'eq' && c.field === 'sku' && !c.negate
  }
  for (const c of clauses) if (!ok(c)) throw new GqlError(`${root} can't filter on ${c.kind === 'eq' || c.kind === 'range' || c.kind === 'below' ? c.field : c.kind}`, 'INVALID_SEARCH')
}

function resolveRoot(d: Dataset, f: Field, variables: Record<string, unknown>) {
  const first = argValue(f, 'first', variables)
  if (typeof first !== 'number' || !Number.isInteger(first) || first < 1 || first > MAX_FIRST) {
    throw new GqlError(`${f.name}: first must be 1 to ${MAX_FIRST}`, 'BAD_REQUEST')
  }
  const query = argValue(f, 'query', variables)
  if (query !== undefined && query !== null && typeof query !== 'string') throw new GqlError('query must be a string', 'BAD_REQUEST')
  const parsed = parseQuery(query as string | undefined | null)
  if (!parsed.ok) throw new GqlError(`search query outside the recorded grammar: ${parsed.error}`, 'INVALID_SEARCH')
  const sort = SORTS[f.name]!
  const sortKey = (argValue(f, 'sortKey', variables) as string | undefined) ?? sort.default
  const key = sort.keys[sortKey]
  if (!key) throw new GqlError(`${f.name}: sortKey ${sortKey} isn't recorded`, 'BAD_REQUEST')
  const reverse = argValue(f, 'reverse', variables) === true
  checkClauses(f.name, parsed.clauses)

  let rows: Row[]
  if (f.name === 'orders') rows = d.orders.filter(o => parsed.clauses.every(c => orderMatches(o, c))) as unknown as Row[]
  else if (f.name === 'products') rows = d.products.filter(p => parsed.clauses.every(c => productMatches(p, c))) as unknown as Row[]
  else if (f.name === 'collections') {
    rows = (d.collections ?? []).filter(c => parsed.clauses.every(x => collectionMatches(c, x))).map(({ productIds, ...c }) => ({
      ...c, productsCount: { count: productIds.length }, products: { nodes: productIds.flatMap(id => d.products.filter(p => p.id === id)) },
    }))
  }
  else if (f.name === 'discountNodes') rows = (d.discounts ?? []).filter(n => parsed.clauses.every(c => discountMatches(n, c)))
  else {
    const all: VariantRow[] = d.products.flatMap(p => p.variants.nodes.map(v => ({ ...v, product: { id: p.id, title: p.title, status: p.status } })))
    rows = all.filter(v => parsed.clauses.every(c => variantMatches(v, c))) as unknown as Row[]
  }
  rows = [...rows].sort((a, b) => {
    const x = key(a)
    const y = key(b)
    return x < y ? -1 : x > y ? 1 : cmpId(a, b)
  })
  if (reverse) rows.reverse()

  const scanHash = documentHash(`${f.name}|${query ?? ''}|${sortKey}|${reverse}`)
  let offset = 0
  const after = argValue(f, 'after', variables)
  if (after !== undefined && after !== null) {
    let c: unknown
    try {
      c = JSON.parse(unb64url(String(after)))
    } catch {
      throw new GqlError('invalid cursor', 'BAD_REQUEST')
    }
    // A cursor that decodes to JSON null, a number or an array is invalid too, never a TypeError.
    if (typeof c !== 'object' || c === null || Array.isArray(c)) throw new GqlError('invalid cursor', 'BAD_REQUEST')
    const { o, h } = c as { o?: unknown; h?: unknown }
    if (h !== scanHash || typeof o !== 'number' || !Number.isInteger(o) || o < 0) throw new GqlError('cursor from another query', 'BAD_REQUEST')
    offset = o
  }
  const nodes = rows.slice(offset, offset + first)
  const end = offset + nodes.length
  return {
    nodes,
    pageInfo: { hasNextPage: end < rows.length, endCursor: nodes.length > 0 ? b64url(JSON.stringify({ o: end, h: scanHash })) : null },
  }
}

/** Projects `value` onto the selection set, slicing nested lists to their `first`. A field the dataset lacks is an error. */
function project(value: unknown, fields: Field[], variables: Record<string, unknown>, path: string): unknown {
  if (value === null) return null
  if (Array.isArray(value)) return value.map((v, i) => project(v, fields, variables, `${path}[${i}]`))
  if (typeof value !== 'object') throw new GqlError(`${path} isn't an object in the recording`, 'RE_RECORD_NEEDED')
  const src = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    // Where the recording says its type, a fragment on another type adds nothing, as Shopify answers.
    if (f.on !== undefined && src.__typename !== undefined && src.__typename !== f.on) continue
    const v = src[f.name]
    if (v === undefined) throw new GqlError(`${path}.${f.name} isn't in the recording`, 'RE_RECORD_NEEDED')
    if (f.selections === null) {
      out[f.name] = v
      continue
    }
    const first = argValue(f, 'first', variables)
    const names = argValue(f, 'names', variables)
    if (typeof first === 'number' && Array.isArray(v)) {
      out[f.name] = project(v.slice(0, first), f.selections, variables, `${path}.${f.name}`)
    } else if (typeof first === 'number' && typeof v === 'object' && v !== null && Array.isArray((v as { nodes?: unknown }).nodes)) {
      const all = (v as { nodes: unknown[] }).nodes
      // A nested cursor is the offset into this one list.
      const after = argValue(f, 'after', variables)
      const from = after === undefined || after === null ? 0 : Number(unb64url(String(after)))
      if (!Number.isInteger(from) || from < 0) throw new GqlError('invalid cursor', 'BAD_REQUEST')
      const end = Math.min(from + first, all.length)
      const conn = { nodes: all.slice(from, end), pageInfo: { hasNextPage: all.length > end, endCursor: end > from ? b64url(String(end)) : null } }
      out[f.name] = project(conn, f.selections, variables, `${path}.${f.name}`)
    } else if (Array.isArray(names) && Array.isArray(v)) {
      const picked = names.map(n => (v as { name: string }[]).find(q => q.name === n)).filter(q => q !== undefined)
      out[f.name] = project(picked, f.selections, variables, `${path}.${f.name}`)
    } else {
      out[f.name] = project(v, f.selections, variables, `${path}.${f.name}`)
    }
  }
  return out
}

function execute(d: Dataset, granted: readonly string[], fields: Field[], variables: Record<string, unknown>): Record<string, unknown> {
  const data: Record<string, unknown> = {}
  for (const f of fields) {
    if (f.selections === null) throw new GqlError(`unknown root ${f.name}`, 'BAD_REQUEST')
    if (f.name === 'shop') data.shop = project({ name: 'Example Shop', currencyCode: d.currency }, f.selections, variables, 'shop')
    else if (f.name === 'nodes') {
      // As Shopify answers: in the order asked, null for an id nothing has. Only variants are recorded.
      const ids = argValue(f, 'ids', variables) as string[]
      data.nodes = project(ids.map(id => d.products.flatMap(p => p.variants.nodes.map(v => ({ ...v, product: p }))).find(v => v.id === id) ?? null), f.selections, variables, f.name)
    }
    else if (f.name === 'currentAppInstallation') {
      data[f.name] = project({ accessScopes: granted.map(handle => ({ handle })) }, f.selections, variables, f.name)
    } else if ((f.name === 'discountNodes' || f.name === 'codeDiscountNodeByCode') && !granted.includes('read_discounts')) {
      throw new GqlError('Access denied for discountNodes field. Required access: `read_discounts` access scope.', 'ACCESS_DENIED')
    } else if (f.name === 'codeDiscountNodeByCode') {
      const code = lower(argValue(f, 'code', variables) as string)
      const found = (d.discounts ?? []).find(n => n.discount.codes.nodes.some(x => lower(x.code) === code))
      data[f.name] = project(found ? { codeDiscount: found.discount } : null, f.selections, variables, f.name)
    } else if (f.name === 'orders' || f.name === 'products' || f.name === 'productVariants' || f.name === 'collections' || f.name === 'discountNodes') {
      data[f.name] = project(resolveRoot(d, f, variables), f.selections, variables, f.name)
    } else throw new GqlError(`root ${f.name} isn't recorded`, 'BAD_REQUEST')
  }
  return data
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP.

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

export const gqlError = (message: string, code: string, version: string) =>
  json({ errors: [{ message, extensions: { code } }] }, 200, { 'X-Shopify-API-Version': version })

/**
 * Documents that only gained fields since the live recording was made: [its hash then, the document's hash now]. Such a
 * recording still answers (withLaterFields fills what it lacks). Any further change to a document fails loud again.
 */
const GREW_SINCE_RECORDING: Readonly<Record<string, readonly [string, string]>> = {
  OrdersSearch: ['bb1a2fa3', '29129b2b'],
  OrderGet: ['52bc7aee', '0955b92e'],
  RefundsSearch: ['97532501', 'e8d2d6fd'],
  ReturnsSearch: ['b638d796', 'f5e56fc2'],
  ProductsSearch: ['3c181229', 'c08b0d0c'],
  InventoryLevelsGet: ['11073517', '0de5e126'],
  RecordOrders: ['149abf6b', '7f180d98'],
  RecordProducts: ['b73d1953', 'ad06a3c2'],
}

/**
 * Documents written after the live recording, by the hash they had when added: such a recording has no hash of them and
 * answers with what withLaterFields and withStockFields fill in. A change to one fails loud, as above.
 */
const ADDED_SINCE_RECORDING: Readonly<Record<string, string>> = {
  OrderTrackingGet: 'f67f6b1c', StockSalesPage: '69400938', StockLevelsPage: 'c615847e', ProductGet: 'b569272e', CollectionsSearch: 'ea2836e1', CollectionGet: '1b334b87',
}

const stillAnswers = (d: Dataset, op: string, text: string): boolean => {
  const recorded = d.documentHashes[op]
  const now = documentHash(text)
  const grew = GREW_SINCE_RECORDING[op]
  return recorded === now || (recorded === undefined && ADDED_SINCE_RECORDING[op] === now) || (grew !== undefined && recorded === grew[0] && now === grew[1])
}

const numberOf = (gid: string) => gid.slice(gid.lastIndexOf('/') + 1)

/**
 * What an order's customer still owes: all of it while nothing is captured, nothing once it is settled. A part-paid order
 * says its own, as its status doesn't tell how much was paid.
 */
function outstandingOf(o: OrderNode): MoneyBag {
  if (o.totalOutstandingSet !== undefined) return o.totalOutstandingSet
  if (o.displayFinancialStatus === 'PARTIALLY_PAID') throw new Error(`shopify dataset: ${o.name} is part paid, so it needs its totalOutstandingSet`)
  const { amount, currencyCode } = o.currentTotalPriceSet.shopMoney
  return { shopMoney: { amount: ['PENDING', 'AUTHORIZED'].includes(o.displayFinancialStatus ?? '') ? amount : '0.00', currencyCode } }
}

/**
 * The fields a dataset may leave out, as a plain store would have them: a line numbered after its order and sold with no discount, nothing shipped on record, selling stops at zero, a variant is older than any order,
 * the sellable quantity is the sum of `available`, the inventory item's number is its variant's and a location's is its
 * name's hash. No cost is saved, and the vendor is the shop itself, as Shopify fills it in for a store that never set one.
 */
function withLaterFields(d: Dataset): Dataset {
  return {
    ...d,
    orders: d.orders.map(o => ({
      ...o, totalOutstandingSet: outstandingOf(o), tags: o.tags ?? [],
      fulfillments: (o.fulfillments ?? []).map(f => ({ displayStatus: f.status === 'SUCCESS' ? 'FULFILLED' : 'CANCELED', estimatedDeliveryAt: null, trackingInfo: [], ...f })),
      lineItems: { nodes: o.lineItems.nodes.map((l, i) => ({
        ...l, id: l.id ?? `gid://shopify/LineItem/${numberOf(o.id)}${String(i + 1).padStart(2, '0')}`,
        discountedUnitPriceAfterAllDiscountsSet: l.discountedUnitPriceAfterAllDiscountsSet ?? l.originalUnitPriceSet,
      })) },
    })),
    products: d.products.map(p => ({
      ...p,
      vendor: p.vendor ?? 'Example Shop',
      descriptionHtml: p.descriptionHtml ?? '',
      tags: p.tags ?? [],
      seo: p.seo ?? { title: null, description: null },
      media: p.media ?? { nodes: [] },
      variants: {
        nodes: p.variants.nodes.map(v => {
          const levels = v.inventoryItem.inventoryLevels.nodes.map(l => ({
            ...l,
            location: { ...l.location, id: l.location.id ?? `gid://shopify/Location/${parseInt(documentHash(l.location.name), 16)}` },
          }))
          return {
            ...v,
            compareAtPrice: v.compareAtPrice ?? null,
            inventoryPolicy: v.inventoryPolicy ?? 'DENY',
            createdAt: v.createdAt ?? '2025-01-01T00:00:00Z',
            inventoryQuantity: v.inventoryQuantity ?? levels.reduce((n, l) => n + l.quantities.reduce((m, q) => m + (q.name === 'available' ? q.quantity : 0), 0), 0),
            inventoryItem: { ...v.inventoryItem, unitCost: v.inventoryItem.unitCost ?? null, id: v.inventoryItem.id ?? `gid://shopify/InventoryItem/${numberOf(v.id)}`, inventoryLevels: { nodes: levels } },
          }
        }),
      },
    })),
  }
}

/**
 * The order reads of a dataset that marks no test order: every order in it is a real one. Not in withLaterFields: the
 * figure reads still fail loud on such a dataset.
 */
const TEST_MARK_READS: readonly string[] = ['OrdersSearch', 'OrderGet', 'RefundsSearch', 'ReturnsSearch']
const withTestMarks = (d: Dataset): Dataset => ({ ...d, orders: d.orders.map(o => ({ ...o, test: o.test ?? false })) })

/** What the stock reads ask an order for that a dataset may leave out: no test order, and a line's variant is the one with its SKU. */
function withStockFields(d: Dataset): Dataset {
  const bySku = new Map(d.products.flatMap(p => p.variants.nodes.flatMap(v => (v.sku === null ? [] : [[v.sku, v.id] as const]))))
  const variantOf = (sku: string | null) => { const id = sku === null ? undefined : bySku.get(sku); return id === undefined ? null : { id } }
  return {
    ...d,
    orders: d.orders.map(o => ({
      ...o, test: o.test ?? false,
      lineItems: { nodes: o.lineItems.nodes.map(l => ({ ...l, quantity: l.quantity ?? l.currentQuantity, variant: l.variant === undefined ? variantOf(l.sku) : l.variant })) },
    })),
  }
}

/** Each id's inventory item or location in the dataset, else null. */
function cardStockNodes(d: Dataset, ids: readonly string[]): { nodes: unknown[] } {
  const variants = d.products.flatMap(p => p.variants.nodes.map(v => ({ v, title: p.title })))
  return {
    nodes: ids.map(id => {
      const item = variants.find(x => x.v.inventoryItem.id === id)
      if (item) return { id, sku: item.v.sku, variants: { nodes: [{ title: item.v.title, product: { title: item.title } }] } }
      const location = variants.flatMap(x => x.v.inventoryItem.inventoryLevels.nodes.map(l => l.location)).find(l => l.id === id)
      return location ? { id, name: location.name } : null
    }),
  }
}

export function createShopifyUpstream(datasetValue: unknown, options: ShopifyUpstreamOptions = {}): (req: Request) => Promise<Response> {
  const d = withLaterFields(checkDataset(datasetValue))
  const stock = withStockFields(d)
  const marked = withTestMarks(d)
  const faults = new Set(options.faults ?? [])
  const granted = [...(options.scope ?? SHOPIFY_READ_SCOPES)]
  const creds = options.credentials ?? { clientId: TEST_CLIENT_ID, clientSecret: TEST_CLIENT_SECRET }
  const tokens = new Set<string>()
  let issued = 0
  let unauthorizedSent = false

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    if (req.method !== 'POST') return new Response('method not allowed', { status: 405 })

    if (url.pathname === '/admin/oauth/access_token') {
      const form = new URLSearchParams(await req.text())
      if (form.get('grant_type') !== 'client_credentials' || form.get('client_id') !== creds.clientId || form.get('client_secret') !== creds.clientSecret) {
        return json({ error: 'invalid_client' }, 401)
      }
      const token = `shpat_test_${++issued}`
      tokens.add(token)
      return json({ access_token: token, scope: granted.join(','), expires_in: TOKEN_LIFETIME_S })
    }

    const m = /^\/admin\/api\/([^/]+)\/graphql\.json$/.exec(url.pathname)
    if (!m) return new Response('not found', { status: 404 })
    if (!tokens.has(req.headers.get('X-Shopify-Access-Token') ?? '')) {
      // A token this store never issued (the hub's stored one, after the store restarted in a new isolate and lost its memory) is
      // already the one 401 `unauthorized-once` stands for: the hub's single re-grant handles it. Sending the fault's own 401 on
      // top would be a second in a row, which the hub treats as rejected credentials and locks out.
      unauthorizedSent = true
      return json({ errors: '[API] Invalid API key or access token' }, 401)
    }
    if (faults.has('unauthorized-once') && !unauthorizedSent) {
      unauthorizedSent = true
      return json({ errors: '[API] Invalid API key or access token' }, 401)
    }
    if (faults.has('server-error')) return new Response('internal error', { status: 500 })
    // Shopify falls forward to a supported version and says so in this header; the hub maps it to upstream_version_mismatch.
    if (m[1] !== d.apiVersion) return json({ data: null }, 200, { 'X-Shopify-API-Version': d.apiVersion })
    if (faults.has('oversize-body')) {
      return new Response(`{"data":"${'x'.repeat(MAX_BODY_BYTES)}"}`, { status: 200, headers: { 'X-Shopify-API-Version': d.apiVersion } })
    }

    let body: { query?: unknown; variables?: unknown }
    try {
      body = (await req.json()) as typeof body
    } catch {
      return gqlError('body is not JSON', 'BAD_REQUEST', d.apiVersion)
    }
    const text = typeof body.query === 'string' ? body.query : ''
    const variables = (typeof body.variables === 'object' && body.variables !== null ? body.variables : {}) as Record<string, unknown>
    const head = /^\s*(query|mutation|subscription)\b\s*([_A-Za-z][_0-9A-Za-z]*)?/.exec(text)
    const kind = head?.[1]
    const op = head?.[2] ?? ''
    // No write operation is recorded here (the write store is ./write/server.ts), so every mutation lands in this branch.
    // The hub's own read of a stock card's names (hub/packs/ecommerce-shopify/card-stock.ts): no tool's, so not recorded.
    if (kind === 'query' && text === CARD_STOCK_QUERY) {
      return json({ data: cardStockNodes(d, (variables.ids as string[])) }, 200, { 'X-Shopify-API-Version': d.apiVersion })
    }
    // The hub's own protected reads (./protected.ts): no script's document, so not in OPERATIONS either.
    const fixed = kind === 'query' ? answerProtected(text, variables, granted) : null
    if (fixed !== null) {
      return fixed.ok ? json({ data: fixed.data }, 200, { 'X-Shopify-API-Version': d.apiVersion }) : gqlError(fixed.message, 'ACCESS_DENIED', d.apiVersion)
    }
    if (kind !== 'query' || !Object.hasOwn(OPERATIONS, op)) {
      return gqlError(`Access denied: operation not recorded (${SHOPIFY_UPSTREAM_CANARY})`, 'ACCESS_DENIED', d.apiVersion)
    }
    if (!stillAnswers(d, op, text)) {
      return gqlError(`${op} changed since the recording: re-record the dataset`, 'RE_RECORD_NEEDED', d.apiVersion)
    }
    try {
      const fields = parseOperation(text)
      const cost = queryCost(fields, variables)
      if (faults.has('throttled')) {
        return json(
          {
            errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }],
            extensions: { cost: { requestedQueryCost: cost, throttleStatus: { ...BUCKET, currentlyAvailable: 0 } } },
          },
          200,
          { 'X-Shopify-API-Version': d.apiVersion },
        )
      }
      const data = execute(op === 'StockSalesPage' ? stock : TEST_MARK_READS.includes(op) ? marked : d, granted, fields, variables)
      return json(
        {
          data,
          extensions: {
            cost: {
              requestedQueryCost: cost,
              actualQueryCost: cost,
              throttleStatus: { ...BUCKET, currentlyAvailable: BUCKET.maximumAvailable - cost },
            },
          },
        },
        200,
        { 'X-Shopify-API-Version': d.apiVersion },
      )
    } catch (e) {
      if (e instanceof GqlError) return gqlError(e.message, e.code, d.apiVersion)
      throw e
    }
  }
}
