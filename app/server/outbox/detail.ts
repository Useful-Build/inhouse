// Card details (Stage 1 M3, #488; Wasim, 2026-11-27): who and how much beside a write's ids ("#3901 · Alex Moore ·
// $642.10"), and a draft-order line's product. The hub reads them from the write store when the agent asks
// (hub ConnectGateway.cardFacts, through BrandAgent `cardFacts`); this module reads its answer strictly, runs every string
// through the app's text rules for connector text, and builds each operation's detail rows (shared/contract/actions.ts
// `ActionDetail`).
//
// Where these strings go, and only there: `outbox_actions.detail_json` and `outbox_items.detail_json` (0791), then the
// card (`ActionCard.detail`, `batch.firstDetails`) and the item list (`ActionItem.detail`), which people read. Never
// `card_json` or an item's `line`, the words the agent reads back (the approvals tool's view, the resume turn), never a
// tool result, an audit line or a notice. They're Shopify's text, which a customer can choose (a name): a person reads
// them as data on a card; the agent never reads them at all.
import { z } from 'zod'
import type { CardDiscountFacts, CardFactsRequest, CardStockIds, RefundAsk, RefundProblem } from '../../hub/index/contract.ts'
import { DETAIL_TEXT_MAX } from '../../shared/contract/actions.ts'
import type { ActionDetail, ActionDetailRow } from '../../shared/contract/actions.ts'
import { currencyDigits } from '../../shared/currency-digits.ts'
import { cleanChars, removeLinks } from '../../shared/notify/bound.ts'
import type { OperationEntry } from './operations/types.ts'

/** What an operation asks the store for: its orders' ids, and its variants' (or a whole product's or collection's, for its title). */
export interface FactsWanted { orderIds: string[]; variantIds: string[]; refund?: RefundAsk; stock?: CardStockIds; discountCode?: string }

/** `FactsWanted` for the store: the hub names a stock change's ids in a read of its own (do/brand-agent/card-facts.ts). */
export type CardFactsAsk = CardFactsRequest & { stock?: CardStockIds }

/** One order's facts, cleaned. */
export interface OrderFacts { found: true; name: string | undefined; customer: string | undefined; amount: string | undefined; currency: string | undefined }
/** One variant's facts, cleaned. */
export interface VariantFacts { found: true; product: string | undefined; sku: string | undefined }
type NotFound = { found: false }
/** `outOfReach`: the write app can't reach orders older than 60 days, so the store may have it all the same. */
type OrderNotFound = NotFound & { outOfReach?: true }
/** What the store says of a refund before it's asked for, cleaned. */
export interface RefundFacts {
  problem: RefundProblem | null
  suggestedMinor: number | null
  lines: ({ id: string } & ((VariantFacts & { left: number }) | NotFound))[]
  /** The payments the money goes back to. `manual`: Shopify only records it, and someone pays the customer by hand. */
  payments: { name: string | undefined; minor: number; manual: boolean }[]
}

/**
 * The store's answer as the entries read it: each id asked, found or not. `undefined` for an id it didn't answer (that
 * list wasn't read: the write app lacks the scope, or none was asked), and the entry then builds no rows.
 */
export interface CardFactsView {
  order(id: string): OrderFacts | OrderNotFound | undefined
  variant(id: string): VariantFacts | NotFound | undefined
  /** Absent when no refund was asked about or it wasn't read. */
  refund?: RefundFacts
  /** A stock change's names, each absent when it wasn't read. */
  stock?: StockFacts
  /** What the store has under a discount code; absent when none was asked about or it wasn't read. */
  discount?: CardDiscountFacts
}

/** A stock change's item and location as the store names them, cleaned. */
export interface StockFacts {
  item?: { id: string; product: string | undefined; sku: string | undefined }
  location?: { id: string; name: string | undefined }
}

/**
 * The store's answer, cleaned, as plain data (it crosses BrandAgent's RPC): each id asked with its facts. A list is null
 * when it wasn't read.
 */
export interface CleanCardFacts {
  orders: ({ id: string } & (OrderFacts | OrderNotFound))[] | null
  variants: ({ id: string } & (VariantFacts | NotFound))[] | null
  refund?: RefundFacts
  stock?: StockFacts
  discount?: CardDiscountFacts
}

/** Reads the facts for one request; null when the store didn't answer. Never throws. */
export type CardFactsReader = (req: CardFactsAsk) => Promise<CardFactsView | null>

/** The view the entries read over cleaned facts. */
export function factsView(c: CleanCardFacts): CardFactsView {
  const orders = new Map((c.orders ?? []).map(({ id, ...f }) => [id, f as OrderFacts | OrderNotFound]))
  const variants = new Map((c.variants ?? []).map(({ id, ...f }) => [id, f as VariantFacts | NotFound]))
  return { order: id => orders.get(id), variant: id => variants.get(id), ...(c.refund ? { refund: c.refund } : {}), ...(c.stock ? { stock: c.stock } : {}), ...(c.discount ? { discount: c.discount } : {}) }
}

/**
 * Stage 1 M3 (#575): a draft-order card's note when the store couldn't be read for its products. Here, not in words.ts:
 * the operation files import it, and they stay free of modules that need the Worker's types (tsconfig.node.json reads
 * them through evals/).
 */
export const PRODUCTS_UNREAD_TEXT = 'Product names couldn’t be read.'

/** Markup and quoting characters a card never shows from a store: `<`, `>` and the backtick. */
const MARKUP = /[<>`]/g

/**
 * The app's text rules for connector text (shared/notify/bound.ts, the notices' steps 1 and 2): NFC, control, bidi,
 * zero-width and tag characters stripped, one line; then no markup characters, before anything that could be a link is
 * replaced (#573: a `<`, `>` or backtick splits a host for the link check, so stripping it after would join one back);
 * runs of space as one, and cut to `max` code points (with an ellipsis), never inside a character (a flag, a skin tone). Undefined when nothing is left.
 */
export function cardText(raw: string, max: number): string | undefined {
  const text = removeLinks(cleanChars(raw, 'message').replace(MARKUP, '')).text.replace(/\s+/gu, ' ').trim()
  if (text === '') return undefined
  if ([...text].length <= max) return text
  let kept = '', points = 0
  for (const { segment } of new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)) {
    points += [...segment].length
    if (points > max - 1) break
    kept += segment
  }
  return `${kept.trimEnd()}…`
}

/** "$642.10": a store's decimal amount in its currency, for display only (never computed with). */
export function amountWords(amount: string, currency: string): string | undefined {
  const n = Number(amount)
  if (!Number.isFinite(n)) return undefined
  // Any three upper-case letters format (a code the runtime doesn't know shows as itself: "XYZ 1.00"). The digits are
  // ISO 4217's (shared/currency-digits.ts), as everywhere else, never the runtime's: CLDR shows HUF with none.
  const digits = currencyDigits(currency)
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, ...(digits !== undefined ? { minimumFractionDigits: digits, maximumFractionDigits: digits } : {}) }).format(n)
}

// The hub's answer, read strictly (written out: no hub runtime import in the product; hub/index/schemas.ts is the hub's).
const ORDER_GID = /^gid:\/\/shopify\/Order\/[1-9][0-9]{0,19}$/
const VARIANT_GID = /^gid:\/\/shopify\/(?:Product(?:Variant)?|Collection)\/[1-9][0-9]{0,19}$/
const LINE_GID = /^gid:\/\/shopify\/LineItem\/[1-9][0-9]{0,19}$/
const CURRENCY = /^[A-Z]{3}$/
const Answer = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    value: z.object({
      orders: z.array(z.discriminatedUnion('found', [
        z.object({
          id: z.string().regex(ORDER_GID), found: z.literal(true), name: z.string().max(200), customer: z.string().max(1000).nullable(),
          total: z.object({ amount: z.string().regex(/^-?\d{1,15}(?:\.\d{1,6})?$/), currencyCode: z.string().regex(CURRENCY) }).nullable(),
        }),
        z.object({ id: z.string().regex(ORDER_GID), found: z.literal(false), outOfReach: z.literal(true).optional() }),
      ])).max(100).nullable(),
      variants: z.array(z.discriminatedUnion('found', [
        z.object({ id: z.string().regex(VARIANT_GID), found: z.literal(true), product: z.string().max(1000), variant: z.string().max(200), sku: z.string().max(200).nullable() }),
        z.object({ id: z.string().regex(VARIANT_GID), found: z.literal(false) }),
      ])).max(100).nullable(),
      refund: z.object({
        problem: z.enum(['order', 'currency', 'quantity', 'amount_changed', 'transactions', 'restock_part_fulfilled', 'shipping_changed', 'restocked_by_return', 'returns_uncounted', 'return_processed', 'refund_refused']).nullable(),
        suggestedMinor: z.number().int().min(0).nullable(),
        lines: z.array(z.discriminatedUnion('found', [
          z.object({ id: z.string().regex(LINE_GID), found: z.literal(true), product: z.string().max(1000), variant: z.string().max(200), sku: z.string().max(200).nullable(), left: z.number().int().min(0) }),
          z.object({ id: z.string().regex(LINE_GID), found: z.literal(false) }),
        ])).max(50),
        payments: z.array(z.object({ name: z.string().max(1000), minor: z.number().int().min(1), manual: z.boolean() })).max(10),
      }).optional(),
      discount: z.discriminatedUnion('state', [
        z.object({ state: z.enum(['no_permission', 'missing']) }),
        z.object({
          state: z.enum(['active', 'scheduled', 'ended']), percent: z.number().min(0).max(100).nullable(), endsAtMs: z.number().int().nullable(),
          uses: z.number().int().min(0), usageLimit: z.number().int().min(0).nullable(), shared: z.boolean(),
        }),
      ]).optional(),
    }),
  }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
])

/** Shopify's name for a variant that is the product's only one: not worth showing. */
const DEFAULT_VARIANT = 'Default Title'
const VARIANT_TEXT_MAX = 60

/** A variant's product and variant as one name, and its SKU, cleaned. */
const named = (v: { product: string; variant: string; sku: string | null }) => {
  // A long product name gives way to its variant: two sizes must never read the same.
  const of = v.variant === DEFAULT_VARIANT ? undefined : cardText(v.variant, VARIANT_TEXT_MAX)
  const variant = of === undefined ? '' : `, ${of}`
  const product = cardText(v.product, DETAIL_TEXT_MAX.product - [...variant].length)
  return { found: true as const, product: product === undefined ? undefined : cardText(`${product}${variant}`, DETAIL_TEXT_MAX.product), sku: v.sku === null ? undefined : cardText(v.sku, DETAIL_TEXT_MAX.sku) }
}
/**
 * The hub's answer for `req`, every string cleaned; null when it doesn't parse, is an error, or answers other ids than
 * the ones asked (an answer about anything else is never shown). `why` names the reason for the log (a closed word).
 */
export function readCardFacts(raw: unknown, req: Pick<CardFactsRequest, 'orderIds' | 'variantIds' | 'refund'>): { facts: CleanCardFacts } | { facts: null; why: string } {
  const parsed = Answer.safeParse(raw)
  if (!parsed.success) return { facts: null, why: 'malformed' }
  if (!parsed.data.ok) return { facts: null, why: parsed.data.error.code.replace(/[^a-z_]/g, '').slice(0, 40) || 'hub_error' }
  const { orders, variants, refund, discount } = parsed.data.value
  const same = (asked: readonly string[], got: readonly { id: string }[] | null) =>
    got === null || (got.length === asked.length && got.every((x, i) => x.id === asked[i]))
  if (!same(req.orderIds, orders) || !same(req.variantIds, variants)
    || (refund !== undefined && !same(req.refund?.lines.map(l => l.lineItemId) ?? [], refund.lines))) return { facts: null, why: 'other_ids' }
  return {
    facts: {
      orders: orders === null ? null : orders.map(o => (!o.found ? { id: o.id, found: false as const, ...(o.outOfReach ? { outOfReach: true as const } : {}) } : {
        id: o.id,
        found: true as const,
        name: cardText(o.name, DETAIL_TEXT_MAX.order),
        customer: o.customer === null ? undefined : cardText(o.customer, DETAIL_TEXT_MAX.customer),
        amount: o.total ? amountWords(o.total.amount, o.total.currencyCode) : undefined,
        currency: o.total?.currencyCode,
      })),
      variants: variants === null ? null : variants.map(v => (v.found ? { id: v.id, ...named(v) } : { id: v.id, found: false as const })),
      ...(refund ? { refund: {
        ...refund,
        lines: refund.lines.map(l => (l.found ? { id: l.id, ...named(l), left: l.left } : { id: l.id, found: false as const })),
        payments: refund.payments.map(p => ({ ...p, name: cardText(p.name, DETAIL_TEXT_MAX.product) })),
      } } : {}),
      ...(discount ? { discount } : {}),
    },
  }
}

const StockAnswer = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    value: z.object({
      item: z.object({ id: z.string(), product: z.string().max(1000), variant: z.string().max(200), sku: z.string().max(200).nullable() }).optional(),
      location: z.object({ id: z.string(), name: z.string().max(1000) }).optional(),
    }),
  }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
])

/** The hub's names for a stock change's ids, cleaned, on the same terms as `readCardFacts`. */
export function readStockFacts(raw: unknown, ids: CardStockIds): { facts: StockFacts } | { facts: null; why: string } {
  const parsed = StockAnswer.safeParse(raw)
  if (!parsed.success) return { facts: null, why: 'malformed' }
  if (!parsed.data.ok) return { facts: null, why: parsed.data.error.code.replace(/[^a-z_]/g, '').slice(0, 40) || 'hub_error' }
  const { item, location } = parsed.data.value
  if ((item !== undefined && item.id !== ids.inventoryItemId) || (location !== undefined && location.id !== ids.locationId)) return { facts: null, why: 'other_ids' }
  return {
    facts: {
      ...(item ? { item: { id: item.id, ...named(item) } } : {}),
      ...(location ? { location: { id: location.id, name: cardText(location.name, DETAIL_TEXT_MAX.product) } } : {}),
    },
  }
}

const gidNumber = (id: string): string => id.slice(id.lastIndexOf('/') + 1)

/** Drops the fields with no value, so a row holds only what the store answered. */
function row(r: ActionDetailRow): ActionDetailRow {
  return Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined)) as ActionDetailRow
}

/**
 * An order's row: its name, customer and an amount (the order's total, or `amount` when the operation names the money
 * that matters, a refund's). An order out of reach is its ref alone: the card's note says why (`callDetail`). Undefined when
 * the store didn't answer for it.
 */
export function orderRow(f: CardFactsView, orderId: string, amount?: { words: string; currency: string }): ActionDetailRow | undefined {
  const o = f.order(orderId)
  const ref = `Order ${gidNumber(orderId)}`
  if (o === undefined) return undefined
  if (!o.found) return o.outOfReach ? { ref } : { ref, notFound: true }
  return row({ ref, order: o.name, customer: o.customer, amount: amount?.words ?? o.amount, currency: amount?.currency ?? o.currency })
}

/**
 * A variant's (or a whole product's or collection's) row: its product and variant, SKU and, on a draft line, quantity. Undefined when the
 * store didn't answer for it.
 */
export function variantRow(f: CardFactsView, variantId: string, quantity?: number): ActionDetailRow | undefined {
  const v = f.variant(variantId)
  const kind = variantId.startsWith('gid://shopify/ProductVariant/') ? 'Variant' : variantId.startsWith('gid://shopify/Collection/') ? 'Collection' : 'Product'
  const ref = `${kind} ${gidNumber(variantId)}`
  if (v === undefined) return undefined
  if (!v.found) return row({ ref, quantity, notFound: true })
  return row({ ref, product: v.product, sku: v.sku, quantity })
}

/** A refunded line's row: what was sold, its SKU and how many. Undefined when the store wasn't asked or didn't answer. */
export function refundLineRow(f: CardFactsView, lineItemId: string, quantity: number): ActionDetailRow | undefined {
  const l = f.refund?.lines.find(x => x.id === lineItemId)
  const ref = `Line ${gidNumber(lineItemId)}`
  if (l === undefined) return undefined
  if (!l.found) return { ref, quantity, notFound: true }
  return row({ ref, product: l.product, sku: l.sku, quantity })
}

/** One row per payment a refund goes back to, each with its amount in words. None when it all goes to one: the order's row has it. */
export function refundPaymentRows(f: CardFactsView, words: (minor: number) => string): ActionDetailRow[] {
  const payments = f.refund?.payments ?? []
  return payments.length < 2 ? [] : payments.map((p, i) => row({ ref: `Payment ${i + 1}`, product: p.name, amount: words(p.minor) }))
}

/**
 * A stock change's rows: its item (product, variant and SKU) and its location, each only when the store named it, so
 * what wasn't read stays the id. `product` holds a location's name.
 */
export function stockRows(f: CardFactsView): ActionDetailRow[] {
  const { item, location } = f.stock ?? {}
  return [
    ...(item?.product === undefined ? [] : [row({ ref: `Item ${gidNumber(item.id)}`, product: item.product, sku: item.sku })]),
    ...(location?.name === undefined ? [] : [{ ref: `Location ${gidNumber(location.id)}`, product: location.name }]),
  ]
}

/** Rows as a detail: only when every id has one (a part-read list is never shown as if whole). */
export function detailOf(rows: readonly (ActionDetailRow | undefined)[]): ActionDetail | null {
  if (rows.length === 0 || rows.some(r => r === undefined)) return null
  return { rows: rows as ActionDetailRow[] }
}

/** A detail as stored (`detail_json`), or null. */
export const detailJson = (d: ActionDetail | null): string | null => (d === null ? null : JSON.stringify(d))

/** A card's note when the write app can't see an order on it, which it can't tell from one that doesn't exist. */
const outOfReachNote = (orders: number): string =>
  `Inhouse’s write app can’t find ${orders === 1 ? 'this order' : 'every order here'}. It lacks read_all_orders, so it can’t reach any over 60 days old.`

/**
 * One call's (or one item's) detail rows from the store's answer. An operation whose card names what the store holds says so
 * when the store couldn't be read for it, or when an order is out of the write app's reach.
 */
export function callDetail(entry: Pick<OperationEntry, 'detail' | 'facts' | 'unreadNote'>, view: CardFactsView | null, args: unknown): ActionDetail | null {
  const rows = view !== null && entry.detail ? entry.detail(args, view) : null
  const orderIds = rows === null ? [] : entry.facts?.(args).orderIds ?? []
  if (rows !== null && orderIds.some(id => { const o = view?.order(id); return o?.found === false && o.outOfReach })) return { ...rows, note: outOfReachNote(orderIds.length) }
  if (rows !== null || entry.unreadNote === undefined || !entry.facts) return rows
  const wanted = entry.facts(args)
  return wanted.orderIds.length + wanted.variantIds.length > 0 || wanted.discountCode !== undefined ? { rows: [], note: entry.unreadNote } : null
}
