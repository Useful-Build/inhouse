// The brand's purchase orders (`purchase_orders`): filled in from what's known (order-args.ts), made once a person
// approves, and counted as on their way until the stock comes in, the day it's expected passes or a person closes it.
// Inhouse never contacts a supplier: an order is a record and a file, and the person sends it.
import { arrivesOn, orderReady } from '../../shared/purchase-order.ts'
import { orderName } from '../../shared/reorder.ts'
import type { TurnFile } from '../../shared/contract/runs.ts'
import { chatFileKey } from '../db/r2-keys.ts'
import type { KeyedBucket } from '../db/r2-keys.ts'
import { newFileId } from '../files-io/bytes.ts'
import { PurchaseOrderArgsSchema } from '../outbox/operations/purchase-order-create.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { DAY_PASSED } from '../outbox/words.ts'
import { safeError } from '../safe-error.ts'
import { brandZone } from '../today/result.ts'
import { XLSX_TYPE, orderFile, orderFileName } from './order-file.ts'
import { checkDay } from './plan.ts'
import { WORDS } from './words.ts'

/** What a send answers (outbox/hub-call.ts `ResultSchema`): made, or for sure not. */
type Answer = { ok: true; value: { ref: string } } | { ok: false; error: { code: 'upstream_unavailable' | typeof DAY_PASSED }; sent: 'no' }

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('')

/**
 * Makes the approved order: its row and lines, and its file in the task, in one write that is all or nothing. The same
 * approval run again answers the order it made and makes nothing (`file` null). When the write failed, whether the order is
 * there says what came of it; a throw is left for the dispatcher, which asks a person to check.
 */
export async function makeOrder(d: { db: D1Database; bucket: Pick<KeyedBucket, 'put'>; nowMs: number }, row: Pick<OutboxActionRow, 'id' | 'chat_id' | 'turn_id' | 'asked_by' | 'args_json'>): Promise<{ answer: Answer; file: TurnFile | null }> {
  const { db, nowMs } = d
  const asked = PurchaseOrderArgsSchema.parse(JSON.parse(row.args_json))
  const before = await db.prepare('SELECT (SELECT number FROM purchase_orders WHERE action_id = ?1) AS mine, (SELECT expected_on FROM purchase_orders WHERE action_id = ?1) AS day, (SELECT COALESCE(MAX(number), 0) FROM purchase_orders) AS last')
    .bind(row.id).first<{ mine: number | null; day: string | null; last: number }>()
  const made = (number: number, day: string): Answer => ({ ok: true, value: { ref: orderReady(number, asked.supplier, asked.deliveryDays === undefined ? undefined : WORDS.day(day)) } })
  if (before!.mine !== null) return { answer: made(before!.mine, before!.day!), file: null }
  const tz = await brandZone(db)
  const today = checkDay(tz, nowMs)
  const order = { ...asked, expectedOn: arrivesOn(asked, today) }
  // The person approved a day that is gone: an order for it would never count as on its way, so none is made.
  if (order.expectedOn < today) return { answer: { ok: false, error: { code: DAY_PASSED }, sent: 'no' }, file: null }
  const number = before!.last + 1
  try {
    const bytes = orderFile(orderName(number), order, today)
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
    return { answer: made(number, order.expectedOn), file: row.turn_id === null ? null : { turnId: row.turn_id, fileId, name, bytes: bytes.byteLength, contentType: XLSX_TYPE } }
  } catch (err) {
    console.error({ event: 'purchase_order_failed', actionId: row.id, error: safeError(err) })
    const mine = await db.prepare('SELECT number, expected_on FROM purchase_orders WHERE action_id = ?').bind(row.id).first<{ number: number; expected_on: string }>()
    // Another order took the number meanwhile (a send that outlived its time): made again with the next one.
    if (mine === null && await db.prepare('SELECT 1 FROM purchase_orders WHERE number = ?').bind(number).first() !== null) return makeOrder(d, row)
    return { answer: mine !== null ? made(mine.number, mine.expected_on) : { ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' }, file: null }
  }
}
