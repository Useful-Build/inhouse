// The Library and a task that read a customer's details, on the real handlers and tables. The failures this prevents:
//  1. a file the task made at or after its first read is listed for anyone, or is downloaded, previewed or deleted
//     through the Library by anyone but the person whose chat made it;
//  2. a file from before the read, or another task's, is hidden with it;
//  3. the file is taken from the chat that made it: the person who asked no longer sees their own picture, video or
//     page under its answer or in the side panel (both load it by its id from the Library's download and preview);
//  4. it still opens once its chat is deleted, or for the person through a delete of the Library's.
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
  const [owner, admin, member] = viewers.map(v => v[1]) as [Principal, Principal, Principal]

  it("its files from then on are in no one's list; each opens by its id for the person whose chat made it and for no one else; earlier files and other tasks' are the team's as before (failures 1 to 3)", async () => {
    const chat = await newChat()
    const other = await newChat()
    const before = await output(chat, 'cd-before.csv', 'a,1\n', 'text/csv', 1_000)
    await readAt(chat, 2_000)
    // What a chat shows of its own: a picture or a video by the download, a drawing and a page by the preview.
    const picture = await output(chat, 'cd-picture.png', 'Ada Example, as a picture', 'image/png', 2_000)
    const drawing = await output(chat, 'cd-drawing.svg', '<svg xmlns="http://www.w3.org/2000/svg"><text>Ada Example</text></svg>', 'image/svg+xml', 3_000)
    const page = await output(chat, 'cd-page.html', '<p>Ada Example</p>', 'text/html', 3_000)
    const elsewhere = await output(other, 'cd-elsewhere.csv', 'b,1\n', 'text/csv', 3_000)
    const apart = [picture, drawing, page]
    for (const [who, p] of viewers) {
      const listed = new Set(await listAll(p))
      expect([before, elsewhere].every(id => listed.has(id)), who).toBe(true)
      expect(apart.filter(id => listed.has(id)), who).toEqual([])
      expect((await listAll(p, true)).filter(id => apart.includes(id)), who).toEqual([])
      // Not the Library's to delete, for the person who asked either: the file goes with its chat.
      for (const id of apart) expect((await del(p, id)).status, who).toBe(404)
      expect((await download(p, before)).status, who).toBe(200)
    }
    const shown = await download(owner, picture)
    expect(shown.status).toBe(200)
    expect(await shown.text()).toBe('Ada Example, as a picture')
    const drawn = await preview(owner, drawing)
    expect([drawn.status, drawn.headers.get('content-type')]).toEqual([200, 'image/svg+xml'])
    expect(await drawn.text()).toContain('Ada Example')
    const opened = await preview(owner, page)
    expect([opened.status, opened.headers.get('content-type')]).toEqual([200, 'text/html; charset=utf-8'])
    expect(await opened.text()).toContain('<p>Ada Example</p>')
    for (const p of [admin, member]) {
      for (const id of apart) {
        const got = await download(p, id)
        expect(got.status).toBe(404)
        expect(await got.json()).toEqual(NOT_FOUND)
        expect(await (await preview(p, id)).json()).toEqual(NOT_FOUND)
      }
    }
    // Still the chat's own files: only the team's list leaves them out.
    const kept = (await db.prepare("SELECT id FROM chat_files WHERE chat_id = ? AND kind = 'output' AND state = 'saved'").bind(chat).all<{ id: string }>()).results.map(r => r.id)
    expect(new Set(kept)).toEqual(new Set([before, ...apart]))
  })

  it('once its chat is deleted such a file opens for no one, while a file from before the read stays the team\'s (failure 4)', async () => {
    const chat = await newChat()
    const before = await output(chat, 'cd-kept.csv', 'a,1\n', 'text/csv', 1_000)
    await readAt(chat, 2_000)
    const after = await output(chat, 'cd-gone.png', 'Ada Example', 'image/png', 3_000)
    expect((await download(owner, after)).status).toBe(200)
    await db.prepare('UPDATE chats SET deleted_at_ms = 4000 WHERE id = ?').bind(chat).run()
    for (const [who, p] of viewers) {
      expect((await download(p, after)).status, who).toBe(404)
      expect((await preview(p, after)).status, who).toBe(404)
      expect((await download(p, before)).status, who).toBe(200)
    }
  })

  it('a file deleted in the Library before the read stays in its deleted list; one made after never gets there (failures 1, 2)', async () => {
    const chat = await newChat()
    const early = await output(chat, 'cd-early.csv', 'a,1\n', 'text/csv', 1_000)
    expect((await del(owner, early)).status).toBe(200)
    await readAt(chat, 2_000)
    const late = await output(chat, 'cd-late.csv', 'Ada Example\n', 'text/csv', 3_000)
    const gone = await listAll(owner, true)
    expect(gone).toContain(early)
    expect(gone).not.toContain(late)
    expect(await listAll(owner)).not.toContain(late)
  })
})
