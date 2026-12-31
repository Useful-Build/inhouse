// The Library and a task that read a customer's details, on the real handlers and tables. The failures this prevents:
//  1. a file the task made at or after its first read is listed, downloaded, previewed or deleted through the Library,
//     by the person who asked or anyone else;
//  2. a file from before the read, or another task's, is hidden with it;
//  3. the file is taken from the chat that made it.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Principal } from '../auth/principal.ts'
import { openStores } from '../db/stores.ts'
import { ctx, personPrincipal } from '../db/test-support.ts'
import { newFileId } from '../files-io/bytes.ts'
import { fileStore } from '../files-io/store.ts'
import type { LibraryFile } from '../../shared/contract/library.ts'
import { deleteLibraryFiles, downloadLibraryFile, listLibrary, previewLibraryFile } from './library.ts'

const db = env.DB
const stores = openStores(env)
const files = fileStore({ db, bucket: env.FILES })
const A = 'm_libcd_a'
const B = 'm_libcd_b'
const C = 'm_libcd_c'
const viewers: [string, Principal][] = [
  ['A, member', personPrincipal(A, 'member')], ['B, admin', personPrincipal(B, 'admin')], ['C, member', personPrincipal(C, 'member')],
]
const NOT_FOUND = { error: { code: 'not_found' } }
let n = 0

beforeAll(async () => {
  for (const id of [A, B, C]) {
    await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES (?, 'person', 'member', 'active', ?, ?, 1)").bind(id, id, `${id}@example.com`).run()
  }
})

const newChat = async () => {
  const id = `chat-libcd-${++n}`
  await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'Repeat buyers', 1, 1)").bind(id, A).run()
  return id
}
/** An output saved through the chat files' own store: the row a turn leaves, made at `atMs`. */
async function output(chatId: string, name: string, body: string, type: string, atMs: number): Promise<string> {
  const turnId = `t_libcd_${++n}`
  const id = newFileId()
  const bytes = new TextEncoder().encode(body) as Uint8Array<ArrayBuffer>
  const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('')
  await files.reserveOutput({ id, chatId, turnId, path: `outputs/${name}`, name, r2Key: `files/${chatId}/${id}`, nowMs: atMs }, 20)
  await files.putBytes(`files/${chatId}/${id}`, bytes, sha256, type)
  await files.completeOutput(id, { contentType: type, bytes: bytes.length, sha256 })
  await files.confirm(chatId, turnId, `outputs/${name}`, sha256, atMs + 1)
  return id
}
const readAt = (chatId: string, atMs: number) => db.prepare("INSERT INTO customer_data_reads (at_ms, member_id, chat_id, turn_id, tool, customer_id) VALUES (?, ?, ?, 't_libcd', 'customer_lookup', '7001')").bind(atMs, A, chatId).run()

const call = (handler: typeof listLibrary, p: Principal, init: { method: string; path: string; params?: Record<string, string>; body?: unknown }) => handler(ctx(stores, p, init).c)
/** Every page of the Library's list for this viewer: the live files, or the deleted ones. */
async function listAll(p: Principal, deleted = false): Promise<string[]> {
  const out: string[] = []
  let cursor: string | null = null
  do {
    const q: string = `?limit=100${deleted ? '&deleted=1' : ''}${cursor ? `&cursor=${cursor}` : ''}`
    const res = await call(listLibrary, p, { method: 'GET', path: `/api/library${q}` })
    expect(res.status).toBe(200)
    const page = (await res.json()) as { items: LibraryFile[]; nextCursor: string | null }
    out.push(...page.items.map(f => f.id))
    cursor = page.nextCursor
  } while (cursor)
  return out
}
const download = (p: Principal, id: string) => call(downloadLibraryFile, p, { method: 'GET', path: `/api/library/${id}/download`, params: { id } })
const preview = (p: Principal, id: string) => call(previewLibraryFile, p, { method: 'GET', path: `/api/library/${id}/preview`, params: { id } })
const del = (p: Principal, id: string) => call(deleteLibraryFiles, p, { method: 'POST', path: '/api/library/delete', body: { items: [{ id, ifRev: 1 }] } })

describe("a task that read a customer's details", () => {
  it('its files from then on are in no list, download, preview or delete of the Library, for anyone; its earlier files and every other task\'s still are (failures 1 to 3)', async () => {
    const chat = await newChat()
    const other = await newChat()
    const before = await output(chat, 'cd-before.csv', 'a,1\n', 'text/csv', 1_000)
    await readAt(chat, 2_000)
    const same = await output(chat, 'cd-same.csv', 'Ada Example\n', 'text/csv', 2_000)
    const after = await output(chat, 'cd-after.html', '<p>Ada Example</p>', 'text/html', 3_000)
    const elsewhere = await output(other, 'cd-elsewhere.csv', 'b,1\n', 'text/csv', 3_000)
    for (const [who, p] of viewers) {
      const listed = new Set(await listAll(p))
      expect([before, elsewhere].every(id => listed.has(id)), who).toBe(true)
      expect([same, after].filter(id => listed.has(id)), who).toEqual([])
      expect((await listAll(p, true)).filter(id => id === same || id === after), who).toEqual([])
      for (const id of [same, after]) {
        const got = await download(p, id)
        expect(got.status, who).toBe(404)
        expect(await got.json(), who).toEqual(NOT_FOUND)
        expect(await (await preview(p, id)).json(), who).toEqual(NOT_FOUND)
        expect((await del(p, id)).status, who).toBe(404)
      }
      expect((await download(p, before)).status, who).toBe(200)
    }
    // Still the chat's own files: only the team's list leaves them out.
    const kept = (await db.prepare("SELECT id FROM chat_files WHERE chat_id = ? AND kind = 'output' AND state = 'saved'").bind(chat).all<{ id: string }>()).results.map(r => r.id)
    expect(new Set(kept)).toEqual(new Set([before, same, after]))
  })

  it('a file deleted in the Library before the read stays in its deleted list; one made after never gets there (failures 1, 2)', async () => {
    const chat = await newChat()
    const p = viewers[0]![1]
    const early = await output(chat, 'cd-early.csv', 'a,1\n', 'text/csv', 1_000)
    expect((await del(p, early)).status).toBe(200)
    await readAt(chat, 2_000)
    const late = await output(chat, 'cd-late.csv', 'Ada Example\n', 'text/csv', 3_000)
    const gone = await listAll(p, true)
    expect(gone).toContain(early)
    expect(gone).not.toContain(late)
    expect(await listAll(p)).not.toContain(late)
  })
})
