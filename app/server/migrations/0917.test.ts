// 0917_chat_tool_links on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. it does more than create the one table and its one index: another table, index or trigger changes;
//  2. a row takes a digest of another length, an account that isn't a connection, or no chat or time;
//  3. a chat holds one link twice (a re-read must refresh the row: the upsert's ON CONFLICT relies on the key), or one
//     chat's row stands for another's.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0917 = migrations.filter(m => m.name.startsWith('0917_'))
const statements = (m0917[0]?.queries ?? []).map(clean).filter(q => q.length > 0)
type Schema = { type: string; name: string; sql: string }[]
const schema = async (): Promise<Schema> => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results
let schemaBefore: Schema
let schemaAfter: Schema

const DIGEST = 'a'.repeat(32)
const row = (over: Record<string, unknown> = {}) => {
  const r = { chat_id: 'c_1', digest: DIGEST, account_id: 'mcp:linear', seen_at_ms: 5, ...over }
  return db.prepare('INSERT INTO chat_tool_links (chat_id, digest, account_id, seen_at_ms) VALUES (?, ?, ?, ?)').bind(r.chat_id, r.digest, r.account_id, r.seen_at_ms).run()
}
const count = async () => (await db.prepare('SELECT COUNT(*) AS n FROM chat_tool_links').first<{ n: number }>())!.n

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0917_'))
  schemaBefore = await schema()
  await applyD1Migrations(db, m0917)
  schemaAfter = await schema()
})

describe('0917_chat_tool_links', () => {
  it('creates the one table and its index and nothing else (failure 1)', () => {
    expect(m0917.map(m => m.name)).toEqual(['0917_chat_tool_links.sql'])
    expect(statements).toHaveLength(2)
    expect(statements[0]!.startsWith('CREATE TABLE chat_tool_links ')).toBe(true)
    expect(statements[1]).toBe('CREATE INDEX chat_tool_links_seen ON chat_tool_links(seen_at_ms)')
    expect(schemaAfter.filter(a => !schemaBefore.some(b => b.name === a.name)).map(a => [a.type, a.name]))
      .toEqual([['index', 'chat_tool_links_seen'], ['table', 'chat_tool_links']])
    expect(schemaAfter.filter(a => schemaBefore.some(b => b.name === a.name))).toEqual(schemaBefore)
  })

  it('refuses a malformed digest, an account that is no connection and a missing field (failure 2)', async () => {
    const bad: [string, Record<string, unknown>][] = [
      ['a short digest', { digest: 'a'.repeat(31) }],
      ['a whole address', { digest: 'https://linear.app/acme/issue/ENG-12' }],
      ['no digest', { digest: null }],
      ['a built-in account', { account_id: 'shopify:store' }],
      ['no account', { account_id: null }],
      ['an empty chat', { chat_id: '' }],
      ['no chat', { chat_id: null }],
      ['no time', { seen_at_ms: null }],
    ]
    for (const [name, over] of bad) await expect(row(over), name).rejects.toThrow(/constraint/i)
    expect(await count()).toBe(0)
  })

  it('holds a link once per chat: a re-read refreshes the row, and another chat has its own (failure 3)', async () => {
    await row()
    await expect(row({ seen_at_ms: 9 })).rejects.toThrow(/constraint/i)
    await db.prepare(
      'INSERT INTO chat_tool_links (chat_id, digest, account_id, seen_at_ms) VALUES (?, ?, ?, ?) ON CONFLICT(chat_id, digest) DO UPDATE SET seen_at_ms = excluded.seen_at_ms',
    ).bind('c_1', DIGEST, 'mcp:linear', 9).run()
    expect((await db.prepare('SELECT seen_at_ms FROM chat_tool_links WHERE chat_id = ?').bind('c_1').all<{ seen_at_ms: number }>()).results).toEqual([{ seen_at_ms: 9 }])
    await row({ chat_id: 'c_2' })
    expect(await count()).toBe(2)
  })
})
