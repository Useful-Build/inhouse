// The canonical tables: one rule per D1 table that can't be rebuilt from another. The canonical set is the
// table registry's `d1` entries (ops/tables) without `derived`, and each must have a rule here. A `derived` entry (an
// FTS5 index) is rebuilt from its source tables instead (ops/backup/fts, later): the backup skips it and its shadow
// tables. `canonicalTables` throws by name on anything else (an unregistered table, a virtual table that isn't derived).
// D1's own tables (`d1_migrations`, `sqlite_*`, `_cf_*`) aren't backed up: a restore's target is migrated to the
// same level instead.
import { SLACK_CHANNELS_MAX } from '../../shared/contract/slack.ts'
import { BRAND_PRIVATE_SKILLS_MAX, BRAND_TEAM_SKILLS_MAX } from '../../shared/protocol/skill-caps.ts'
import { tables as realRegistry } from '../tables/index.ts'
import type { TableEntry } from '../tables/types.ts'
import { BackupError } from './errors.ts'

/** A `snapshot` table is read whole inside one batch; past this the batch's result is too big to hold. */
export const SNAPSHOT_MAX_ROWS = 10_000

/**
 * The most people, removed ones included, the sizes of the per-person tables read whole are worked out for. Nothing
 * enforces it: a brand is tens of people, invited one at a time.
 */
export const PEOPLE_ASSUMED = 500
/** `m_system` and `m_smoke`, the rows `members` holds beside the people. */
export const SERVICE_MEMBERS = 2
/**
 * The most settings rows with an id in their key (`a:`, `l:`, `tm:`) the size of `settings` is worked out for. Nothing
 * enforces it: `a:` alone allows 10,000.
 */
export const PATTERN_SETTINGS_ASSUMED = 1_000

export interface TableRule {
  name: string
  /** The primary key, in order. An `append_only` table's is one integer column (its id). */
  orderBy: readonly string[]
  /**
   * `snapshot`: read in full inside the point batch. `append_only`: rows are only ever added with a rising id, so the
   * point batch records its max id and the rows at or below it are read after.
   * `insert_only`: rows are never updated but the key isn't one rising integer; the point batch records the
   * largest `createdColumn` value (the point) and the row count, and the rows created at or before the point are read
   * after, by primary key. A count that differs at the read marks the table `paged` in the manifest.
   * `paged`: a table that can pass 10,000 rows, read by primary key after the point batch, keeping only
   * the rows created at or before its point (so a row whose parent was created after the point batch stays out). D1 has
   * no read snapshot across queries, so an update during the read may show: the manifest and the restore record mark it
   * `paged`.
   */
  mode: 'snapshot' | 'append_only' | 'insert_only' | 'paged'
  /**
   * The column that bounds the rows read after the point batch: a creation time (epoch ms), or a number that only rises
   * as rows are made (`rowid` too, where no row is deleted during a backup). Required on `insert_only` and `paged`, optional on `append_only` (where a deleted top row's rowid
   * can be reused), never on `snapshot`. An update that moves it during the read drops that row from this backup.
   * `null`, on a `paged` table only: no column stays put, so every row is read, by key. Never for another table's parent.
   */
  createdColumn?: string | null
  /** `snapshot` only: the most rows the table holds. A table with no such size is paged. */
  maxRows?: number
  /**
   * Rows per read page after the point batch (default `READ_PAGE_ROWS`, 5,000). Smaller for a table with unbounded
   * text columns, so a page stays under D1's 50 MB result limit at a 100 KB average row
   * (https://developers.cloudflare.com/d1/platform/limits/, read 2026-11-22); a page past it fails the backup loudly.
   */
  pageRows?: number
  /** Tables whose rows must be restored first (foreign keys). */
  after?: readonly string[]
  /** Columns that hold an R2 key (the restore reports the keys whose object is gone). */
  r2KeyColumns?: readonly string[]
}

export const TABLE_RULES: readonly TableRule[] = [
  { name: 'members', orderBy: ['id'], mode: 'snapshot', maxRows: PEOPLE_ASSUMED + SERVICE_MEMBERS, r2KeyColumns: ['photo_key'] },
  { name: 'settings', orderBy: ['owner', 'key'], mode: 'snapshot', maxRows: 6_000 },
  { name: 'support_grants', orderBy: ['id'], mode: 'snapshot', maxRows: 1_000 },
  // `actor_id` references members(id), and D1 enforces foreign keys.
  { name: 'audit_log', orderBy: ['id'], mode: 'append_only', after: ['members'] },
  // `after` comes from each table's foreign keys (tables.test.ts reads them from the migrated schema). A table that
  // grows with the brand's work and has no cap is `paged`, or, when it's never updated, `insert_only` by its creation
  // time or `append_only` (tables.test.ts fails on any UPDATE or REPLACE of those in the product). One that stays
  // `snapshot` states its largest size in `maxRows`: a cap the code holds, one row per person, one per day, or rows an
  // Admin adds by hand.
  { name: 'chats', orderBy: ['id'], mode: 'paged', createdColumn: 'created_at_ms', after: ['members'] },
  // Only ever inserted (`ON CONFLICT(id) DO NOTHING`, server/do/brand-agent/projection.ts); tables.test.ts fails on
  // any UPDATE or REPLACE in the product's code.
  { name: 'chat_messages', orderBy: ['n'], mode: 'append_only', createdColumn: 'at_ms', pageRows: 500, after: ['chats'] },
  // No foreign key, but a tool call belongs to its chat.
  { name: 'tool_calls', orderBy: ['turn_id', 'n'], mode: 'insert_only', createdColumn: 'at_ms', after: ['chats'] },
  { name: 'chat_files', orderBy: ['id'], mode: 'paged', createdColumn: 'created_at_ms', after: ['chats'], r2KeyColumns: ['r2_key', 'preview_key'] },
  // A row a month.
  { name: 'usage_months', orderBy: ['month'], mode: 'snapshot', maxRows: 1_200 },
  { name: 'usage_jobs', orderBy: ['job_id'], mode: 'paged', createdColumn: 'created_at_ms' },
  { name: 'usage_turns', orderBy: ['turn_id'], mode: 'paged', createdColumn: 'created_at_ms', after: ['usage_months'] },
  { name: 'usage_extends', orderBy: ['turn_id', 'call_id'], mode: 'paged', createdColumn: 'at_ms', after: ['usage_turns'] },
  { name: 'audit_copy_state', orderBy: ['id'], mode: 'snapshot', maxRows: 1 },
  // Connections and Slack channels an Admin adds by hand.
  { name: 'connector_accounts', orderBy: ['account_id'], mode: 'snapshot', maxRows: 1_000, after: ['members'] },
  { name: 'notify_channels', orderBy: ['channel_id'], mode: 'snapshot', maxRows: 1_000, after: ['members'] },
  { name: 'notify_channel_list', orderBy: ['id'], mode: 'snapshot', maxRows: 1 },
  { name: 'notify_sends', orderBy: ['id'], mode: 'paged', createdColumn: 'at_ms' },
  { name: 'slack_settings', orderBy: ['id'], mode: 'snapshot', maxRows: 1, after: ['members'] },
  { name: 'slack_channels', orderBy: ['channel_id'], mode: 'snapshot', maxRows: SLACK_CHANNELS_MAX, after: ['members'] },
  { name: 'slack_links', orderBy: ['member_id'], mode: 'snapshot', maxRows: PEOPLE_ASSUMED, after: ['members'] },
  { name: 'slack_link_starts', orderBy: ['nonce'], mode: 'snapshot', maxRows: PEOPLE_ASSUMED, after: ['members'] },
  // A thread per task started in Slack, and a row per message said there: the parent first, each bounded by its own
  // time. `taken_at_ms` moves only while a message is still unsent.
  { name: 'slack_threads', orderBy: ['chat_id'], mode: 'paged', createdColumn: 'started_at_ms', after: ['chats'] },
  { name: 'slack_posts', orderBy: ['key'], mode: 'paged', createdColumn: 'taken_at_ms', after: ['slack_threads'] },
  { name: 'slack_inbox', orderBy: ['key'], mode: 'paged', createdColumn: 'received_at_ms' },
  { name: 'team_requests', orderBy: ['id'], mode: 'paged', createdColumn: 'created_at_ms', after: ['members'] },
  { name: 'brand_skills', orderBy: ['id'], mode: 'snapshot', maxRows: BRAND_TEAM_SKILLS_MAX + PEOPLE_ASSUMED * BRAND_PRIVATE_SKILLS_MAX, after: ['members'] },
  { name: 'memories', orderBy: ['n'], mode: 'paged', createdColumn: 'created_at_ms', after: ['members'] },
  { name: 'routines', orderBy: ['id'], mode: 'paged', createdColumn: 'created_at_ms', pageRows: 500, after: ['members'] },
  // A slot is created when it's claimed.
  { name: 'routine_slots', orderBy: ['slot_key'], mode: 'paged', createdColumn: 'claimed_at_ms', pageRows: 500, after: ['routines'] },
  { name: 'routine_alerts', orderBy: ['code'], mode: 'snapshot', maxRows: 100 },
  { name: 'today_items', orderBy: ['id'], mode: 'paged', createdColumn: 'created_at_ms', pageRows: 500, after: ['routine_slots'] },
  { name: 'today_aside', orderBy: ['item_id'], mode: 'paged', createdColumn: null, after: ['members'] },
  // 0942: at most 40 open rows, and every removed one stays.
  { name: 'check_rules', orderBy: ['id'], mode: 'paged', createdColumn: 'made_at_ms', after: ['members'] },
  // 0920: a row per fix started from Today, updated when it's started again or closes. After the items: an open fix's card
  // is one. Bounded by rowid, which a restart
  // doesn't move; a fix opened mid-read gets a higher one, so two open ones of a kind never both get in.
  { name: 'today_fixes', orderBy: ['id'], mode: 'paged', createdColumn: 'rowid', pageRows: 500, after: ['members', 'today_items'] },
  // 0901: at most a row per day each, upserted by the figures task: 27 years fit one snapshot.
  { name: 'today_figure_days', orderBy: ['local_date'], mode: 'snapshot', maxRows: SNAPSHOT_MAX_ROWS },
  { name: 'today_summaries', orderBy: ['local_date'], mode: 'snapshot', maxRows: SNAPSHOT_MAX_ROWS },
  // 0941: a row per fact of each variant, a row per day, and a row per variant the check read. A big catalogue passes
  // 10,000, and an upsert moves the only time columns, so the two by variant are read by key.
  { name: 'product_supply', orderBy: ['variant_id', 'fact'], mode: 'paged', createdColumn: null, after: ['members'] },
  { name: 'supplier_supply', orderBy: ['supplier', 'fact'], mode: 'paged', createdColumn: null, after: ['members'] },
  { name: 'stock_sales_days', orderBy: ['local_date'], mode: 'snapshot', maxRows: SNAPSHOT_MAX_ROWS },
  { name: 'stock_levels', orderBy: ['variant_id'], mode: 'paged', createdColumn: null },
  { name: 'stock_out_days', orderBy: ['day_key'], mode: 'paged', createdColumn: 'read_at_ms' },
  // 0967: a day's row is updated by each of its checks.
  { name: 'stock_day_levels', orderBy: ['day_key'], mode: 'paged', createdColumn: null },
  // 0944: an order is updated when it closes, and its lines' stock when an earlier order of the same product comes in.
  // Both are bounded by the order's number, which only rises, so a line is never read without its order.
  { name: 'purchase_orders', orderBy: ['number'], mode: 'paged', createdColumn: 'number', after: ['members'] },
  { name: 'purchase_order_lines', orderBy: ['order_number', 'variant_id'], mode: 'paged', createdColumn: 'order_number', after: ['purchase_orders'] },
  // 0912: a row per valid run of the check (up to four a day), never updated.
  { name: 'today_picks', orderBy: ['slot_key'], mode: 'insert_only', createdColumn: 'created_at_ms' },
  // `activity_no_update` refuses every UPDATE (0230).
  { name: 'activity_lines', orderBy: ['n'], mode: 'append_only', createdColumn: 'at_ms', after: ['members'] },
  { name: 'notices', orderBy: ['id'], mode: 'paged', createdColumn: 'at_ms', pageRows: 500, after: ['members'] },
  { name: 'notice_reads', orderBy: ['member_id', 'notice_id'], mode: 'insert_only', createdColumn: 'at_ms', after: ['members', 'notices'] },
  { name: 'library_uploads', orderBy: ['id'], mode: 'paged', createdColumn: 'created_at_ms', after: ['members'], r2KeyColumns: ['r2_key'] },
  // A row per library file ever deleted, with no time column of its own: read by key.
  { name: 'library_marks', orderBy: ['file_id'], mode: 'paged', createdColumn: null, after: ['members'] },
  // The egress record. `egress_fetches_no_update` refuses every UPDATE (0600), and rows only ever arrive with a
  // rising n.
  { name: 'egress_fetches', orderBy: ['n'], mode: 'append_only' },
  // Keyed token digests for the fetch leak check (0705). Upserted on re-sighting, capped at 200,000 rows.
  { name: 'egress_taint', orderBy: ['digest'], mode: 'paged', createdColumn: 'seen_at_ms' },
  // Stage 2 S-18 (0890): a big file's filter rows, written whole and refreshed (`seen_at_ms` moves) on a re-read: paged.
  { name: 'egress_taint_files', orderBy: ['n'], mode: 'paged', createdColumn: 'seen_at_ms' },
  // P8a F2: a row per data request Shopify sends, updated when it closes.
  { name: 'privacy_requests', orderBy: ['id'], mode: 'paged', createdColumn: 'received_at_ms', pageRows: 500 },
  // A row per read of customer details, updated when a redact request closes (its customer id is cleared).
  { name: 'customer_data_reads', orderBy: ['id'], mode: 'paged', createdColumn: 'at_ms', pageRows: 500 },
  // Dictation: insert-only (a use's audio time is set once, right after), growing with every clip: paged.
  { name: 'dictation_uses', orderBy: ['id'], mode: 'paged', createdColumn: 'at_ms' },
  // The ceiling is a row per operation. Revoked grants stay, and a grant's holder references members. The uses are
  // updated too (a release) and grow with every grant-backed send.
  { name: 'permission_ceiling', orderBy: ['operation'], mode: 'snapshot', maxRows: 500 },
  { name: 'permission_grants', orderBy: ['id'], mode: 'paged', createdColumn: 'granted_at_ms', after: ['members'] },
  { name: 'permission_uses', orderBy: ['id'], mode: 'paged', createdColumn: 'at_ms' },
  // Insert-only, growing with every batch item given back: paged.
  { name: 'permission_item_releases', orderBy: ['id'], mode: 'paged', createdColumn: 'at_ms' },
  // The gate is one row; the actions are updated through their life and grow with every write: paged. A
  // restore holds the outbox (M2-R: every restored approved or sending row to "Needs a check").
  { name: 'outbox_gate', orderBy: ['id'], mode: 'snapshot', maxRows: 1 },
  { name: 'outbox_actions', orderBy: ['id'], mode: 'paged', createdColumn: 'created_at_ms' },
  // A batch's items, updated through their send and growing with every batch: paged, restored after their
  // batches (no foreign key, but an item belongs to its batch). A restore holds them with their batch (every pending or
  // sending item of a held batch to "Needs a check").
  { name: 'outbox_items', orderBy: ['item_id'], mode: 'paged', createdColumn: 'created_at_ms', after: ['outbox_actions'] },
  // A row per question the agent asks, updated once or twice (answered, delivered).
  { name: 'questions', orderBy: ['id'], mode: 'paged', createdColumn: 'created_at_ms', pageRows: 500 },
  // The eval write log and its faults, written only on the eval deployment and cleared per case-repeat;
  // empty everywhere else, so whole snapshots.
  { name: 'eval_write_log', orderBy: ['n'], mode: 'snapshot', maxRows: SNAPSHOT_MAX_ROWS },
  { name: 'eval_write_fault', orderBy: ['operation'], mode: 'snapshot', maxRows: 500 },
  // The eval deployment's fake Slack workspace, likewise.
  { name: 'eval_slack_channel', orderBy: ['channel_id'], mode: 'snapshot', maxRows: 100 },
  { name: 'eval_slack_message', orderBy: ['ts'], mode: 'snapshot', maxRows: SNAPSHOT_MAX_ROWS, after: ['eval_slack_channel'] },
  { name: 'eval_fixture_log', orderBy: ['seq'], mode: 'snapshot', maxRows: SNAPSHOT_MAX_ROWS },
  { name: 'eval_fixture_switch', orderBy: ['address'], mode: 'snapshot', maxRows: 500 },
  // 0800: the copy of the tools connected by address, at most 20 live a brand plus a tombstone per one removed by hand, and
  // at most 500 tools each (CONNECTION_TOOLS_MAX): whole snapshots, the tools after their connections (a foreign key). The own-token digests
  // grow with every capture, and `seen_at_ms` moves on a repeat (as egress_taint): paged.
  { name: 'tool_connections', orderBy: ['account_id'], mode: 'snapshot', maxRows: 1_000 },
  { name: 'tool_connection_tools', orderBy: ['account_id', 'name'], mode: 'snapshot', maxRows: SNAPSHOT_MAX_ROWS, after: ['tool_connections'] },
  { name: 'connection_tokens', orderBy: ['n'], mode: 'paged', createdColumn: 'seen_at_ms' },
  // The tool-link digests grow with every answer that holds a link, and `seen_at_ms` moves on a repeat: paged, as above.
  { name: 'chat_tool_links', orderBy: ['n'], mode: 'paged', createdColumn: 'seen_at_ms' },
]

/** A name that goes into SQL as a quoted identifier: letters, digits and `_` only. */
export const ident = (name: string): string => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new BackupError('bad_identifier', name)
  return `"${name}"`
}

/** D1's own tables: never backed up (the target is migrated to the same level instead). */
export const D1_INTERNAL = /^(?:d1_migrations$|sqlite_|_cf_)/
export const isVirtual = (sql: string) => /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(sql)
/** An FTS5 virtual table: the only kind a `derived` entry may name (its shadow tables are skipped with it). */
const isFts5 = (sql: string) => isVirtual(sql) && /\bUSING\s+fts5\b/i.test(sql)

export interface DerivedTable { name: string; from: string[] }

/**
 * The canonical tables' rules in restore order (each table after the tables in its `after`), and the derived tables
 * (registry entries with `derived`, FTS5 indexes rebuilt rather than backed up, sorted by name), checked against the
 * registry and the database's own schema. Throws by name on: a table in the database that's in no entry (and isn't
 * D1's own or, per SQLite, a shadow of a registered virtual table), a virtual table whose entry isn't `derived`, a `derived`
 * entry that isn't an FTS5 virtual table, an entry with no table, a canonical entry with no rule, a rule with no entry
 * or for a derived table, a derived table built from a table that isn't canonical.
 */
export async function canonicalTables(db: D1Database, registry: readonly TableEntry[] = realRegistry, rules: readonly TableRule[] = TABLE_RULES): Promise<{ rules: TableRule[]; derived: DerivedTable[] }> {
  const entries = registry.filter(e => e.kind === 'd1')
  const canonical = entries.filter(e => !e.derived).map(e => e.name)
  const derived = entries.filter(e => e.derived).map(e => ({ name: e.name, from: [...(e.derived?.from ?? [])] })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const schema = new Map((await db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all<{ name: string; sql: string | null }>()).results.map(r => [r.name, r.sql ?? '']))
  const shadows = await shadowTables(db, entries.filter(e => isVirtual(schema.get(e.name) ?? '')).map(e => e.name))
  for (const [name, sql] of schema) {
    if (D1_INTERNAL.test(name) || entries.some(e => e.name === name) || shadows.has(name)) continue
    throw new BackupError(isVirtual(sql) ? 'virtual_table' : 'unregistered_table', `${name}: in no registry entry`)
  }
  for (const d of derived) {
    const sql = schema.get(d.name)
    if (sql === undefined) throw new BackupError('missing_table', d.name)
    if (!isFts5(sql)) throw new BackupError('derived_not_virtual', `${d.name}: not an FTS5 virtual table`)
    if (rules.some(r => r.name === d.name)) throw new BackupError('rule_for_derived', d.name)
    if (d.from.length === 0 || d.from.some(f => !canonical.includes(f))) throw new BackupError('derived_from_unknown', `${d.name} from [${d.from.join(', ')}]`)
  }
  for (const name of canonical) {
    const sql = schema.get(name)
    if (sql === undefined) throw new BackupError('missing_table', name)
    if (isVirtual(sql)) throw new BackupError('virtual_table', `${name}: its entry isn't derived`)
    if (!rules.some(r => r.name === name)) throw new BackupError('no_rule', name)
  }
  for (const r of rules) if (!canonical.includes(r.name)) throw new BackupError('rule_without_entry', r.name)
  for (const r of rules) await checkMode(db, r)
  return { rules: restoreOrder(rules), derived }
}

/**
 * An `insert_only` or `paged` rule names a real creation column, an `append_only` one may, and a `snapshot` one
 * doesn't. Throws `mode_rule` by name.
 */
async function checkMode(db: D1Database, r: TableRule): Promise<void> {
  if (r.mode === 'snapshot') {
    if (r.createdColumn !== undefined) throw new BackupError('mode_rule', `${r.name}: createdColumn is not for snapshot`)
    return
  }
  if (r.createdColumn === null) {
    if (r.mode !== 'paged') throw new BackupError('mode_rule', `${r.name}: ${r.mode} needs a createdColumn`)
    return
  }
  if (r.createdColumn === undefined) {
    if (r.mode !== 'append_only') throw new BackupError('mode_rule', `${r.name}: ${r.mode} needs a createdColumn`)
    return
  }
  // Every table but a `WITHOUT ROWID` one has it (https://sqlite.org/pragma.html#pragma_table_list, `wr`).
  if (r.createdColumn === 'rowid') {
    const table = (await db.prepare('PRAGMA table_list').all<{ name: string; wr: number }>()).results.find(t => t.name === r.name)
    if (table?.wr !== 0) throw new BackupError('mode_rule', `${r.name}: has no rowid`)
    return
  }
  const column = (await db.prepare(`PRAGMA table_info(${ident(r.name)})`).all<{ name: string; notnull: number; pk: number }>()).results.find(c => c.name === r.createdColumn)
  if (!column) throw new BackupError('mode_rule', `${r.name}: createdColumn ${r.createdColumn} is not a column`)
  // A NULL creation time fails `<= point`, so the bounded read would drop the row silently.
  if (column.notnull !== 1 && column.pk === 0) throw new BackupError('mode_rule', `${r.name}: createdColumn ${r.createdColumn} may be NULL`)
}

/**
 * The shadow tables SQLite itself keeps for the given virtual tables: `PRAGMA table_list` rows of type `shadow`
 * (https://sqlite.org/pragma.html#pragma_table_list) named `<owner>_...`. Taken from SQLite rather than from a list of
 * FTS5 suffixes, so only a table that really is a shadow (a contentless FTS5 table has no `_content`) is skipped, and
 * a virtual table whose entry isn't derived fails as itself, not as its shadows.
 */
export async function shadowTables(db: D1Database, owners: readonly string[]): Promise<Set<string>> {
  const rows = (await db.prepare('PRAGMA table_list').all<{ name: string; type: string }>()).results
  return new Set(rows.filter(r => r.type === 'shadow' && owners.some(o => r.name.startsWith(`${o}_`))).map(r => r.name))
}

/**
 * The tables a database really has, sorted by name: `derived` the search indexes (FTS5), `canonical` every other one.
 * D1's own tables and an index's shadow tables are left out. The restore compares a backup's manifest with it.
 */
export async function ownTables(db: D1Database): Promise<{ canonical: string[]; derived: string[] }> {
  const rows = (await db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name").all<{ name: string; sql: string | null }>()).results
  const shadows = await shadowTables(db, rows.filter(r => isVirtual(r.sql ?? '')).map(r => r.name))
  const own = rows.filter(r => !D1_INTERNAL.test(r.name) && !shadows.has(r.name))
  const names = (derived: boolean) => own.filter(r => isFts5(r.sql ?? '') === derived).map(r => r.name)
  return { canonical: names(false), derived: names(true) }
}

/** The rules ordered so every table comes after the tables in its `after`; a cycle or an unknown name throws. */
export function restoreOrder(rules: readonly TableRule[]): TableRule[] {
  const byName = new Map(rules.map(r => [r.name, r]))
  const out: TableRule[] = []
  const state = new Map<string, 'visiting' | 'done'>()
  const visit = (r: TableRule) => {
    if (state.get(r.name) === 'done') return
    if (state.get(r.name) === 'visiting') throw new BackupError('rule_cycle', r.name)
    state.set(r.name, 'visiting')
    for (const dep of r.after ?? []) {
      const d = byName.get(dep)
      if (!d) throw new BackupError('rule_after_unknown', `${r.name} after ${dep}`)
      visit(d)
    }
    state.set(r.name, 'done')
    out.push(r)
  }
  for (const r of rules) visit(r)
  return out
}
