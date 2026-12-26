// What the migration tests share: a migration's statements as text, and the schema a database holds.
import type { D1Migration } from 'cloudflare:test'

/** A statement without its comment lines, on one line. */
export const clean = (q: string): string => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
/** The migration's statements, cleaned; none for a migration that isn't there. */
export const statementsOf = (m: D1Migration | undefined): string[] => (m?.queries ?? []).map(clean).filter(q => q.length > 0)

export interface Entry { type: string; name: string; tbl_name: string; sql: string }
/** Every table, index, trigger and view, but SQLite's and D1's own and the ones named. */
export const entriesOf = async (db: D1Database, ...except: string[]): Promise<Entry[]> => (await db.prepare(
  "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' AND name NOT IN (SELECT value FROM json_each(?)) ORDER BY type, name",
).bind(JSON.stringify(except)).all<Entry>()).results

/** The schema as the database holds it: every entry, with each table's columns, keys and indexes. */
export async function schemaOf(db: D1Database) {
  const entries = await entriesOf(db)
  const tables = []
  for (const t of entries.filter(x => x.type === 'table')) {
    const q = (sql: string) => db.prepare(sql).bind(t.name).all<Record<string, unknown>>().then(r => r.results)
    tables.push({
      name: t.name,
      sql: clean(t.sql),
      columns: await q('SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?) ORDER BY cid'),
      foreignKeys: await q('SELECT "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list(?) ORDER BY id, seq'),
      indexes: await q('SELECT name, "unique", origin, partial FROM pragma_index_list(?) ORDER BY name'),
    })
  }
  return { tables, others: entries.filter(x => x.type !== 'table').map(x => ({ ...x, sql: clean(x.sql) })) }
}
