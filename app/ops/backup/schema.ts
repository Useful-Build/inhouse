// The schema fingerprint: what a restore target must hold beside the same migration names and columns (triggers,
// indexes, types, defaults, constraints). A migration edited after a brand applied it, or two whose result depends on
// apply order, leave the names equal and the schema not. One hash per object, so a refusal can name what differs.
// Objects are matched by type and name, so the order they were created in doesn't matter.
import { sha256 } from './format.ts'
import type { SchemaObject } from './manifest.ts'
import { byName, list } from './migrations.ts'
import { D1_INTERNAL, isVirtual, shadowTables } from './tables.ts'

export const SCHEMA_SELECT = 'SELECT type, name, sql FROM sqlite_master'

export interface SchemaRow { type: string; name: string; sql: string | null }

/** A comment (dropped), or one token: a quoted string or name kept as written, a word, or any other character. */
const TOKEN = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|('(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\p{L}\p{N}_$]+|\S)/gu

/** SQLite keeps a statement's text as written: its comments and spacing aren't part of the schema. */
export const normalizeSql = (sql: string): string => Array.from(sql.matchAll(TOKEN), m => m[1]).filter(t => t !== undefined).join(' ')

const label = (o: SchemaObject) => `${o.type} ${o.name}`

/**
 * The fingerprint of `SCHEMA_SELECT`'s rows, sorted by type and name. Left out: D1's own tables and SQLite's, and the
 * shadow tables SQLite keeps for a virtual table (their text is SQLite's, not a migration's).
 */
export async function schemaFingerprint(db: D1Database, rows: readonly SchemaRow[]): Promise<SchemaObject[]> {
  const shadows = await shadowTables(db, rows.filter(r => isVirtual(r.sql ?? '')).map(r => r.name))
  const own = rows.filter(r => !D1_INTERNAL.test(r.name) && !shadows.has(r.name))
  const objects = await Promise.all(own.map(async r => ({ type: r.type, name: r.name, sha256: await sha256(new TextEncoder().encode(normalizeSql(r.sql ?? ''))) })))
  return objects.sort((a, b) => byName(label(a), label(b)))
}

/** The refusal detail when the target's schema isn't the backup's, naming the objects; null when equal. */
export function schemaMismatch(backup: readonly SchemaObject[], target: readonly SchemaObject[]): string | null {
  const b = new Map(backup.map(o => [label(o), o.sha256]))
  const t = new Map(target.map(o => [label(o), o.sha256]))
  const named = (what: string, names: string[]) => (names.length === 0 ? [] : [`${what} [${list(names.sort(byName))}]`])
  const parts = [
    ...named('missing on the target', [...b.keys()].filter(k => !t.has(k))),
    ...named('extra on the target', [...t.keys()].filter(k => !b.has(k))),
    ...named('different on the target', [...b.keys()].filter(k => t.has(k) && t.get(k) !== b.get(k))),
  ]
  return parts.length === 0 ? null : parts.join('; ')
}
