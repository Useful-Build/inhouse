// A batch's rows (Stage 1 M3-B, N22): the item ids and the collecting key, the items' insert, the reads a card and the
// full list need, and the release of items' units back to a grant-backed batch's one use. Every write here is one
// statement that acts only where its caller's winning change left its stamp (sql.ts).
import { ACTION_ITEMS_PAGE, ActionDetailSchema, BATCH_FIRST_LINES } from '../../../shared/contract/actions.ts'
import type { ActionDetail, ActionItemRow, ActionItemsPage } from '../../../shared/contract/actions.ts'
import { operationEntry } from '../operations/index.ts'
import type { OperationEntry } from '../operations/types.ts'
import { all, stmt } from '../../db/sql.ts'
import type { Stmt } from '../../db/sql.ts'
import type { ItemReleaseReason } from '../../permissions/policy.ts'
import { sentInPart } from '../group/sql.ts'
import { largestCall } from '../sql.ts'
import type { Exists } from '../sql.ts'
import { scopeKeyOf } from '../../permissions/resolve.ts'
import type { OutboxActionRow, OutboxItemRow } from '../types.ts'
import { failedText, needsCheckText, orderNamesOf, partDoneText, sentText } from '../words.ts'

const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
/** An item's id: `oi_` + 128 random bits, kept across moves. */
export const newItemId = (): string => `oi_${base64url(crypto.getRandomValues(new Uint8Array(16)))}`

/** The collecting key (N22): operation, account, generation and scope key. One collecting batch per chat and key. */
export const coalesceKeyOf = (r: { operation: string; accountId: string; accountGen: number; scopeKey: string }): string =>
  `${r.operation}|${r.accountId}|${r.accountGen}|${r.scopeKey}`

/**
 * Stage 2 A4: the scope calls collect under (review round 1): the operation's `collectScope` of its scope (a tag call's
 * shop alone, its tags aside), else the scope itself, and its key. Calls on many tag sets then share one collecting card
 * per shop, so the chat's caps still bound them. A grant still covers only its exact scope (a collected card is exact).
 */
export function collectScope(operation: string, scope: Readonly<Record<string, string>>): { scope: Record<string, string>; scopeKey: string } {
  const entry = operationEntry(operation)
  if (!entry) throw new Error(`outbox: collecting for no operation (${operation})`)
  const s = entry.collectScope ? entry.collectScope(scope) : { ...scope }
  return { scope: s, scopeKey: scopeKeyOf(s) }
}

/** The batch row's own `payload_hash`: never a call's, so no call's payload ever matches a batch's row. */
export const batchPayloadHash = (actionId: string): string => `batch:${actionId}`

/** One item to insert. */
export interface NewItem {
  itemId: string
  n: number
  toolUseId: string | null
  args: unknown
  payloadHash: string
  line: string
  /** Stage 1 M3 (card details): the item's detail rows as stored (`detail_json`), or null. */
  detail?: string | null
  records: number
  units: number
  movedFrom?: string | null
}

/**
 * The items' insert as one statement over a JSON list (D1 binds at most 100 parameters a statement; a call over the bulk
 * threshold has up to 100 items), only where `onlyIf` holds, only into a batch row, and never at a position an approval
 * of that batch covers (0770's move trigger states the same for a move; an insert has no trigger, so a restore can put
 * answered batches back).
 */
export function insertItemsStmt(actionId: string, chatId: string, items: readonly NewItem[], nowMs: number, onlyIf: Exists): Stmt {
  const list = items.map(i => ({
    id: i.itemId, n: i.n, tu: i.toolUseId, a: JSON.stringify(i.args), h: i.payloadHash, l: i.line, r: i.records, u: i.units, m: i.movedFrom ?? null,
    d: i.detail ?? null,
  }))
  return stmt(
    `INSERT INTO outbox_items (item_id, action_id, n, chat_id, tool_use_id, args_json, payload_hash, line, records, units, moved_from,
       detail_json, state, created_at_ms, updated_at_ms)
     SELECT json_extract(j.value, '$.id'), ?, json_extract(j.value, '$.n'), ?, json_extract(j.value, '$.tu'), json_extract(j.value, '$.a'),
       json_extract(j.value, '$.h'), json_extract(j.value, '$.l'), json_extract(j.value, '$.r'), json_extract(j.value, '$.u'),
       json_extract(j.value, '$.m'), json_extract(j.value, '$.d'), 'pending', ?, ?
     FROM json_each(?) j
     WHERE EXISTS (SELECT 1 FROM outbox_actions a WHERE a.id = ? AND a.kind = 'batch'
         AND (a.approved_upto IS NULL OR json_extract(j.value, '$.n') > a.approved_upto))
       AND EXISTS (${onlyIf.sql})`,
    actionId, chatId, nowMs, nowMs, JSON.stringify(list), actionId, ...onlyIf.params,
  )
}

/**
 * Gives back the units of every item of `actionId` that `itemWhere` names (SQL over alias `i`, with its own params) from
 * the batch's one grant use, once per item (`permission_item_releases`), only where `onlyIf` holds and while the use is
 * unreleased. Inserts nothing for a batch with no grant. The item's state is always part of `itemWhere`, so an item that
 * went out is never given back. Run it before a statement that moves or renumbers the items (the key is the position the
 * use counted them at).
 */
export function releaseItemsStmt(p: {
  actionId: string; useRev: number; reason: ItemReleaseReason; atMs: number; itemWhere: { sql: string; params: readonly (string | number | null)[] }; onlyIf: Exists
}): Stmt {
  return stmt(
    `INSERT INTO permission_item_releases (id, action_id, action_rev, n, units, reason, at_ms)
     SELECT i.action_id || '#' || CAST(? AS INTEGER) || '#' || i.n, i.action_id, CAST(? AS INTEGER), i.n, i.units, ?, ?
     FROM outbox_items i
     WHERE i.action_id = ? AND (${p.itemWhere.sql})
       AND EXISTS (SELECT 1 FROM permission_uses u WHERE u.id = ? AND u.released_at_ms IS NULL)
       AND EXISTS (${p.onlyIf.sql})
     ON CONFLICT DO NOTHING`,
    p.useRev, p.useRev, p.reason, p.atMs, p.actionId, ...p.itemWhere.params, `${p.actionId}#${p.useRev}`, ...p.onlyIf.params,
  )
}

/**
 * What a batch card shows beyond its row (N33): the first 10 lines, the same items as rows (Stage 1 M3-U), their detail
 * rows (Stage 1 M3, card details: one per line, null where an item has none), and for a title, an item's arguments when
 * every item has the same value at the operation's `titleKey`. `largest`: the most units one of its calls
 * holds (sql.ts `largestCall`), which a limit on one call is read against. The totals and the count are the row's own.
 */
export interface BatchSummary { firstLines: string[]; firstRows: ActionItemRow[]; firstDetails: (ActionDetail | null)[]; same: unknown; failed: number; inPart: number; notRun: number; pending: number; largest: number }

/** A stored `detail_json` as the contract's detail, or null. A stored value that doesn't read is a bug: fail loud. */
export function storedDetail(json: string | null): ActionDetail | null {
  if (json === null) return null
  return ActionDetailSchema.parse(JSON.parse(json))
}

/**
 * Stage 1 M3-U: an item as a row, from its stored arguments (they passed the operation's strict schema when they were
 * stored; one that no longer parses is a bug, so it throws). An operation with no row of its own shows its line.
 */
export function itemRowOf(entry: OperationEntry, argsJson: string, line: string): ActionItemRow {
  if (!entry.itemRow) return { ref: '', change: line }
  return entry.itemRow(entry.args.parse(JSON.parse(argsJson)))
}

/**
 * The records a call changes: the store ids its card's facts are read for, else the record its row names (a stock change's
 * item). A draft order has no record yet, so its products stand in. A call that names none is a bug in its entry.
 */
export function recordsOf(entry: OperationEntry, args: unknown): string[] {
  const { orderIds, variantIds } = entry.facts?.(args) ?? { orderIds: [], variantIds: [] }
  const ids = [...orderIds, ...variantIds]
  if (ids.length > 0) return ids
  const ref = entry.itemRow?.(args).ref
  if (!ref) throw new Error(`outbox: a call of ${entry.key} names no record`)
  return [ref]
}

/** Each batch's first lines and rows, by its id (one read for a page of cards). Positions in order, whatever their state. */
export async function batchSummaries(db: D1Database, rows: readonly Pick<OutboxActionRow, 'id' | 'operation'>[]): Promise<Map<string, BatchSummary>> {
  const out = new Map<string, BatchSummary>()
  if (rows.length === 0) return out
  const entries = new Map(rows.map(r => {
    const entry = operationEntry(r.operation)
    if (!entry) throw new Error(`outbox: batch ${r.id} names no operation`)
    return [r.id, entry] as const
  }))
  for (const r of rows) out.set(r.id, { firstLines: [], firstRows: [], firstDetails: [], same: null, failed: 0, inPart: 0, notRun: 0, pending: 0, largest: 0 })
  const ids = rows.map(r => r.id)
  // At most 50 ids a read: each is a bound parameter.
  for (let at = 0; at < ids.length; at += 50) {
    const part = ids.slice(at, at + 50)
    const items = await all<{ action_id: string; line: string; args_json: string; detail_json: string | null }>(db, stmt(
      `SELECT action_id, line, args_json, detail_json FROM outbox_items WHERE action_id IN (${part.map(() => '?').join(', ')}) AND n <= ? ORDER BY action_id, n`,
      ...part, BATCH_FIRST_LINES,
    ))
    for (const i of items) {
      const s = out.get(i.action_id)!
      s.firstLines.push(i.line)
      s.firstRows.push(itemRowOf(entries.get(i.action_id)!, i.args_json, i.line))
      s.firstDetails.push(storedDetail(i.detail_json))
    }
    const counts = await all<{ action_id: string; failed: number; in_part: number; not_run: number; pending: number; largest: number }>(db, stmt(
      `SELECT i.action_id, SUM(i.state = 'failed') AS failed, SUM(i.state = 'sent' AND ${sentInPart('i')}) AS in_part, SUM(i.state = 'withdrawn') AS not_run, SUM(i.state = 'pending') AS pending, ${largestCall('units', 'i.action_id')} AS largest
       FROM outbox_items i WHERE i.action_id IN (${part.map(() => '?').join(', ')}) GROUP BY i.action_id`, ...part,
    ))
    for (const c of counts) Object.assign(out.get(c.action_id)!, { failed: c.failed, inPart: c.in_part, notRun: c.not_run, pending: c.pending, largest: c.largest })
  }
  // A title that names what every item shares (the same tags) reads whether they all do: one read per such batch.
  for (const r of rows) {
    const entry = entries.get(r.id)!
    if (!entry.titleKey) continue
    const got = await all<{ keys: number; sample: string | null }>(db, stmt(
      'SELECT COUNT(DISTINCT json_extract(args_json, ?)) AS keys, MIN(args_json) AS sample FROM outbox_items WHERE action_id = ?', entry.titleKey, r.id,
    ))
    const g = got[0]
    if (g && g.keys === 1 && g.sample !== null) out.get(r.id)!.same = entry.args.parse(JSON.parse(g.sample))
  }
  return out
}

/** One item's outcome in server words, once it has one. */
function itemResult(i: Pick<OutboxItemRow, 'state' | 'result_json'>, detail: ActionDetail | null): string | undefined {
  if (i.state === 'sent') return sentText(i.result_json, orderNamesOf(detail))
  if (i.state === 'failed') return failedText(i.result_json, orderNamesOf(detail))
  if (i.state === 'needs_check') return needsCheckText(i.result_json, orderNamesOf(detail))
  return undefined
}

/** A page of a batch's items after position `after` (route 125). */
export async function itemsPage(db: D1Database, batch: Pick<OutboxActionRow, 'id' | 'operation'>, after: number): Promise<ActionItemsPage> {
  const entry = operationEntry(batch.operation)
  if (!entry) throw new Error(`outbox: batch ${batch.id} names no operation`)
  const rows = await all<Pick<OutboxItemRow, 'n' | 'line' | 'state' | 'result_json' | 'args_json' | 'detail_json'>>(db, stmt(
    'SELECT n, line, state, result_json, args_json, detail_json FROM outbox_items WHERE action_id = ? AND n > ? ORDER BY n LIMIT ?', batch.id, after, ACTION_ITEMS_PAGE + 1,
  ))
  const page = rows.slice(0, ACTION_ITEMS_PAGE)
  const more = rows.length > ACTION_ITEMS_PAGE
  return {
    items: page.map(r => {
      const detail = storedDetail(r.detail_json)
      const part = partDoneText(r.state, r.result_json, orderNamesOf(detail))
      const result = part ?? itemResult(r, detail)
      return {
        n: r.n, line: r.line, row: itemRowOf(entry, r.args_json, r.line), state: r.state, ...(result !== undefined ? { result } : {}), ...(part !== null ? { partDone: true as const } : {}),
        ...(detail !== null ? { detail } : {}),
      }
    }),
    ...(more ? { next: page.at(-1)!.n } : {}),
  }
}

/** An item by the call that made it (a collected call's replay), wherever it sits now. */
export const itemByCall = (chatId: string, toolUseId: string): Stmt =>
  stmt('SELECT * FROM outbox_items WHERE chat_id = ? AND tool_use_id = ?', chatId, toolUseId)
