// 0890_egress_taint_files (Stage 2 S-18) on top of every earlier migration. Ways it can fail:
//  1. it does more than create the one table and its two indexes: another statement, or a change to another table;
//  2. a row the filter code can't read is kept: a key or bucket of the wrong length, an entry list whose length doesn't
//     match its count (a cut or padded digest list would make `instr` match wrong), no digests, or a file over 200,000;
//  3. a file's bucket is stored twice (two rows for one bucket of one file).
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
/** A statement without its comment lines, on one line. */
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0890 = migrations.find(m => m.name.startsWith('0890_'))
const statements = (m0890?.queries ?? []).map(clean).filter(q => q.length > 0)
const db = e.RESTORE_DB

const KEY = 'a'.repeat(64)
const D1 = '0'.repeat(32)
const D2 = '0'.repeat(31) + '1'
const insert = (row: { key?: string; bucket?: string; n?: number; digests?: string; total?: number }) =>
  db
    .prepare('INSERT INTO egress_taint_files (file_key, bucket, n_digests, digests, file_tokens, seen_at_ms) VALUES (?, ?, ?, ?, ?, 1)')
    .bind(row.key ?? KEY, row.bucket ?? '000', row.n ?? 2, row.digests ?? `,${D1},${D2},`, row.total ?? 6000)
    .run()

let tablesBefore: string[]

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0890_'))
  tablesBefore = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all<{ name: string }>()).results.map(r => r.name)
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0890_')))
})

describe('0890_egress_taint_files', () => {
  it('creates the one table and its two indexes, nothing else (failure 1)', async () => {
    expect(m0890?.name).toBe('0890_egress_taint_files.sql')
    expect(statements).toHaveLength(3)
    expect(statements[0]).toMatch(/^CREATE TABLE egress_taint_files \(/)
    expect(statements.slice(1)).toEqual([
      'CREATE INDEX egress_taint_files_key ON egress_taint_files(file_key)',
      'CREATE INDEX egress_taint_files_seen ON egress_taint_files(seen_at_ms, file_key, n_digests)',
    ])
    const after = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all<{ name: string }>()).results.map(r => r.name)
    expect(after.filter(n => !tablesBefore.includes(n))).toEqual(['egress_taint_files'])
  })

  it('keeps a well-formed row and refuses every malformed one (failure 2)', async () => {
    await insert({})
    for (const [why, row] of [
      ['short key', { key: 'a'.repeat(63), bucket: '001' }],
      ['long bucket', { bucket: '0000' }],
      ['short bucket', { bucket: '00' }],
      ['no digests', { bucket: '002', n: 0, digests: ',' }],
      ['count over the list', { bucket: '003', n: 3 }],
      ['a cut digest', { bucket: '004', digests: `,${D1},${D2.slice(1)},` }],
      ['a file over 200,000', { bucket: '005', total: 200_001 }],
      ['a file under its own row', { bucket: '006', total: 1 }],
    ] as const) {
      await expect(insert(row), why).rejects.toThrow(/CHECK/)
    }
  })

  it('one row per bucket of a file (failure 3)', async () => {
    await expect(insert({})).rejects.toThrow(/UNIQUE/)
    await insert({ key: 'b'.repeat(64) })
    expect(await db.prepare('SELECT COUNT(*) AS n FROM egress_taint_files').first('n')).toBe(2)
  })
})
