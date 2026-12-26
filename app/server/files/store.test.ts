// The Library list's page reads about a page of rows, however many files the brand has, and answers the same files in the
// same order as sorting the whole list would. Counted in rows D1 read (`meta.rows_read`), never in time.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { STILL_LIVE_SQL, libraryStore } from './store.ts'
import type { LibraryRow } from './store.ts'

const raw = env.DB
const OUTPUTS = 900
const UPLOADS = 300
let rowsRead = 0
let plans: string[] = []
/** The database, counting the rows each read costs and keeping its plan. */
const db = new Proxy(raw, {
  get(t, k) {
    if (k === 'prepare') return (sql: string) => ({ bind: (...a: unknown[]) => ({ all: async () => {
      plans = (await t.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...a).all<{ detail: string }>()).results.map(r => r.detail)
      const r = await t.prepare(sql).bind(...a).all()
      rowsRead += r.meta.rows_read
      return r
    } }) })
    const v: unknown = Reflect.get(t, k)
    return typeof v === 'function' ? v.bind(t) : v
  },
})
const store = libraryStore({ db, bucket: env.FILES })
const count = (n: number) => `WITH RECURSIVE c(x) AS (SELECT 0 UNION ALL SELECT x + 1 FROM c WHERE x < ${n - 1})`

beforeAll(async () => {
  await raw.batch([
    "INSERT INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_page', 'person', 'member', 'active', 'Ann Lee', 'page@example.com', 1)",
    "INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('c_page', 'm_page', 'Files', 1, 1)",
    // Five files share each time, chat outputs and uploads both. One output in 10 is replaced and one in 10 pending.
    `${count(OUTPUTS)} INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, created_at_ms, replaced_at_ms)
      SELECT printf('f_%05d', x * 7919 % 100003), 'c_page', CASE WHEN x % 10 = 2 THEN 'input' ELSE 'output' END, 'p' || x, 'n' || x, 'application/pdf', 1, 'x', 'page/' || x,
        CASE WHEN x % 10 = 3 THEN 'pending' ELSE 'saved' END, x / 5, CASE WHEN x % 10 = 4 THEN 9 END FROM c`,
    `${count(UPLOADS)} INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms)
      SELECT printf('f_u%05d', x * 7919 % 100003), 'u' || x, 'application/pdf', 1, 'x', 'page/u' || x, CASE WHEN x % 10 = 3 THEN 'pending' ELSE 'saved' END, 'm_page', x / 5 FROM c`,
    // A mark on every fifth file, deleted at a time several share, and a restored file's on some others.
    `INSERT INTO library_marks (file_id, source, deleted_at_ms, rev)
      SELECT id, 'chat', CASE WHEN rowid % 5 = 0 THEN rowid % 40 END, 2 FROM chat_files WHERE rowid % 5 < 2
      UNION ALL SELECT id, 'upload', CASE WHEN rowid % 5 = 0 THEN rowid % 40 END, 2 FROM library_uploads WHERE rowid % 5 < 2`,
  ].map(s => raw.prepare(s)))
})

/** Every page, with the most rows one of them read. */
async function pages(deleted: boolean): Promise<{ rows: LibraryRow[]; most: number }> {
  const rows: LibraryRow[] = []
  let most = 0
  let before: { atMs: number; id: string } | null = null
  do {
    rowsRead = 0
    const p: Awaited<ReturnType<typeof store.page>> = await store.page({ deleted, limit: 20, before })
    most = Math.max(most, rowsRead)
    rows.push(...p.rows)
    before = p.last
  } while (before !== null)
  return { rows, most }
}

describe.each([
  { list: 'live', deleted: false, index: 'chat_files_listed', key: 'at_ms' },
  { list: 'deleted', deleted: true, index: 'library_marks_deleted', key: 'deleted_at_ms' },
] as const)('a page of the $list files', ({ deleted, index, key }) => {
  it('reads a page of rows, not the whole list, off its index', async () => {
    // 21 files from each half, each with its chat, mark and person's name, some skipped, then merged.
    expect((await pages(deleted)).most).toBeLessThan(300)
    await store.page({ deleted, limit: 20, before: null })
    const plan = plans.join(' | ')
    expect(plan).toContain(index)
    expect(plan).not.toMatch(/SCAN (f|u)( \||$)/)
  })

  it('page by page, is the whole list in order, ties by id, each file once', async () => {
    const all = await store.byIds((await raw.prepare('SELECT id FROM chat_files UNION ALL SELECT id FROM library_uploads').all<{ id: string }>()).results.map(r => r.id))
    const want = [...all.values()].filter(r => (r.deleted_at_ms !== null) === deleted)
      .sort((a, b) => b[key]! - a[key]! || (a.id < b.id ? 1 : -1))
    expect(want.length).toBeGreaterThan(100)
    expect((await pages(deleted)).rows).toEqual(want)
  })
})

describe('a lookup of files by id', () => {
  // The listed files are one shared piece of SQL (`LISTED`), joined in a fixed order for the page: a lookup that read it
  // from the front would answer the same and cost the whole Library, on every download, delete, restore and copy.
  const byKey = (most: number) => {
    expect(rowsRead).toBeLessThan(most)
    expect(plans.join(' | ')).toMatch(/SEARCH f USING .*\(id=\?\).*SEARCH u USING .*\(id=\?\)/)
    expect(plans.filter(p => /^SCAN (f|u|c|m)\b/.test(p))).toEqual([])
  }
  const some = async (n: number) => (await store.page({ deleted: false, limit: n, before: null })).rows

  it.each([1, 100])('reads the rows of %i ids by key, never the list', async n => {
    const want = await some(n)
    rowsRead = 0
    const got = await store.byIds(want.map(r => r.id))
    expect([...got.values()].sort((a, b) => b.at_ms - a.at_ms || (a.id < b.id ? 1 : -1))).toEqual(want)
    byKey(10 * n)
  })

  it("the copy's still-live check reads one file by key", async () => {
    const live = await some(1000)
    for (const source of ['chat', 'upload'] as const) {
      const row = live.find(r => r.source === source)!
      rowsRead = 0
      const r = await db.prepare(`SELECT ${STILL_LIVE_SQL} AS live`).bind(row.id, row.source, row.rev).all<{ live: number }>()
      expect(r.results).toEqual([{ live: 1 }])
      byKey(10)
    }
  })
})
