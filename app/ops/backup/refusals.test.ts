// The restore's refusals and its snapshot step, before any write. Ways it can fail, written down first:
//  1. a backup that's missing, incomplete, corrupted (any single byte of any part), counted wrong, of another format
//     or migration level, or with other columns, or onto another schema, is written into the target anyway, or only
//     partly (and a target that differs from the source only in how its schema was written is refused);
//  2. a target that isn't freshly migrated (an extra row, a seeded row that differs) is written over;
//  3. a refusal leaves no record, or a record that doesn't say `refused` and why;
//  4. a readable live database whose snapshot fails still lets the restore write; a target write comes first.
import { fc, test } from '@fast-check/vitest'
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { backupManifestKey, backupPartKey, restoreKey } from '../../server/db/r2-keys.ts'
import { SYSTEM_MEMBER_ID } from '../../server/db/ids.ts'
import { openStores } from '../../server/db/stores.ts'
import { seedBrand } from '../../server/seed/seed.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import { backup, timeId } from './backup.ts'
import { RestoreRecordSchema } from './manifest.ts'
import type { BackupManifest, RestoreRecord } from './manifest.ts'
import { restore } from './restore.ts'
import { partLines, sha256 } from './format.ts'
import { dumpCanonical, failingDb } from './test-support.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const T = 1_800_000_000_000
await applyD1Migrations(e.RESTORE_DB, e.TEST_MIGRATIONS)
await seedBrand(e.DB, openStores(e), T)
const good = await backup({ db: e.DB, bucket: e.FILES, nowMs: T })
const targetAsMigrated = await dumpCanonical(e.RESTORE_DB)
const at = { actorId: SYSTEM_MEMBER_ID, requestId: 'req-refusal', nowMs: T + 10 }

/** A copy of the good backup under a new id, its manifest and part bytes changed by `change`. */
async function copyBackup(change: { manifest?: (m: BackupManifest) => unknown | Promise<unknown>; part?: (table: string, part: number, bytes: Uint8Array) => Uint8Array | null } = {}): Promise<string> {
  const id = timeId(T)
  const m: BackupManifest = structuredClone(good)
  m.backupId = id
  for (const t of m.tables) {
    for (const [i, p] of t.parts.entries()) {
      p.key = backupPartKey(id, t.name, i)
      const bytes = new Uint8Array(await (await e.FILES.get(backupPartKey(good.backupId, t.name, i)))!.arrayBuffer())
      const out = change.part ? change.part(t.name, i, bytes) : bytes
      if (out) await e.FILES.put(p.key, out)
    }
  }
  const body = change.manifest ? await change.manifest(m) : m
  if (body !== null) await e.FILES.put(backupManifestKey(id), typeof body === 'string' ? body : JSON.stringify(body))
  return id
}

/** A restore that must refuse: the reason, the target untouched, the record stored and saying so. */
async function expectRefused(backupId: string, reason: RegExp): Promise<RestoreRecord> {
  let wrote = false
  const record = await restore({ bucket: e.FILES, target: e.RESTORE_DB, live: e.DB, backupId, at, testing: { beforeTargetWrite: async () => { wrote = true } } })
  expect(record.status).toBe('refused')
  expect(record.reason).toMatch(reason)
  expect(wrote).toBe(false)
  expect(await dumpCanonical(e.RESTORE_DB)).toEqual(targetAsMigrated)
  const stored = RestoreRecordSchema.parse(JSON.parse(await (await e.FILES.get(restoreKey(record.restoreId, 'record.json')))!.text()))
  expect(stored).toEqual(record)
  // The snapshot came first, even for a refusal.
  expect(record.snapshot).toMatchObject({ key: restoreKey(record.restoreId, 'snapshot/manifest.json') })
  expect(record).toMatchObject({ reconciled: false, durableObjects: [], source: 'r2-backup', actorId: SYSTEM_MEMBER_ID, r2: { prefixes: [], missingPhotoKeys: [] } })
  expect(record.d1.tables.every(t => !t.verified)).toBe(true)
  return record
}

describe('a backup that is wrong (failures 1, 3)', () => {
  it('refuses a backup with no manifest', async () => {
    const r = await expectRefused(await copyBackup({ manifest: () => null }), /^manifest_missing/)
    expect(r).toMatchObject({ backup: { takenAtMs: null, migration: null }, d1: { restorePointMs: null, tables: [] }, watermarkMs: null })
  })
  it('refuses an id that is no backup at all', async () => {
    await expectRefused('nothing-here', /^manifest_missing/)
  })
  it('refuses a manifest that does not parse', async () => {
    await expectRefused(await copyBackup({ manifest: () => '{"format":1,' }), /^manifest_invalid/)
    await expectRefused(await copyBackup({ manifest: m => ({ ...m, tables: 'none' }) }), /^manifest_invalid/)
  })
  it('refuses another format', async () => {
    await expectRefused(await copyBackup({ manifest: m => ({ ...m, format: 2 }) }), /^format_unsupported: 2/)
  })
  it('refuses another migration level', async () => {
    // A backup taken at 0004 holds the set up to it; the target has every later migration as extra.
    const upTo = good.migrations!.slice(0, good.migrations!.indexOf('0004_audit_log.sql') + 1)
    const r = await expectRefused(await copyBackup({ manifest: m => ({ ...m, migration: '0004_audit_log.sql', migrations: upTo }) }), /^migration_mismatch: extra on the target \[/)
    expect(r.reason).not.toContain('missing on the target')
    expect(r.watermarkMs).toBe(T)
  })
  it('refuses a backup with a migration the target lacks, naming it (#585)', async () => {
    const migrations = [...good.migrations!, '9998_not_on_target.sql']
    await expectRefused(await copyBackup({ manifest: m => ({ ...m, migration: '9998_not_on_target.sql', migrations }) }), /^migration_mismatch: missing on the target \[9998_not_on_target\.sql\]$/)
  })
  it('refuses a backup that lacks a migration the target has, naming it, even one older than its highest (#585)', async () => {
    const dropped = good.migrations![good.migrations!.length - 2]
    const migrations = good.migrations!.filter(n => n !== dropped)
    const r = await expectRefused(await copyBackup({ manifest: m => ({ ...m, migrations }) }), /^migration_mismatch/)
    expect(r.reason).toBe(`migration_mismatch: extra on the target [${dropped}]`)
  })
  it('refuses a backup missing one migration and holding another, naming both (#585)', async () => {
    const dropped = good.migrations![0]
    const migrations = [...good.migrations!.filter(n => n !== dropped), '9998_not_on_target.sql']
    const r = await expectRefused(await copyBackup({ manifest: m => ({ ...m, migration: '9998_not_on_target.sql', migrations }) }), /^migration_mismatch/)
    expect(r.reason).toBe(`migration_mismatch: missing on the target [9998_not_on_target.sql]; extra on the target [${dropped}]`)
  })
  it('refuses a target whose d1_migrations is emptied or missing, naming every migration (#585)', async () => {
    const all = good.migrations!
    const named = all.length <= 10 ? all.join(', ') : `${all.slice(0, 10).join(', ')} and ${all.length - 10} more`
    const id = await copyBackup()
    const rows = (await e.RESTORE_DB.prepare('SELECT * FROM d1_migrations ORDER BY id').all<Record<string, unknown>>()).results
    expect(rows.map(r => r.name)).toHaveLength(all.length)
    try {
      await e.RESTORE_DB.prepare('DELETE FROM d1_migrations').run()
      expect((await expectRefused(id, /^migration_mismatch/)).reason).toBe(`migration_mismatch: missing on the target [${named}]`)
      await e.RESTORE_DB.prepare('ALTER TABLE d1_migrations RENAME TO d1_migrations_aside').run()
      expect((await expectRefused(id, /^migration_mismatch/)).reason).toBe(`migration_mismatch: missing on the target [${named}]`)
    } finally {
      // Put the target's table and rows back as they were, for the cases after this one.
      if (await e.RESTORE_DB.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations_aside'").first() !== null) {
        await e.RESTORE_DB.prepare('ALTER TABLE d1_migrations_aside RENAME TO d1_migrations').run()
      }
      await e.RESTORE_DB.prepare('DELETE FROM d1_migrations').run()
      const cols = Object.keys(rows[0])
      await e.RESTORE_DB.batch(rows.map(r => e.RESTORE_DB.prepare(`INSERT INTO d1_migrations (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...cols.map(c => r[c]))))
    }
    expect((await e.RESTORE_DB.prepare('SELECT * FROM d1_migrations ORDER BY id').all()).results).toEqual(rows)
  })
  it('refuses a manifest whose migration list is out of order or disagrees with its migration (#585)', async () => {
    await expectRefused(await copyBackup({ manifest: m => ({ ...m, migrations: [...m.migrations!].reverse() }) }), /^manifest_invalid/)
    await expectRefused(await copyBackup({ manifest: m => ({ ...m, migration: m.migrations![0] }) }), /^manifest_invalid/)
  })
  it('refuses a manifest without a migration list, even when its last migration is the target\'s', async () => {
    await expectRefused(await copyBackup({ manifest: m => { const { migrations: _, ...rest } = m; return rest } }), /^manifest_invalid: migrations$/)
  })
  it('refuses other columns', async () => {
    await expectRefused(await copyBackup({ manifest: m => ({ ...m, tables: m.tables.map(t => (t.name === 'settings' ? { ...t, columns: [...t.columns, 'extra'] } : t)) }) }), /^columns_mismatch: settings/)
  })
  it('refuses a backup that lacks a canonical table', async () => {
    await expectRefused(await copyBackup({ manifest: m => ({ ...m, tables: m.tables.filter(t => t.name !== 'support_grants') }) }), /^tables_mismatch/)
  })
  it('refuses a backup whose derived tables differ from the target\'s', async () => {
    await expectRefused(await copyBackup({ manifest: m => ({ ...m, derived: [{ name: 'search_q', from: ['settings'] }] }) }), /^tables_mismatch: derived/)
  })
  it('refuses a backup that names a table the target has no entry for', async () => {
    await expectRefused(await copyBackup({ manifest: m => ({ ...m, tables: [...m.tables, { ...m.tables[1], name: 'ghost_table' }] }) }), /^tables_mismatch: backup \[members, settings, support_grants, audit_log, [a-z_, ]+, ghost_table\]/)
  })
  it('refuses a manifest that names a table twice, or a key that is not a column', async () => {
    await expectRefused(await copyBackup({ manifest: m => ({ ...m, tables: [...m.tables, m.tables[1]] }) }), /^tables_mismatch: backup \[/)
    await expectRefused(await copyBackup({ manifest: m => ({ ...m, tables: m.tables.map(t => (t.name === 'settings' ? { ...t, orderBy: ['ghost'] } : t)) }) }), /^manifest_invalid: settings: key ghost not a column$/)
  })
  it('refuses a backup without a fingerprint that lacks a table or an index the target has', async () => {
    const unprinted = (change: (m: BackupManifest) => Partial<BackupManifest>) => copyBackup({ manifest: m => ({ ...m, ...change(m), schema: undefined }) })
    await expectRefused(await unprinted(m => ({ tables: m.tables.filter(t => t.name !== 'support_grants') })), /^tables_mismatch: backup \[/)
    await expectRefused(await unprinted(m => ({ derived: m.derived.slice(1) })), /^tables_mismatch: derived/)
  })
  it('refuses a part whose lines aren\'t rows of its table, even when its sha256 matches', async () => {
    const settings = good.tables.find(t => t.name === 'settings')
    expect(settings?.parts).toHaveLength(1)
    for (const bad of ['["only one cell"]\n', 'not json\n']) {
      let changed = new Uint8Array()
      const id = await copyBackup({
        part: (table, _n, bytes) => {
          if (table !== 'settings') return bytes
          const lines = partLines(new TextDecoder().decode(bytes))
          changed = new TextEncoder().encode([bad, ...lines.slice(1)].join(''))
          return changed
        },
        manifest: async m => {
          const digest = await sha256(changed)
          return { ...m, tables: m.tables.map(t => (t.name === 'settings' ? { ...t, sha256: digest, parts: t.parts.map(p => ({ ...p, sha256: digest })) } : t)) }
        },
      })
      await expectRefused(id, /^part_invalid: settings\/00000$/)
    }
  })
  it('refuses a missing part', async () => {
    await expectRefused(await copyBackup({ part: (table, n, bytes) => (table === 'audit_log' && n === 0 ? null : bytes) }), /^part_missing: audit_log\/00000/)
  })
  it('refuses a row count that disagrees', async () => {
    await expectRefused(await copyBackup({ manifest: m => ({ ...m, tables: m.tables.map(t => (t.name === 'members' ? { ...t, parts: t.parts.map(p => ({ ...p, rows: p.rows + 1 })) } : t)) }) }), /^part_rows: members/)
    await expectRefused(await copyBackup({ manifest: m => ({ ...m, tables: m.tables.map(t => (t.name === 'members' ? { ...t, rows: t.rows + 1 } : t)) }) }), /^part_rows: members/)
  })
  const sizes = good.tables.flatMap(t => t.parts.map((p, i) => ({ table: t.name, part: i, rows: p.rows })))
  test.prop([fc.constantFrom(...sizes), fc.nat(), fc.integer({ min: 1, max: 255 })], { numRuns: 5 })('refuses any single changed byte in any part', async (where, pos, flip) => {
    const id = await copyBackup({
      part: (table, n, bytes) => {
        if (table !== where.table || n !== where.part) return bytes
        const out = bytes.slice()
        out[pos % out.length] ^= flip
        return out
      },
    })
    await expectRefused(id, new RegExp(`^part_sha256: ${where.table}/${String(where.part).padStart(5, '0')}$`))
  })
})

describe('a target whose schema is not the backup\'s (failures 1, 3)', () => {
  interface Made { type: string; name: string; tbl_name: string; sql: string }
  /** The triggers and explicit indexes, the objects a test can drop and make again. */
  const extras = async () => (await e.RESTORE_DB.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('trigger', 'index') AND sql IS NOT NULL ORDER BY type, name").all<Made>()).results
  const drop = (o: Made) => e.RESTORE_DB.prepare(`DROP ${o.type.toUpperCase()} ${o.name}`).run()
  const make = (sql: string) => e.RESTORE_DB.prepare(sql).run()
  /** A manifest the check after the schema's refuses: its refusal shows the schema passed, with no write. */
  const otherColumns = () => copyBackup({ manifest: m => ({ ...m, tables: m.tables.map(t => (t.name === 'settings' ? { ...t, columns: [...t.columns, 'extra'] } : t)) }) })

  it('records each object of the source, and none of D1\'s, SQLite\'s or a search index\'s shadow tables', () => {
    const names = good.schema!.map(o => `${o.type} ${o.name}`)
    expect(names).toContain('table audit_log')
    expect(names).toContain('trigger audit_log_no_delete')
    const virtual = good.derived.map(d => d.name)
    expect(virtual.length).toBeGreaterThan(0)
    for (const v of virtual) expect(names).toContain(`table ${v}`)
    expect(good.schema!.filter(o => /^(d1_migrations|sqlite_|_cf_)/.test(o.name) || (o.type === 'table' && virtual.some(v => o.name.startsWith(`${v}_`))))).toEqual([])
  })

  it('refuses a target with its triggers and indexes dropped, naming them', async () => {
    const all = await extras()
    expect(all.map(o => o.name)).toContain('audit_log_no_delete')
    for (const o of all) await drop(o)
    try {
      const r = await expectRefused(good.backupId, /^schema_mismatch: missing on the target \[index /)
      expect(r.reason).toContain(`and ${all.length - 10} more]`)
    } finally {
      for (const o of all) await make(o.sql)
    }
  })

  it('takes a target whose triggers and indexes were made in another order, spaced and commented otherwise', async () => {
    const all = await extras()
    for (const o of all) await drop(o)
    for (const o of [...all].reverse()) await make(o.sql.replace(/^(CREATE(?: UNIQUE)? (?:INDEX|TRIGGER)) /, '$1\n\t/* edited */   ').replaceAll('(', ' ( '))
    try {
      expect((await extras()).map(o => o.sql)).not.toEqual(all.map(o => o.sql))
      await expectRefused(await otherColumns(), /^columns_mismatch: settings/)
    } finally {
      for (const o of all) await drop(o)
      for (const o of all) await make(o.sql)
    }
  })

  test.prop([fc.nat(), fc.boolean()], { numRuns: runs('default') })('refuses one dropped or altered trigger or index, naming it', async (pick, alter) => {
    const all = await extras()
    const o = all[pick % all.length]
    const column = await e.RESTORE_DB.prepare('SELECT name FROM pragma_table_info(?) LIMIT 1').bind(o.tbl_name).first<string>('name')
    await drop(o)
    if (alter) await make(o.type === 'index' ? `CREATE INDEX ${o.name} ON ${o.tbl_name} (${column}) WHERE 0` : `CREATE TRIGGER ${o.name} BEFORE DELETE ON ${o.tbl_name} BEGIN SELECT 1; END`)
    try {
      const r = await expectRefused(good.backupId, /^schema_mismatch/)
      expect(r.reason).toBe(`schema_mismatch: ${alter ? 'different' : 'missing'} on the target [${o.type} ${o.name}]`)
    } finally {
      if (alter) await drop(o)
      await make(o.sql)
    }
  })

  it('checks a backup without a fingerprint by its migrations and columns only', async () => {
    const [o] = await extras()
    await drop(o)
    try {
      await expectRefused(await copyBackup({ manifest: m => { const { schema: _, ...rest } = m; return { ...rest, tables: rest.tables.map(t => (t.name === 'settings' ? { ...t, columns: [...t.columns, 'extra'] } : t)) } } }), /^columns_mismatch: settings/)
    } finally {
      await make(o.sql)
    }
  })
})

describe('a target that is not freshly migrated (failures 2, 3)', () => {
  it('refuses a target with a row the backup lacks', async () => {
    await e.RESTORE_DB.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 'stray', 'null', 1, 0, 'm_system', 'r')").run()
    const stray = await dumpCanonical(e.RESTORE_DB)
    const record = await restore({ bucket: e.FILES, target: e.RESTORE_DB, live: e.DB, backupId: good.backupId, at })
    expect(record).toMatchObject({ status: 'refused', reason: 'target_not_empty: settings' })
    expect(await dumpCanonical(e.RESTORE_DB)).toEqual(stray)
    await e.RESTORE_DB.prepare("DELETE FROM settings WHERE key = 'stray'").run()
    expect(await dumpCanonical(e.RESTORE_DB)).toEqual(targetAsMigrated)
  })
  it('refuses a target whose seeded row differs from the backup', async () => {
    await e.RESTORE_DB.prepare("UPDATE members SET name = 'Changed' WHERE id = 'm_smoke'").run()
    const changed = await dumpCanonical(e.RESTORE_DB)
    const record = await restore({ bucket: e.FILES, target: e.RESTORE_DB, live: e.DB, backupId: good.backupId, at })
    expect(record).toMatchObject({ status: 'refused', reason: 'seeded_row_differs: members' })
    expect(await dumpCanonical(e.RESTORE_DB)).toEqual(changed)
    await e.RESTORE_DB.prepare("UPDATE members SET name = 'Smoke check' WHERE id = 'm_smoke'").run()
    expect(await dumpCanonical(e.RESTORE_DB)).toEqual(targetAsMigrated)
  })
})

describe('the snapshot first (failure 4)', () => {
  it('stops before any write when a readable live database fails its snapshot', async () => {
    let wrote = false
    const record = await restore({ bucket: e.FILES, target: e.RESTORE_DB, live: failingDb(), backupId: good.backupId, at, testing: { beforeTargetWrite: async () => { wrote = true } } })
    expect(record).toMatchObject({ status: 'failed', snapshot: null, reconciled: false, backup: { backupId: good.backupId, takenAtMs: null } })
    expect(record.reason).toMatch(/^snapshot_failed: D1 is down/)
    expect(wrote).toBe(false)
    expect(await dumpCanonical(e.RESTORE_DB)).toEqual(targetAsMigrated)
    expect(await e.FILES.head(restoreKey(record.restoreId, 'snapshot/manifest.json'))).toBeNull()
    expect(RestoreRecordSchema.parse(JSON.parse(await (await e.FILES.get(restoreKey(record.restoreId, 'record.json')))!.text()))).toEqual(record)
  })
  it('records the gap and goes on when live is unreadable', async () => {
    const record = await restore({ bucket: e.FILES, target: e.RESTORE_DB, live: 'unreadable', backupId: await copyBackup({ manifest: m => ({ ...m, format: 3 }) }), at })
    // It went past the snapshot to the backup's check.
    expect(record).toMatchObject({ status: 'refused', reason: 'format_unsupported: 3', snapshot: { gap: 'unreadable' } })
  })
})

// Last in the file: an audit line can't be deleted, so the target stays used after this.
describe('the live database, or a used one, as the target (failure 2)', () => {
  it('refuses the live database as the target', async () => {
    const before = await dumpCanonical(e.DB)
    const record = await restore({ bucket: e.FILES, target: e.DB, live: e.DB, backupId: good.backupId, at })
    expect(record).toMatchObject({ status: 'refused', reason: 'target_is_live', snapshot: null })
    expect(await dumpCanonical(e.DB)).toEqual(before)
  })
  it('refuses a target with any audit line, even one the backup holds', async () => {
    const line = (await e.DB.prepare('SELECT * FROM audit_log ORDER BY id LIMIT 1').first<Record<string, string | number | null>>())!
    await e.RESTORE_DB.prepare('INSERT INTO audit_log (id, at_ms, actor_id, action, target_kind, target_id, args_json, req_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(line.id, line.at_ms, 'm_system', line.action, line.target_kind, line.target_id, line.args_json, line.req_id).run()
    const used = await dumpCanonical(e.RESTORE_DB)
    const record = await restore({ bucket: e.FILES, target: e.RESTORE_DB, live: e.DB, backupId: good.backupId, at })
    expect(record).toMatchObject({ status: 'refused', reason: 'target_not_empty: audit_log: has rows' })
    expect(await dumpCanonical(e.RESTORE_DB)).toEqual(used)
  })
})
