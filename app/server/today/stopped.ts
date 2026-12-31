// Which records the brand's own sent changes have stopped selling (or overselling), by the names a Today card lists them
// under. A card names its records by SKU or title, in its `sources`; a change names one Shopify id, and keeps the store's
// own SKU and title for that id beside it (`detail_json`). The two meet on the exact name only. Shopify allows one SKU on
// two variants, and a change made in Shopify itself is never seen, so what is said from this is what was done, never what
// the store is set to now; a name that can't be placed is left out, and the card then reads as it did before.
import type { ProblemKey } from '../../shared/contract/today-kinds.ts'
import type { CeilingOperationKey } from '../../shared/packs/installed.ts'
import { all, stmt } from '../db/sql.ts'

/** How far back a stop still counts: past this the store may well have been set up again by hand. */
const STOP_COUNTS_MS = 30 * 86_400_000

/** A stop that went out, or an undo that did or may have. `record`: the Shopify id it changed. */
export interface StopRow { operation: string; record: string; detail: string | null }

/** The names whose every record's newest change is `stop`. `rows`: oldest first. */
export function stoppedNames(rows: readonly StopRow[], stop: string, undo: string): Set<string> {
  const records = new Map<string, { stopped: boolean; names: Set<string> }>()
  for (const r of rows) {
    if (r.operation !== stop && r.operation !== undo) continue
    const names = records.get(r.record)?.names ?? new Set<string>()
    const detail = r.detail === null ? null : JSON.parse(r.detail) as { rows: { product?: string; sku?: string }[] }
    // One change is one record, so its detail has one row; a title cut short is no exact name.
    for (const { product, sku } of detail?.rows ?? []) for (const n of [product, sku]) if (n !== undefined && !n.endsWith('…')) names.add(n)
    records.set(r.record, { stopped: r.operation === stop, names })
  }
  const of = (stopped: boolean) => [...records.values()].flatMap(r => (r.stopped === stopped ? [...r.names] : []))
  const selling = new Set(of(false))
  return new Set(of(true).filter(n => !selling.has(n)))
}

/**
 * The changes `stoppedNames` reads, in this store. A stop counts once it went out; an undo as soon as it may have, and
 * when the store answered that the record was already back. Two at one time stay in the order they were made (`rowid`):
 * a stop and its undo swapped would say the opposite.
 */
export const stopRows = (db: D1Database, stops: readonly { stop: string; undo: string }[], shop: string, nowMs: number): Promise<StopRow[]> => all<StopRow>(db, stmt(
  `SELECT operation, COALESCE(json_extract(args, '$.variantId'), json_extract(args, '$.productId')) AS record, detail FROM (
     SELECT a.operation, a.args_json AS args, a.detail_json AS detail, a.state, a.result_json AS result, a.scope_json AS scope, a.updated_at_ms, COALESCE(a.claimed_at_ms, a.updated_at_ms) AS at_ms, a.rowid AS made
       FROM outbox_actions a WHERE a.kind = 'single' AND a.updated_at_ms > ?1
     UNION ALL
     SELECT a.operation, i.args_json, i.detail_json, i.state, i.result_json, a.scope_json, a.updated_at_ms, COALESCE(i.claimed_at_ms, i.updated_at_ms), a.rowid
       FROM outbox_actions a JOIN outbox_items i ON i.action_id = a.id WHERE a.kind = 'batch' AND a.updated_at_ms > ?1)
   WHERE json_extract(scope, '$.shop') = ?2
     AND ((operation IN (SELECT value FROM json_each(?3)) AND state = 'sent')
       OR (operation IN (SELECT value FROM json_each(?4)) AND (state IN ('sending', 'sent', 'needs_check') OR json_extract(result, '$.already'))))
   ORDER BY at_ms, made`, nowMs - STOP_COUNTS_MS, shop, JSON.stringify(stops.map(s => s.stop)), JSON.stringify(stops.map(s => s.undo))))

/** One restock a fix of returns sent: the item and place by their Shopify ids. `unclear`: nobody has said whether it went out. */
export interface Restock { item: string; location: string; units: number; atMs: number; unclear: boolean }
/** Units that went out, and units of a change nobody has said went out or not. */
export interface Restocked { added: number; unclear: number }

/**
 * What fixes of returns that weren't restocked have added to stock in this store with a plain stock change, newest
 * first. That change can't name a return, so the store lists the same returns as not restocked after it, and the next
 * check finds them again. A fix that processes the return isn't listed: the store stops listing that return itself.
 */
export const restocksSent = async (db: D1Database, shop: string, nowMs: number): Promise<Restock[]> => (await all<Omit<Restock, 'unclear'> & { unclear: number }>(db, stmt(
  `SELECT json_extract(args, '$.inventoryItemId') AS item, json_extract(args, '$.locationId') AS location, json_extract(args, '$.quantity') AS units, at_ms AS atMs, state = 'needs_check' AS unclear FROM (
     SELECT a.args_json AS args, a.state, a.operation, a.chat_id, a.scope_json AS scope, COALESCE(a.claimed_at_ms, a.updated_at_ms) AS at_ms FROM outbox_actions a WHERE a.kind = 'single' AND a.updated_at_ms > ?1
     UNION ALL
     SELECT i.args_json, i.state, a.operation, a.chat_id, a.scope_json, COALESCE(i.claimed_at_ms, i.updated_at_ms) FROM outbox_actions a JOIN outbox_items i ON i.action_id = a.id WHERE a.kind = 'batch' AND a.updated_at_ms > ?1)
   WHERE operation = ?2 AND state IN ('sent', 'needs_check') AND json_extract(scope, '$.shop') = ?3
     AND chat_id IN (SELECT chat_id FROM today_fixes WHERE kind = ?4) ORDER BY at_ms DESC`,
  nowMs - STOP_COUNTS_MS, 'shopify.inventory.restock' satisfies CeilingOperationKey, shop, RESTOCKED_KIND))).map(r => ({ ...r, unclear: r.unclear === 1 }))

/** Their units, as the card says them. */
export const unitsRestocked = (sent: readonly Restock[]): Restocked => {
  const units = (unclear: boolean) => sent.reduce((n, r) => (r.unclear === unclear ? n + r.units : n), 0)
  return { added: units(false), unclear: units(true) }
}
export const RESTOCKED_KIND = 'returns-not-restocked' satisfies ProblemKey
