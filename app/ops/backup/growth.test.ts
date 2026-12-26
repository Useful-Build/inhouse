// Tables that grow with a brand's work are read in pages. Ways it can fail, written down first:
//  1. one of them past 10,000 rows stops the whole brand's backup;
//  2. rows added during the read put a child in the backup without its parent, so the backup or the restore fails;
//  3. a fix restarted during the read is left out, or a replaced one and its replacement both get in, open.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from '../../server/db/ids.ts'
import { openStores } from '../../server/db/stores.ts'
import { seedBrand } from '../../server/seed/seed.ts'
import type { Seeded } from '../../server/seed/seed.ts'
import { backup } from './backup.ts'
import { restore } from './restore.ts'
import { insertRows } from './test-support.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const T = 1_800_000_000_000
const POSTS = 10_001
let seeded: Seeded

const rowsOf = async (db: D1Database, table: string, order: string) => (await db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all()).results
const TABLES: [string, string][] = [['slack_threads', 'chat_id'], ['slack_posts', 'key'], ['purchase_orders', 'number'], ['purchase_order_lines', 'order_number, variant_id'], ['product_supply', 'variant_id, fact']]
const dump = async (db: D1Database) => Object.fromEntries(await Promise.all(TABLES.map(async ([t, o]) => [t, await rowsOf(db, t, o)] as const)))
const at = (nowMs: number) => ({ actorId: SYSTEM_MEMBER_ID, requestId: 'req-growth', nowMs })

const chat = (id: string, ms: number) => e.DB.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'S', ?, ?)").bind(id, seeded.members.dana, ms, ms)
const thread = (chatId: string, ms: number) => e.DB.prepare("INSERT INTO slack_threads (chat_id, channel_id, thread_ts, asked_ts, shared, started_at_ms) VALUES (?, 'C1', ?, ?, 1, ?)").bind(chatId, chatId, chatId, ms)
const post = (key: string, chatId: string, ms: number) => e.DB.prepare("INSERT INTO slack_posts (key, chat_id, turn_id, ts, taken_at_ms) VALUES (?, ?, NULL, '1.0', ?)").bind(key, chatId, ms)
const order = (n: number, ms: number) => e.DB.prepare("INSERT INTO purchase_orders (number, action_id, supplier, currency, expected_on, created_by, created_at_ms) VALUES (?, ?, 'S', 'GBP', '2027-01-01', ?, ?)").bind(n, `a_${n}`, seeded.members.dana, ms)
const fix = (id: string, kind: string, ms: number) => e.DB.prepare('INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES (?, ?, ?, ?, ?, ?)').bind(id, kind, `i_${id}`, `c_${id}`, seeded.members.dana, ms)
const line = (n: number, variant: string) => e.DB.prepare("INSERT INTO purchase_order_lines (order_number, variant_id, title, quantity, unit_cost_minor, stock_before, stock_on) VALUES (?, ?, 'T', 1, 1, 0, '2027-01-01')").bind(n, variant)

beforeAll(async () => {
  await applyD1Migrations(e.RESTORE_DB, e.TEST_MIGRATIONS)
  seeded = await seedBrand(e.DB, openStores(e), T)
  await e.DB.batch([chat('c_slack', T), thread('c_slack', T), order(1, T), line(1, 'v1'), fix('f_restart', 'a', T), fix('f_replace', 'b', T)])
  await insertRows(e.DB, 'slack_posts', Array.from({ length: POSTS }, (_, i) => ({ key: `k${String(i).padStart(5, '0')}`, chat_id: 'c_slack', ts: '1.0', taken_at_ms: T })))
  await e.DB.prepare("INSERT INTO product_supply (variant_id, fact, value_json, set_by, set_at_ms) VALUES ('v1', 'pack_size', '6', ?, ?)").bind(seeded.members.dana, T).run()
})

describe('tables that grow with the work', () => {
  it('backs up 10,001 Slack posts, and a parent and child added during the read stay out together', async () => {
    const before = await dump(e.DB)
    const taken = await backup({ db: e.DB, bucket: e.FILES, nowMs: T + 1, testing: { afterPointBatch: async () => {
      await e.DB.batch([chat('c_late', T + 60_000), thread('c_late', T + 60_000), post('late_new', 'c_late', T + 60_000), post('late_old', 'c_slack', T + 60_000), order(2, T + 60_000), line(2, 'v2'), line(2, 'v3'),
        e.DB.prepare("UPDATE today_fixes SET started_at_ms = ? WHERE id = 'f_restart'").bind(T + 60_000),
        e.DB.prepare("UPDATE today_fixes SET closed_at_ms = ?, outcome = 'replaced' WHERE id = 'f_replace'").bind(T + 60_000),
        fix('f_new', 'b', T + 60_000),
      ])
    } } })
    expect(taken.tables.find(t => t.name === 'slack_posts')).toMatchObject({ mode: 'paged', rows: POSTS })
    expect(taken.tables.find(t => t.name === 'purchase_order_lines')).toMatchObject({ mode: 'paged', rows: 1 })
    const record = await restore({ bucket: e.FILES, target: e.RESTORE_DB, live: e.DB, backupId: taken.backupId, at: at(T + 2) })
    expect(record).toMatchObject({ status: 'restored_unreconciled' })
    expect(await dump(e.RESTORE_DB)).toEqual(before)
    // The restarted fix is there; the replacement, made after the point, isn't, so one fix of each kind is open at most.
    expect((await rowsOf(e.RESTORE_DB, 'today_fixes', 'id')).map(r => r.id)).toEqual(['f_replace', 'f_restart'])
  })
})
