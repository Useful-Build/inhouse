// What a row shows when the store's facts are on it (Stage 1 M3 card details, #555, #578): "#3901 · Alex Moore ·
// $642.10". Pure, so the card, its full list and the tests read the same words. The facts are the store's text, already
// cleaned by the server (server/outbox/detail.ts): shown as plain text in their own slots, never as Inhouse's words.
import type { ActionCard, ActionDetail, ActionDetailRow, ActionItemRow } from '../../../shared/contract/actions'
import { spendTitle } from '../../../shared/spend'
import { isStockRow, withStockNames } from '../../../shared/stock-names'

/**
 * A row as drawn. `ref`: the record (the order's name when the store gave it, else the server's own ref); `main`: who
 * (the customer) or what (the products), else the change; `sub`: the change under it when `main` took its place;
 * `amount`: the order's total or the row's own amount; `note`: a quiet line when the store couldn't be read, or couldn't be
 * read for one of the row's orders; `change`: a value as it was and as it will be, `ref` saying what it is of (no `main`).
 */
export interface RowView { ref: string; main: string; sub?: string; amount?: string; note?: string; change?: { from: string; to: string } }

/** "Alpine Backpack: $94.52 → $89.79" as a row that says the name once. Null for any other line, and for one with more than one change. */
export function changeView(text: string): RowView | null {
  const [, ref, from, to] = /^([^→]+): ([^→]+) → ([^→]+)$/.exec(text) ?? []
  return ref === undefined || from === undefined || to === undefined || `${from}${to}`.includes(', ') ? null : { ref, main: '', change: { from, to } }
}

/** Said in a row for a record the store no longer has. */
export const NOT_IN_STORE = 'Not in the store now'

const isOrder = (r: ActionDetailRow) => r.ref.startsWith('Order ')
/** A row for a variant, a product or a collection the server's own words name by its id. */
const isNamed = (r: ActionDetailRow) => /^(Variant|Product|Collection) \d+$/.test(r.ref)
/** `text` with "Variant 7001", "product 5001" and "collection 301" read by name, wherever a row has one. The words stay ids in storage, since the agent reads them back. */
function withCatalogueNames(text: string, detail: ActionDetail | null | undefined): string {
  const names = new Map((detail?.rows ?? []).filter(isNamed).flatMap(r => (r.product === undefined ? [] : [[r.ref, r.product] as const])))
  // A function, so a "$" in a store's name is said as it is.
  return names.size === 0 ? text : text.replace(/\b([Vv]ariant|[Pp]roduct|[Cc]ollection) (\d+)\b/g, (own, kind: string, id: string) => names.get(`${kind[0]!.toUpperCase()}${kind.slice(1)} ${id}`) ?? own)
}
const isPayment = (r: ActionDetailRow) => r.ref.startsWith('Payment ')
/** A draft line counts its product ("2 × Linen shirt, M"); a product setting names it alone. */
const productText = (r: ActionDetailRow) => `${r.quantity === undefined ? '' : `${r.quantity} × `}${r.notFound ? `${r.ref} (${NOT_IN_STORE.toLowerCase()})` : r.product ?? r.ref}`

/** An item's row with its detail (when it has one). */
export function rowView(row: ActionItemRow, detail?: ActionDetail | null): RowView {
  const plain: RowView = { ref: row.ref, main: row.change, ...(row.amount ? { amount: row.amount } : {}) }
  if (!detail) return plain
  if (detail.rows.length === 0) return detail.note ? { ...plain, note: detail.note } : plain
  const rows = detail.rows
  if (rows.every(isStockRow)) return { ref: withStockNames(row.ref, detail), main: withStockNames(row.change, detail), ...(row.amount ? { amount: row.amount } : {}) }
  if (rows.every(isOrder)) {
    const who = rows.map(r => (r.notFound ? NOT_IN_STORE : r.customer)).filter((x): x is string => !!x)
    const amount = rows.length === 1 ? rows[0]!.amount ?? row.amount : row.amount
    return {
      ref: rows.map(r => r.order ?? r.ref).join(', '),
      main: who.length > 0 ? who.join(', ') : row.change,
      ...(who.length > 0 ? { sub: row.change } : {}),
      ...(amount ? { amount } : {}),
      ...(detail.note ? { note: detail.note } : {}),
    }
  }
  // A price or collection change: its own words say what becomes of each variant or product, so the names go into them.
  if (rows.length > 1 && rows.every(isNamed) && rows.some(r => r.ref === row.ref)) {
    const ref = withCatalogueNames(row.ref, detail), main = withCatalogueNames(row.change, detail)
    // The product is named once, by the row: each of its variants then says only its own part of the name.
    return changeView(main) ?? { ref, main: main.split('; ').map(p => (p.startsWith(`${ref}: `) || p.startsWith(`${ref}, `) ? p.slice(ref.length + 2) : p)).join('; ') }
  }
  // A draft order's lines: the products by name, the server's own words (ids, note, tags) under them.
  return { ref: row.ref, main: rows.map(productText).join(', '), sub: row.change, ...(row.amount ? { amount: row.amount } : {}) }
}

/**
 * A single card's detail as rows: one per order ("#1042 · Alex Moore · $642.10"), per draft line or per refunded line
 * ("2 × Linen shirt, M" with its SKU) and per payment a refund goes back to ("To Gift card · $10.00"), or none when only
 * the note is there (`detailNote`). `own`: the card's words. A record of several that they name already isn't a row of its own.
 */
export function detailRows(detail: ActionDetail, own: Pick<ActionCard, 'title' | 'lines'> = { title: '', lines: [] }): RowView[] {
  const said = (r: ActionDetailRow) => detail.rows.length > 1 && isNamed(r) && r.product !== undefined
    && (own.lines.some(l => l === r.ref || l.startsWith(`${r.ref}:`)) || own.title.endsWith(` ${r.ref.toLowerCase()}`))
  // A stock change's names are read in its own words (title and lines).
  return detail.rows.filter(r => !isStockRow(r) && !said(r)).map(r => (isOrder(r)
    ? { ref: r.order ?? r.ref, main: r.notFound ? NOT_IN_STORE : r.customer ?? '', ...(r.amount ? { amount: r.amount } : {}) }
    : isPayment(r) ? { ref: '', main: `To ${r.product ?? r.ref}`, ...(r.amount ? { amount: r.amount } : {}) }
    : { ref: '', main: productText(r), ...(r.sku ? { sub: r.sku } : {}) }))
}

/**
 * A single card's own lines, without a refund's "2 × line 90011" or a draft order's "2 × variant 7001" once a row of the store's names it, or
 * "Orders: 9001, 9002" once every order on it has its row (until then it's all that says which). A line that
 * says more of a refunded line ("Not shipped, so cancelled: 2 × line 90011.") shows the name in place of the number, and one that
 * names an order by its id ("Order 7403903549696. Its items ...") says the shop's own name for it.
 */
export function plainLines(card: Pick<ActionCard, 'lines' | 'detail'>): string[] {
  const named = new Map(card.detail?.rows.map(r => [r.ref, r] as const))
  return card.lines
    .filter(l => { const id = /^\d+ × line (\d+)$/.exec(l)?.[1]; return id === undefined || !named.has(`Line ${id}`) })
    .filter(l => { const id = /^\d+ × variant (\d+)$/.exec(l)?.[1]; return id === undefined || !named.has(`Variant ${id}`) })
    .filter(l => !/^Orders: \d+(, \d+)*$/.test(l) || !l.slice('Orders: '.length).split(', ').every(n => named.has(`Order ${n}`)))
    .map(l => (/^(Variant|Product) \d+(:|$)/.test(l) ? withCatalogueNames(l, card.detail) : l))
    .map(l => l.replace(/\b([Oo]rder) (\d+)\b/g, (own, word: string, id: string) => { const name = named.get(`Order ${id}`)?.order; return name === undefined ? own : `${word} ${name}` }))
    .map(l => withStockNames(l.replace(/\d+ × line (\d+)/g, (own, id: string) => { const r = named.get(`Line ${id}`); return r ? productText(r) : own }), card.detail))
}

/** The words a search over a row reads beyond the item's own: the order names, customers and products. */
export const detailWords = (detail?: ActionDetail | null): string[] =>
  detail ? detail.rows.flatMap(r => [r.order, r.customer, r.product, r.sku].filter((x): x is string => !!x)) : []

/**
 * A single card's title as the screen shows it. The server names an order by its Shopify id ("Add a tag to order
 * 7366245810432"): those are the words the agent reads back, so they carry no store text. A person knows the order by
 * the shop's name for it ("#1311"), which the card's one detail row holds when the store was read, so the title says
 * that instead. The id stays when it is all there is (the store wasn't read, or no longer has the order), and when the
 * name is that same number ("#4512" for order 4512), which the title already says. A variant or a product reads by its
 * name the same way ("Stop overselling Linen shirt, M").
 */
export function cardTitle(card: Pick<ActionCard, 'title' | 'detail' | 'spend' | 'batch'>): string {
  // A spend with a price that still stands says it first. The server's own title never holds one: it would go out of date.
  if (card.spend?.price !== undefined) return spendTitle(card.spend, { credits: card.spend.price.credits }) ?? card.title
  // A batch of one keeps that call's own title; its rows are the first item's.
  const detail = card.detail ?? (card.batch?.itemCount === 1 ? card.batch.firstDetails?.[0] : undefined)
  if (detail?.rows.some(isStockRow) && !detail.rows.some(isOrder)) return withStockNames(card.title, detail)
  const all = detail?.rows ?? []
  // A price or collection change holds a row for each variant or product; the title names one of them, or the collection.
  if (all.length > 1 && all.every(isNamed)) return withCatalogueNames(card.title, detail)
  // A refund's order comes with its lines' rows.
  const rows = all.some(isOrder) ? all.filter(isOrder) : all
  const row = rows.length === 1 ? rows[0] : undefined
  const [, kind, id] = /^(Order|Variant|Product) (\d+)$/.exec(row?.ref ?? '') ?? []
  if (row?.product !== undefined && (kind === 'Variant' || kind === 'Product')) {
    const product = row.product
    return card.title.replace(new RegExp(`\\b${kind.toLowerCase()} ${id}\\b`), () => product)
  }
  const name = row?.order
  if (name === undefined || id === undefined || name === `#${id}`) return card.title
  // A function, so a "$" in the shop's name is said as it is, never read as a replacement pattern.
  return card.title.replace(new RegExp(`\\border ${id}\\b`), () => `order ${name}`)
}
