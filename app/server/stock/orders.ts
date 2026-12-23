// The brand's purchase orders (`purchase_orders`): filled in from what's known about each product, made once a person
// approves, and counted as on their way until the stock comes in, the day it's expected passes or a person closes it.
// Inhouse never contacts a supplier: an order is a record and a file, and the person sends it.
import { orderName, plusDays } from '../../shared/reorder.ts'
import type { TurnFile } from '../../shared/contract/runs.ts'
import { chatFileKey } from '../db/r2-keys.ts'
import type { KeyedBucket } from '../db/r2-keys.ts'
import { newFileId } from '../files-io/bytes.ts'
import { invalidArgsText } from '../outbox/invalid-args-words.ts'
import { PurchaseOrderArgsSchema, PurchaseOrderInputSchema } from '../outbox/operations/purchase-order-create.ts'
import type { PurchaseOrderArgs } from '../outbox/operations/purchase-order-create.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { safeError } from '../safe-error.ts'
import { brandZone } from '../today/result.ts'
import { XLSX_TYPE, orderFile, orderFileName } from './order-file.ts'
import { checkDay, newestStockRead } from './plan.ts'

const plain = (s: string) => s.trim().toLowerCase()
const listed = (names: readonly string[]) => names.slice(0, 10).join(', ') + (names.length > 10 ? ` and ${names.length - 10} more` : '')

/** The whole order for the products and quantities the agent gave, or what is missing to make it. Nothing is guessed. */
export async function orderArgs(db: D1Database, raw: Record<string, unknown>): Promise<{ args: PurchaseOrderArgs } | { why: string }> {
  const input = PurchaseOrderInputSchema.safeParse(raw)
  if (!input.success) return { why: invalidArgsText(input.error.issues) ?? 'Those details aren’t valid, so nothing was asked.' }
  const read = await newestStockRead(db, await brandZone(db))
  if (read === null) return { why: "Inhouse hasn't read this store's stock in full yet, so nothing was asked. Try again after the next store check." }
  const byId = new Map(read.variants.map(v => [v.variantId, v]))
  const lines = input.data.lines.map(l => ({ ...l, v: byId.get(l.variant_id) }))
  const strange = lines.filter(l => l.v === undefined).map(l => l.variant_id)
  if (strange.length > 0) return { why: `Nothing was asked: supply_get has no product with these ids: ${listed(strange)}.` }
  const known = lines.map(l => ({ quantity: l.quantity, v: l.v! }))
  const lacking = (what: string, of: typeof known) => ({ why: `Nothing was asked: ${what} for ${listed(of.map(l => l.v.title))}. Ask the person, save it with supply_save, then make the order.` })
  const noSupplier = known.filter(l => l.v.supply.supplier === null)
  if (noSupplier.length > 0) return lacking("there's no supplier", noSupplier)
  const noCost = known.filter(l => l.v.supply.unitCost === null)
  if (noCost.length > 0) return lacking("there's no unit cost", noCost)
  const suppliers = [...new Map(known.map(l => [plain(l.v.supply.supplier!), l.v.supply.supplier!])).values()]
  if (suppliers.length > 1) return { why: `Nothing was asked: these products come from ${suppliers.length} suppliers (${listed(suppliers)}). Make one order for each.` }
  const currencies = [...new Set(known.map(l => l.v.supply.unitCost!.currency))]
  if (currencies.length > 1) return { why: `Nothing was asked: these unit costs are in ${currencies.join(' and ')}. Ask the person for them in one currency and save them with supply_save.` }
  const noDays = known.filter(l => l.v.supply.deliveryDays === null)
  if (input.data.expected_on === undefined && noDays.length > 0) return lacking("there's no delivery time", noDays)
  const expectedOn = input.data.expected_on ?? plusDays(read.today, Math.max(...known.map(l => l.v.supply.deliveryDays!)))
  if (expectedOn < read.today || expectedOn > plusDays(read.today, 365)) return { why: `Nothing was asked: ${expectedOn} isn't within the next year. Today is ${read.today}.` }
  const args = PurchaseOrderArgsSchema.safeParse({
    supplier: suppliers[0], currency: currencies[0], expectedOn,
    lines: known.map(({ quantity, v }) => ({ variantId: v.variantId, sku: v.sku, title: v.title, quantity, unitCost: v.supply.unitCost!.minor })),
  })
  return args.success ? { args: args.data } : { why: invalidArgsText(args.error.issues) ?? 'That order can’t be made as it is, so nothing was asked.' }
}

/** What a send answers (outbox/hub-call.ts `ResultSchema`): made, or for sure not. */
type Answer = { ok: true; value: { ref: string } } | { ok: false; error: { code: 'upstream_unavailable' }; sent: 'no' }

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('')

/**
 * Makes the approved order: its row and lines, and its file in the task, in one write that is all or nothing. The same
 * approval run again answers the order it made and makes nothing (`file` null). When the write failed, whether the order is
 * there says what came of it; a throw is left for the dispatcher, which asks a person to check.
 */
export async function makeOrder(d: { db: D1Database; bucket: Pick<KeyedBucket, 'put'>; nowMs: number }, row: Pick<OutboxActionRow, 'id' | 'chat_id' | 'turn_id' | 'asked_by' | 'args_json'>): Promise<{ answer: Answer; file: TurnFile | null }> {
  const { db, nowMs } = d
  const order = PurchaseOrderArgsSchema.parse(JSON.parse(row.args_json))
  const made = (number: number): Answer => ({ ok: true, value: { ref: `${orderName(number)} is ready. Nothing was sent to ${[...order.supplier].slice(0, 120).join('')}.` } })
  const before = await db.prepare('SELECT (SELECT number FROM purchase_orders WHERE action_id = ?) AS mine, (SELECT COALESCE(MAX(number), 0) FROM purchase_orders) AS last').bind(row.id).first<{ mine: number | null; last: number }>()
  if (before!.mine !== null) return { answer: made(before!.mine), file: null }
  const number = before!.last + 1
  try {
    const tz = await brandZone(db)
    const bytes = orderFile(orderName(number), order, checkDay(tz, nowMs))
    const sha256 = hex(await crypto.subtle.digest('SHA-256', bytes))
    const fileId = newFileId()
    const name = orderFileName(orderName(number), order.supplier)
    const path = `outputs/${name}`
    const key = chatFileKey(row.chat_id, fileId)
    const levels = new Map((await db.prepare('SELECT variant_id, available, read_at_ms FROM stock_levels WHERE variant_id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(order.lines.map(l => l.variantId))).all<{ variant_id: string; available: number; read_at_ms: number }>()).results.map(l => [l.variant_id, l]))
    const lines = order.lines.map(l => {
      const at = levels.get(l.variantId)
      if (at === undefined) throw new Error('purchase order: a product with no stock read')
      return { ...l, before: at.available, on: checkDay(tz, at.read_at_ms) }
    })
    await d.bucket.put(key, bytes, { sha256, httpMetadata: { contentType: XLSX_TYPE } })
    await db.batch([
      db.prepare('INSERT INTO purchase_orders (number, action_id, supplier, currency, expected_on, created_by, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(number, row.id, order.supplier, order.currency, order.expectedOn, row.asked_by, nowMs),
      db.prepare(
        `INSERT INTO purchase_order_lines (order_number, variant_id, sku, title, quantity, unit_cost_minor, stock_before, stock_on)
          SELECT ?, value ->> '$.variantId', value ->> '$.sku', value ->> '$.title', value ->> '$.quantity', value ->> '$.unitCost', value ->> '$.before', value ->> '$.on' FROM json_each(?)`,
      ).bind(number, JSON.stringify(lines)),
      db.prepare("UPDATE chat_files SET replaced_at_ms = ? WHERE chat_id = ? AND path = ? AND state = 'saved' AND replaced_at_ms IS NULL").bind(nowMs, row.chat_id, path),
      db.prepare(
        `INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_by, created_at_ms)
          VALUES (?, ?, 'output', ?, ?, ?, ?, ?, ?, 'saved', ?, NULL, ?)`,
      ).bind(fileId, row.chat_id, path, name, XLSX_TYPE, bytes.byteLength, sha256, key, row.turn_id, nowMs),
    ])
    return { answer: made(number), file: row.turn_id === null ? null : { turnId: row.turn_id, fileId, name, bytes: bytes.byteLength, contentType: XLSX_TYPE } }
  } catch (err) {
    console.error({ event: 'purchase_order_failed', actionId: row.id, error: safeError(err) })
    const mine = await db.prepare('SELECT number FROM purchase_orders WHERE action_id = ?').bind(row.id).first<{ number: number }>()
    return { answer: mine !== null ? made(mine.number) : { ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' }, file: null }
  }
}
