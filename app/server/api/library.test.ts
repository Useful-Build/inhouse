// The Library's routes, rows 62 to 66, on the real migrations, D1 and R2. Ways they can fail, written
// down first:
//  1. the list or a download shows a file that is private (an input, another person's input, a transcript), a file
//     that isn't saved and current, or a deleted one; or hides one the team may see. The oracle is the
//     table of who sees what, written out here for the seeded files, never read from the code;
//  2. a download goes out `inline`, without `nosniff`, the sandbox CSP or `private, no-store`, or with a type the
//     sniffer didn't set (an HTML or SVG row with its own type);
//  3. an upload the checks refuse (a GIF, one byte over the cap, a wrong hash, R2 failing mid-stream) leaves a row or an
//     object behind, or a stored type comes from the request; an HTML or SVG upload is kept as sent, not as made safe;
//  4. a stale `ifRev` changes some files of a batch; a deleted file still lists or downloads; a restore doesn't bring
//     it back with `rev + 1`; a delete or restore writes no audit or Activity line, or writes them for a refused batch;
//  5. a chat output names its chat (title, link) to anyone but the chat's owner;
//  6. the preview (row 172) shows another type, a deleted file or one the viewer can't download; or goes out
//     without its sandboxing CSP, `nosniff`, `frame-ancestors 'self'` or same-origin only, or loses them in the API's wrap.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Principal } from '../auth/principal.ts'
import { openStores } from '../db/stores.ts'
import { ctx, lastLineId, linesSince, personPrincipal } from '../db/test-support.ts'
import { newFileId } from '../files-io/bytes.ts'
import { fileStore } from '../files-io/store.ts'
import { libraryStore } from '../files/store.ts'
import { SECURITY_HEADERS, keepPhotoHeaders } from '../http.ts'
import { withSecurityHeaders } from '../../shared/security-headers.ts'
import type { LibraryFile } from '../../shared/contract/library.ts'
import { HTML_PREVIEW_STAMP, HTML_STAMP } from '../../shared/files/safe-markup.ts'
import { markedBy } from '../http.ts'
import { deleteLibraryFiles, downloadLibraryFile, listLibrary, previewLibraryFile, restoreLibraryFiles, uploadLibraryFile } from './library.ts'
import { LIBRARY_TEXT_HEADER } from '../../shared/contract/files.ts'
import { readTextHead } from '../../src/screens/library/text-head.ts'
import { runs } from '../../shared/testing/prop-runs.ts'

const db = env.DB
const stores = openStores(env)
const files = fileStore({ db, bucket: env.FILES })
const enc = new TextEncoder()
const numRuns = runs('default')
let n = 0
const uniq = () => `${++n}-${Math.random().toString(36).slice(2, 8)}`
const A = 'm_lib_a'
const B = 'm_lib_b'
const C = 'm_lib_c'
const viewers: [string, Principal][] = [
  ['A, member', personPrincipal(A, 'member')], ['B, admin', personPrincipal(B, 'admin')], ['C, member', personPrincipal(C, 'member')],
]

beforeAll(async () => {
  for (const [id, name, email] of [[A, 'Ann Lee', 'lib-a@example.com'], [B, 'Bo Kim', 'lib-b@example.com'], [C, 'Cy Park', 'lib-c@example.com']]) {
    await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES (?, 'person', 'member', 'active', ?, ?, 1)").bind(id, name, email).run()
  }
})

const newChat = async (owner: string, title = 'Stuck orders') => {
  const id = `chat-${uniq()}`
  await db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, 1, 1)').bind(id, owner, title).run()
  return id
}
const sha = async (b: Uint8Array<ArrayBuffer>) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map(x => x.toString(16).padStart(2, '0')).join('')

/** An output saved through the chat files' own store (the row a turn leaves), bypassing the sniffer: what a stored row could hold. */
async function output(chatId: string, name: string, body: string, type: string, o: { confirm?: boolean; atMs?: number } = {}): Promise<string> {
  const turnId = `t_${uniq()}`
  const id = newFileId()
  const bytes = enc.encode(body) as Uint8Array<ArrayBuffer>
  const h = await sha(bytes)
  await files.reserveOutput({ id, chatId, turnId, path: `outputs/${name}`, name, r2Key: `files/${chatId}/${id}`, nowMs: o.atMs ?? 5 }, 20)
  await files.putBytes(`files/${chatId}/${id}`, bytes, h, type)
  await files.completeOutput(id, { contentType: type, bytes: bytes.length, sha256: h })
  if (o.confirm !== false) await files.confirm(chatId, turnId, `outputs/${name}`, h, 6)
  return id
}
async function input(chatId: string, owner: string, name = 'mine.csv', text = 'sku,qty\n'): Promise<string> {
  const body = enc.encode(text)
  const request = new Request('https://brand.example.test/x', { method: 'POST', headers: { 'Content-Length': String(body.length) }, body })
  const saved = await files.saveInput({ chatId, name, request, createdBy: owner, nowMs: 7 })
  if ('refused' in saved) throw new Error(saved.refused)
  return saved.id
}

const call = async (handler: typeof listLibrary, p: Principal, init: { method: string; path: string; params?: Record<string, string>; body?: unknown; bytes?: Uint8Array; headers?: Record<string, string>; nowMs?: number }, s = stores) => {
  const { c } = ctx(s, p, { method: init.method, path: init.path, params: init.params, body: init.body, nowMs: init.nowMs })
  if (init.bytes === undefined) return handler(c)
  const headers = new Headers(init.headers)
  headers.set('Content-Length', String(init.bytes.length))
  return handler({ ...c, request: new Request(`https://brand.example.test${init.path}`, { method: init.method, headers, body: init.bytes as Uint8Array<ArrayBuffer> }) })
}
/** Every page of route 62 for this viewer. */
async function listAll(p: Principal, deleted = false, limit = 100): Promise<LibraryFile[]> {
  const out: LibraryFile[] = []
  let cursor: string | null = null
  do {
    const q: string = `?limit=${limit}${deleted ? '&deleted=1' : ''}${cursor ? `&cursor=${cursor}` : ''}`
    const res = await call(listLibrary, p, { method: 'GET', path: `/api/library${q}` })
    expect(res.status).toBe(200)
    const page = (await res.json()) as { items: LibraryFile[]; nextCursor: string | null }
    out.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return out
}
const download = (p: Principal, id: string) => call(downloadLibraryFile, p, { method: 'GET', path: `/api/library/${id}/download`, params: { id } })
const preview = (p: Principal, id: string) => call(previewLibraryFile, p, { method: 'GET', path: `/api/library/${id}/preview`, params: { id } })
const del = (p: Principal, items: { id: string; ifRev: number }[]) => call(deleteLibraryFiles, p, { method: 'POST', path: '/api/library/delete', body: { items } })
const restore = (p: Principal, items: { id: string; ifRev: number }[]) => call(restoreLibraryFiles, p, { method: 'POST', path: '/api/library/restore', body: { items } })
const upload = (p: Principal, name: string, bytes: Uint8Array, headers: Record<string, string> = {}, s = stores) =>
  call(uploadLibraryFile, p, { method: 'POST', path: '/api/library/uploads', bytes, headers: { 'X-File-Name': encodeURIComponent(name), ...headers } }, s)
const NOT_FOUND = { error: { code: 'not_found' } }

describe('visibility (test 1, acceptance 7)', () => {
  const seeded: Record<string, string> = {}
  /** The ids the table lists, to everyone the routes let in. */
  const visible = new Set<string>()
  const all: string[] = []
  beforeAll(async () => {
    const chatA = await newChat(A, 'Ann private title')
    const chatB = await newChat(B, 'Bo private title')
    const routine = await newChat('m_system', 'Morning check')
    seeded.aOut = await output(chatA, 'a.csv', 'a,1\n', 'text/csv')
    seeded.aIn = await input(chatA, A)
    seeded.bOut = await output(chatB, 'b.md', '# b\n', 'text/markdown')
    seeded.bIn = await input(chatB, B)
    seeded.routineOut = await output(routine, 'r.csv', 'r,1\n', 'text/csv')
    seeded.pendingOut = await output(chatA, 'p.csv', 'p,1\n', 'text/csv', { confirm: false })
    // A path saved twice: the first is superseded, never listed.
    seeded.oldOut = await output(chatB, 'same.csv', 'v1\n', 'text/csv')
    seeded.newOut = await output(chatB, 'same.csv', 'v2\n', 'text/csv')
    const up = await upload(personPrincipal(C, 'member'), 'team.csv', enc.encode('t,1\n'))
    expect(up.status).toBe(201)
    seeded.upload = ((await up.json()) as LibraryFile).id
    seeded.deletedOut = await output(chatB, 'gone.csv', 'g,1\n', 'text/csv')
    expect((await del(personPrincipal(A, 'member'), [{ id: seeded.deletedOut, ifRev: 1 }])).status).toBe(200)
    for (const k of ['aOut', 'bOut', 'routineOut', 'newOut', 'upload']) visible.add(seeded[k])
    all.push(...Object.values(seeded), newFileId(), newFileId(), 'sessions', `f_${'x'.repeat(22)}`)
  })

  it('route 62 lists exactly the files the table allows, to every viewer', async () => {
    const ours = new Set(Object.values(seeded))
    for (const [who, p] of viewers) {
      const listed = (await listAll(p)).map(f => f.id).filter(id => ours.has(id))
      expect(new Set(listed), who).toEqual(visible)
      expect(listed.length, `${who}: no id twice`).toBe(visible.size)
    }
    expect((await listAll(personPrincipal(C, 'member'), true)).map(f => f.id)).toContain(seeded.deletedOut)
  })

  test.prop([fc.constantFrom(...viewers.map((_, i) => i)), fc.nat()], { numRuns })('route 64 serves exactly those; every other id is 404 with no file bytes', async (vi, k) => {
    const id = all[k % all.length]
    const res = await download(viewers[vi][1], id)
    if (visible.has(id)) {
      expect(res.status).toBe(200)
      expect(res.headers.get('content-disposition')).toMatch(/^attachment; /)
      await res.arrayBuffer()
    } else {
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual(NOT_FOUND)
    }
  })

  it("a Member can't reach another person's attachment through any Library route; the batch changes nothing", async () => {
    const before = await db.prepare('SELECT COUNT(*) AS n FROM library_marks').first<number>('n')
    for (const p of [personPrincipal(A, 'member'), personPrincipal(C, 'member')]) {
      expect((await download(p, seeded.bIn)).status).toBe(404)
      expect((await del(p, [{ id: seeded.aOut, ifRev: 1 }, { id: seeded.bIn, ifRev: 1 }])).status).toBe(404)
      expect((await restore(p, [{ id: seeded.bIn, ifRev: 1 }])).status).toBe(404)
      expect((await del(p, [{ id: seeded.pendingOut, ifRev: 1 }])).status).toBe(404)
    }
    expect(await db.prepare('SELECT COUNT(*) AS n FROM library_marks').first<number>('n')).toBe(before)
  })
})

/** A download as the API sends it: the site headers, then the route's own kept (api.ts's last step). */
const wrapped = (res: Response) => keepPhotoHeaders(res, withSecurityHeaders(SECURITY_HEADERS, res))

describe('headers on every download (test 2)', () => {
  it('each stored type gets the exact set; HTML and SVG rows go out as octet-stream under their own names; never inline', async () => {
    const chat = await newChat(A)
    const cases: [string, string, string, string][] = [
      // name, stored type, served type, the name it downloads under
      ['r.csv', 'text/csv', 'text/csv', 'r.csv'],
      ['n.txt', 'text/plain', 'text/plain', 'n.txt'],
      ['m.md', 'text/markdown', 'text/markdown', 'm.md'],
      ['d.json', 'application/json', 'application/json', 'd.json'],
      ['p.pdf', 'application/pdf', 'application/pdf', 'p.pdf'],
      ['i.png', 'image/png', 'image/png', 'i.png'],
      ['i.jpg', 'image/jpeg', 'image/jpeg', 'i.jpg'],
      ['i.webp', 'image/webp', 'image/webp', 'i.webp'],
      ['s.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 's.xlsx'],
      ['w.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'w.docx'],
      ['k.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'k.pptx'],
      ['page.html', 'text/html', 'application/octet-stream', 'page.html'],
      ['pic.svg', 'image/svg+xml', 'application/octet-stream', 'pic.svg'],
      ['report.pdf', 'text/html', 'application/octet-stream', 'report.pdf.html'],
      ['x.xhtml', 'application/xhtml+xml', 'application/octet-stream', 'x.xhtml.bin'],
      ['page.html', 'text/plain', 'text/plain', 'page.html.txt'],
    ]
    for (const [name, stored, served, as] of cases) {
      const id = await output(chat, name, 'body', stored)
      const res = await download(personPrincipal(B, 'member'), id)
      expect(res.status, name).toBe(200)
      expect(Object.fromEntries(res.headers), name).toEqual({
        'content-type': served,
        'content-length': '4',
        'content-disposition': `attachment; filename="${as}"; filename*=UTF-8''${as}`,
        'accept-ranges': 'bytes',
        etag: `"${await sha(enc.encode('body'))}"`,
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'private, no-store',
      })
      const out = wrapped(res)
      expect(out.headers.get('content-security-policy'), name).toBe("default-src 'none'; sandbox")
      expect(out.headers.get('cache-control'), name).toBe('private, no-store')
      expect(out.headers.get('x-content-type-options'), name).toBe('nosniff')
      expect(out.headers.get('content-disposition'), name).not.toMatch(/inline/)
    }
  })
  it('a byte range is 206 with those bytes from the store, a range past the end 416, and both keep the download headers through the wrap', async () => {
    const id = await output(await newChat(A), 'clip.png', '0123456789', 'image/png')
    const ranged = (range: string) => downloadLibraryFile(ctx(stores, personPrincipal(B, 'member'), { path: `/api/library/${id}/download`, params: { id }, headers: { Range: range } }).c)
    const part = wrapped(await ranged('bytes=2-5'))
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(part.headers.get('content-length')).toBe('4')
    expect(part.headers.get('content-disposition')).toBe(`attachment; filename="clip.png"; filename*=UTF-8''clip.png`)
    expect(part.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
    expect(part.headers.get('cache-control')).toBe('private, no-store')
    expect(await part.text()).toBe('2345')
    expect(await (await ranged('bytes=-3')).text()).toBe('789')
    const none = wrapped(await ranged('bytes=10-'))
    expect(none.status).toBe(416)
    expect(none.headers.get('content-range')).toBe('bytes */10')
    expect(none.headers.get('cache-control')).toBe('private, no-store')
    expect(await none.text()).toBe('')
  })
  it('the filename fallback is ASCII without quotes, backslashes or controls; filename* keeps the name', async () => {
    const up = await upload(personPrincipal(A, 'member'), 'Q1 "stock" \\ €.csv', enc.encode('a,1\n'))
    expect(up.status).toBe(201)
    const file = (await up.json()) as LibraryFile
    expect(file.name).toBe('Q1 "stock"  €.csv')
    const res = await download(personPrincipal(B, 'member'), file.id)
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="Q1 stock  _.csv"; filename*=UTF-8''Q1%20%22stock%22%20%20%E2%82%AC.csv`)
  })
})

/** The rows and objects an upload left (a refused one must leave none). */
const leftovers = async () => ({
  rows: await db.prepare('SELECT COUNT(*) AS n FROM library_uploads').first<number>('n'),
  objects: (await env.FILES.list({ prefix: 'library/' })).objects.length,
})

describe('upload refusals (test 3)', () => {
  it('a GIF, an SVG whose root is not svg, one byte over the cap and a wrong hash leave no row and no object', async () => {
    const before = await leftovers()
    const p = personPrincipal(A, 'member')
    const gif = await upload(p, 'anim.gif', enc.encode('GIF89a'))
    expect(await gif.json()).toEqual({ error: { code: 'invalid', reason: 'type_not_allowed' } })
    const svg = await upload(p, 'logo.svg', enc.encode('<!DOCTYPE svg><html><script>alert(1)</script></html>'))
    expect(await svg.json()).toEqual({ error: { code: 'invalid', reason: 'type_not_allowed' } })
    const body = new ReadableStream({ start: ctl => { ctl.enqueue(enc.encode('x')); ctl.close() } })
    const { c } = ctx(stores, p, { method: 'POST', path: '/api/library/uploads' })
    const big = new Request('https://brand.example.test/api/library/uploads', { method: 'POST', headers: { 'X-File-Name': 'big.csv', 'Content-Length': String(52_428_800 + 1) }, body, duplex: 'half' } as RequestInit)
    expect(await (await uploadLibraryFile({ ...c, request: big })).json()).toEqual({ error: { code: 'invalid', reason: 'too_large' } })
    const wrong = await upload(p, 'a.csv', enc.encode('a,1\n'), { 'x-inhouse-sha256': '0'.repeat(64) })
    expect(await wrong.json()).toEqual({ error: { code: 'invalid', reason: 'hash' } })
    expect(await leftovers()).toEqual(before)
  })
  it('a CSV declared 20 MiB + 1 is refused too_large after its first 1 MiB only, and leaves no row and no object', async () => {
    const before = await leftovers()
    const { c } = ctx(stores, personPrincipal(A, 'member'), { method: 'POST', path: '/api/library/uploads' })
    const chunk = enc.encode('a,1\n'.repeat(16_384))
    let pulled = 0
    const body = new ReadableStream({ pull: ctl => { pulled += chunk.byteLength; ctl.enqueue(chunk) } }, { highWaterMark: 0 })
    const big = new Request('https://brand.example.test/api/library/uploads', { method: 'POST', headers: { 'X-File-Name': 'big.csv', 'Content-Length': String(20_971_520 + 1) }, body, duplex: 'half' } as RequestInit)
    expect(await (await uploadLibraryFile({ ...c, request: big })).json()).toEqual({ error: { code: 'invalid', reason: 'too_large' } })
    expect(pulled).toBeLessThanOrEqual(1024 * 1024 + chunk.byteLength)
    expect(await leftovers()).toEqual(before)
  })
  it('an R2 failure mid-stream leaves no row, and the object is deleted', async () => {
    const before = await leftovers()
    const deleted: string[] = []
    const bucket = {
      put: async (_key: string, body: ReadableStream<Uint8Array>) => {
        await body.getReader().read()
        throw new Error('r2 down mid-stream')
      },
      get: async () => null,
      delete: async (key: string) => { deleted.push(key) },
    }
    const failing = { ...stores, library: libraryStore({ db, bucket: bucket as never }) }
    await expect(upload(personPrincipal(A, 'member'), 'a.csv', enc.encode('a,1\n'), {}, failing)).rejects.toThrow('r2 down mid-stream')
    expect(deleted).toHaveLength(1)
    expect(deleted[0]).toMatch(/^library\/f_[A-Za-z0-9_-]{22}$/)
    expect(await leftovers()).toEqual(before)
  })
  it("the stored type is the sniffer's, never the request's; a good hash is accepted; the upload writes its lines", async () => {
    const before = await lastLineId(db)
    const bytes = enc.encode('a,1\n') as Uint8Array<ArrayBuffer>
    const res = await upload(personPrincipal(A, 'member'), 'list.csv', bytes, { 'Content-Type': 'text/html', 'x-inhouse-sha256': await sha(bytes) })
    expect(res.status).toBe(201)
    const f = (await res.json()) as LibraryFile
    expect(f).toMatchObject({ type: 'CSV', kind: 'documents', place: 'uploads', from: 'Uploaded by Ann Lee', by: 'Ann Lee', madeByAgent: false, rev: 1, size: '4 B', text: 'a,1\n' })
    expect(await db.prepare('SELECT content_type, state FROM library_uploads WHERE id = ?').bind(f.id).first()).toEqual({ content_type: 'text/csv', state: 'saved' })
    const lines = await linesSince(db, before)
    expect(lines.map(l => [l.action, l.actor_id, l.target_kind, l.target_id, JSON.parse(l.args_json)])).toEqual([
      ['library.uploaded', A, 'file', f.id, { fileId: f.id, contentType: 'text/csv', bytes: 4 }],
    ])
    expect(await db.prepare("SELECT template, actor_id, fields_json FROM activity_lines WHERE source = 'library' AND source_key = ?").bind(`${f.id}|uploaded`).first())
      .toEqual({ template: 'library_uploaded', actor_id: A, fields_json: '{"files":1}' })
  })
  it('a name that leaves nothing after dropping control, bidi and path characters, or over 200, is refused', async () => {
    for (const name of ['/\\', '‮⁦', '\u0000\u0007', 'a'.repeat(201)]) {
      expect(await (await upload(personPrincipal(A, 'member'), name, enc.encode('a,1\n'))).json(), JSON.stringify(name)).toEqual({ error: { code: 'invalid', reason: 'bad_name' } })
    }
    const ok = await upload(personPrincipal(A, 'member'), 'evil‮gpj.csv', enc.encode('a,1\n'))
    expect(((await ok.json()) as LibraryFile).name).toBe('evilgpj.csv')
  })
})

describe('delete and restore (test 4)', () => {
  it('a stale revision fails the batch and changes nothing; delete hides; restore brings it back at rev + 1', async () => {
    const chat = await newChat(A)
    const x = await output(chat, 'x.csv', 'x,1\n', 'text/csv')
    const y = await output(chat, 'y.csv', 'y,1\n', 'text/csv')
    const p = personPrincipal(B, 'member')
    const marks = () => db.prepare('SELECT file_id, rev, deleted_at_ms IS NOT NULL AS deleted FROM library_marks WHERE file_id IN (?, ?) ORDER BY file_id').bind(x, y).all()
    const start = await lastLineId(db)

    // y is stale (rev 2 doesn't exist yet): the whole batch is a conflict with both files as they are.
    const stale = await del(p, [{ id: x, ifRev: 1 }, { id: y, ifRev: 2 }])
    expect(stale.status).toBe(409)
    const body = (await stale.json()) as { error: { code: string; current: { items: LibraryFile[] } } }
    expect(body.error.code).toBe('conflict')
    expect(body.error.current.items.map(f => [f.id, f.rev])).toEqual([[x, 1], [y, 1]])
    expect((await marks()).results).toEqual([])
    expect(await linesSince(db, start)).toEqual([])

    const ok = await del(p, [{ id: x, ifRev: 1 }, { id: y, ifRev: 1 }])
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as { items: LibraryFile[] }).items.map(f => [f.id, f.rev])).toEqual([[x, 2], [y, 2]])
    const ids = (await listAll(p)).map(f => f.id)
    expect(ids).not.toContain(x)
    expect(ids).not.toContain(y)
    expect((await download(p, x)).status).toBe(404)
    // A second delete with the old revision is a conflict now; with the new one it changes nothing.
    expect((await del(p, [{ id: x, ifRev: 1 }])).status).toBe(409)
    const again = await del(p, [{ id: x, ifRev: 2 }])
    expect(((await again.json()) as { items: LibraryFile[] }).items[0].rev).toBe(2)

    const back = await restore(personPrincipal(A, 'member'), [{ id: x, ifRev: 2 }])
    expect(back.status).toBe(200)
    expect(((await back.json()) as { items: LibraryFile[] }).items[0].rev).toBe(3)
    // A restore of a file that is live again changes nothing and writes nothing.
    expect((await restore(personPrincipal(A, 'member'), [{ id: x, ifRev: 3 }])).status).toBe(200)
    expect((await listAll(p)).map(f => f.id)).toContain(x)
    expect((await download(p, x)).status).toBe(200)
    expect((await marks()).results).toEqual([{ file_id: x, rev: 3, deleted: 0 }, { file_id: y, rev: 2, deleted: 1 }].sort((a, b) => (a.file_id < b.file_id ? -1 : 1)))

    const lines = (await linesSince(db, start)).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])
    expect(lines).toEqual([
      ['library.deleted', B, { fileIds: [x, y] }],
      ['library.restored', A, { fileIds: [x] }],
    ])
    const activity = await db.prepare("SELECT source_key, template, actor_id FROM activity_lines WHERE source = 'library' AND (source_key LIKE ? OR source_key LIKE ?) ORDER BY n").bind(`${x}|%`, `${y}|%`).all()
    expect(activity.results).toEqual([
      { source_key: `${x}|rev2`, template: 'library_deleted', actor_id: B },
      { source_key: `${y}|rev2`, template: 'library_deleted', actor_id: B },
      { source_key: `${x}|rev3`, template: 'library_restored', actor_id: A },
    ])
  })
  it('a restore of a file with no mark answers it as it is; another member may delete; ids twice or over 100 are invalid', async () => {
    const chat = await newChat(A)
    const x = await output(chat, 'x.csv', 'x,1\n', 'text/csv')
    const res = await restore(personPrincipal(C, 'member'), [{ id: x, ifRev: 1 }])
    expect(((await res.json()) as { items: LibraryFile[] }).items[0].rev).toBe(1)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM library_marks WHERE file_id = ?').bind(x).first<number>('n')).toBe(0)
    expect((await del(personPrincipal(C, 'member'), [{ id: x, ifRev: 1 }])).status).toBe(200)
    expect(await db.prepare('SELECT deleted_by FROM library_marks WHERE file_id = ?').bind(x).first<string>('deleted_by')).toBe(C)
    expect((await del(personPrincipal(A, 'member'), [{ id: x, ifRev: 2 }, { id: x, ifRev: 2 }])).status).toBe(400)
    const many = Array.from({ length: 101 }, () => ({ id: newFileId(), ifRev: 1 }))
    expect((await del(personPrincipal(A, 'member'), many)).status).toBe(400)
  })
  it('of two first deletes racing on one file, one wins and the other is a conflict', async () => {
    const chat = await newChat(A)
    const x = await output(chat, 'x.csv', 'x,1\n', 'text/csv')
    const [r1, r2] = await Promise.all([del(personPrincipal(A, 'member'), [{ id: x, ifRev: 1 }]), del(personPrincipal(B, 'member'), [{ id: x, ifRev: 1 }])])
    expect([r1.status, r2.status].sort()).toEqual([200, 409])
    expect(await db.prepare('SELECT rev FROM library_marks WHERE file_id = ?').bind(x).first<number>('rev')).toBe(2)
    expect(await db.prepare("SELECT COUNT(*) AS n FROM activity_lines WHERE source = 'library' AND source_key LIKE ?").bind(`${x}|%`).first<number>('n')).toBe(1)
  })
})

describe('the chat-title rule (test 5, OC 2)', () => {
  it("an older task's name shows without the <title> tags it was saved in", async () => {
    const x = await output(await newChat(A, '<title>Weekly stock check</title>'), 'x.csv', 'x,1\n', 'text/csv')
    expect((await listAll(personPrincipal(A, 'member'))).find(f => f.id === x)!.from).toBe('Task: Weekly stock check')
  })

  it("the owner sees the chat's title and link; anyone else sees who made it, no title, no link", async () => {
    const chat = await newChat(A, 'Refunds for Ann only')
    const x = await output(chat, 'x.csv', 'x,1\n', 'text/csv')
    const find = async (p: Principal) => (await listAll(p)).find(f => f.id === x)!
    expect(await find(personPrincipal(A, 'member'))).toMatchObject({ from: 'Task: Refunds for Ann only', link: { to: 'chat', id: chat }, by: 'Inhouse agent', madeByAgent: true, place: 'chats' })
    for (const p of [personPrincipal(B, 'admin'), personPrincipal(C, 'member')]) {
      const f = await find(p)
      expect(f.from).toBe('From a task by Ann Lee')
      expect(f.link).toBeUndefined()
      expect(JSON.stringify(f)).not.toContain('Refunds for Ann only')
    }
    // The chat deleted: the output stays, and the owner has no link to open.
    await db.prepare('UPDATE chats SET deleted_at_ms = 9 WHERE id = ?').bind(chat).run()
    const own = await find(personPrincipal(A, 'member'))
    expect(own.from).toBe('Task: Refunds for Ann only')
    expect(own.link).toBeUndefined()
    expect((await download(personPrincipal(C, 'member'), x)).status).toBe(200)
  })
  it("a routine run's output links to Routines; an image carries its download URL", async () => {
    const routine = await newChat('m_system', 'Morning check')
    const r = await output(routine, 'r.csv', 'r,1\n', 'text/csv')
    const png = await output(routine, 'i.png', 'body', 'image/png')
    const listed = await listAll(personPrincipal(C, 'member'))
    expect(listed.find(f => f.id === r)).toMatchObject({ place: 'routines', link: { to: 'routines' }, from: 'From a routine', madeByAgent: true })
    expect(listed.find(f => f.id === png)).toMatchObject({ kind: 'images', type: 'PNG', src: `/api/library/${png}/download` })
  })
  it("a routine run's output names its routine by its name now; a chat with no run, and a person's own, name none", async () => {
    const id = `routine-${uniq()}`, run = await newChat('m_system', 'A run'), bare = await newChat('m_system', 'No run'), own = await newChat(A)
    await db.prepare(`INSERT INTO routines (id, origin, name, instruction, days_mask, hour, minute, missed, need, creator_id, checked_until_ms, created_at_ms, updated_at_ms)
      VALUES (?, 'team', 'Stock count', 'Count the stock.', 127, 9, 0, 'skip', 0, ?, 1, 1, 1)`).bind(id, A).run()
    await db.prepare(`INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms)
      VALUES (?, ?, 'scheduled', '2026-11-03', 'UTC', 1, 2, 'ended', ?, ?, 'p', '{}', 1, ?, 1)`).bind(`${id}|2026-11-03|09:00`, id, run, uniq(), A).run()
    const made = await output(run, 'stock.csv', 'r,1\n', 'text/csv'), lone = await output(bare, 'bare.csv', 'r,1\n', 'text/csv'), mine = await output(own, 'own.csv', 'r,1\n', 'text/csv')
    const named = async (f: string) => (await listAll(personPrincipal(C, 'member'))).find(x => x.id === f)!.routineName
    expect([await named(made), await named(lone), await named(mine)]).toEqual(['Stock count', undefined, undefined])
    await db.prepare("UPDATE routines SET name = 'Morning stock count' WHERE id = ?").bind(id).run()
    expect(await named(made)).toBe('Morning stock count')
  })
})

describe('the files a delete or a restore names for the open tasks', () => {
  it("the task's own history marks what a teammate deleted, and takes the mark off when they restore it", async () => {
    const chat = await newChat(A), png = await output(chat, `${uniq()}.png`, 'x', 'image/png')
    const turn = await db.prepare('SELECT turn_id FROM chat_files WHERE id = ?').bind(png).first<string>('turn_id')
    await db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, at_ms) VALUES (?, ?, 'r_marks', ?, 0, 'user', 'Make a logo', 1)").bind(`${turn}.u`, chat, turn).run()
    const shown = async () => (await stores.chats.page(chat, A, null, 50))!.files.map(f => [f.fileId, f.deleted])
    expect(await shown()).toEqual([[png, undefined]])
    expect((await del(personPrincipal(C, 'member'), [{ id: png, ifRev: 1 }])).status).toBe(200)
    expect(await shown()).toEqual([[png, true]])
    expect((await restore(personPrincipal(B, 'member'), [{ id: png, ifRev: 2 }])).status).toBe(200)
    expect(await shown()).toEqual([[png, undefined]])
  })
  it("a teammate's delete and restore name exactly the files they changed; a refused one, or one of a file kept apart, names none", async () => {
    const chat = await newChat(A), teammate = personPrincipal(C, 'member')
    const [x, y] = [await output(chat, `${uniq()}.png`, 'x', 'image/png'), await output(chat, `${uniq()}.png`, 'y', 'image/png')]
    expect(markedBy(await del(teammate, [{ id: x, ifRev: 1 }, { id: y, ifRev: 1 }]))).toEqual({ ids: [x, y], deleted: true })
    expect(markedBy(await restore(teammate, [{ id: y, ifRev: 2 }]))).toEqual({ ids: [y], deleted: false })
    // Made once its task had read a customer's details: nobody's Library lists it, so no write finds it to name.
    await db.prepare("INSERT INTO customer_data_reads (at_ms, member_id, chat_id, turn_id, tool, customer_id) VALUES (20, ?, ?, 't_lib_marks', 'customer_lookup', '7001')").bind(A, chat).run()
    const apart = await output(chat, `${uniq()}.png`, 'z', 'image/png', { atMs: 30 })
    const refused = [await del(teammate, [{ id: y, ifRev: 1 }]), await del(teammate, [{ id: apart, ifRev: 1 }]), await del(personPrincipal(A, 'member'), [{ id: apart, ifRev: 1 }])]
    expect(refused.map(r => [r.status, markedBy(r)])).toEqual([[409, undefined], [404, undefined], [404, undefined]])
  })
})

/**
 * The stores with the Library's D1 wrapped: `before` runs once, just before the first batch the store sends (between its
 * read of the files and its write), as another request landing in that gap would; `failBatch` makes that batch throw.
 */
function racing(o: { before?: () => Promise<unknown>; failBatch?: boolean; breakBatch?: boolean }) {
  let armed = true
  const wrapped = {
    prepare: (sql: string) => db.prepare(sql),
    batch: async (stmts: D1PreparedStatement[]) => {
      if (armed) {
        armed = false
        await o.before?.()
        if (o.failBatch) throw new Error('d1 down at the save')
        // A statement that fails inside the batch: D1 rolls the whole batch back.
        if (o.breakBatch) return db.batch([...stmts, db.prepare('INSERT INTO no_such_table (x) VALUES (1)')])
      }
      return db.batch(stmts)
    },
  }
  return { ...stores, library: libraryStore({ db: wrapped as unknown as D1Database, bucket: env.FILES }) }
}
const libraryLines = async (since: number) => (await linesSince(db, since)).filter(l => l.action.startsWith('library.'))
const activityFor = (id: string) => db.prepare("SELECT COUNT(*) AS n FROM activity_lines WHERE source = 'library' AND source_key LIKE ?").bind(`${id}|%`).first<number>('n')

describe('a write that lands between the read and the batch (review fold, deterministic)', () => {
  it('delete [X live, Y deleted] while Y is restored in the gap: a conflict, and nothing changes', async () => {
    const chat = await newChat(A)
    const x = await output(chat, 'x.csv', 'x,1\n', 'text/csv')
    const y = await output(chat, 'y.csv', 'y,1\n', 'text/csv')
    expect((await del(personPrincipal(A, 'member'), [{ id: y, ifRev: 1 }])).status).toBe(200)
    const since = await lastLineId(db)
    const s = racing({ before: () => db.prepare('UPDATE library_marks SET deleted_at_ms = NULL, deleted_by = NULL, rev = 3, req_id = ? WHERE file_id = ?').bind('other-req', y).run() })
    const res = await call(deleteLibraryFiles, personPrincipal(B, 'member'), { method: 'POST', path: '/api/library/delete', body: { items: [{ id: x, ifRev: 1 }, { id: y, ifRev: 2 }] } }, s)
    expect(res.status).toBe(409)
    const current = ((await res.json()) as { error: { current: { items: LibraryFile[] } } }).error.current.items
    expect(current.map(f => [f.id, f.rev])).toEqual([[x, 1], [y, 3]])
    expect(await db.prepare('SELECT COUNT(*) AS n FROM library_marks WHERE file_id = ?').bind(x).first<number>('n')).toBe(0)
    expect(await libraryLines(since)).toEqual([])
    expect(await activityFor(x)).toBe(0)
  })
  it('a first delete raced by another first mark: a conflict, only the other mark stands, no lines', async () => {
    const chat = await newChat(A)
    const x = await output(chat, 'x.csv', 'x,1\n', 'text/csv')
    const since = await lastLineId(db)
    const s = racing({ before: () => db.prepare("INSERT INTO library_marks (file_id, source, deleted_at_ms, deleted_by, rev, req_id) VALUES (?, 'chat', 1, ?, 2, 'other-req')").bind(x, C).run() })
    expect((await call(deleteLibraryFiles, personPrincipal(B, 'member'), { method: 'POST', path: '/api/library/delete', body: { items: [{ id: x, ifRev: 1 }] } }, s)).status).toBe(409)
    expect(await db.prepare('SELECT rev, deleted_by, req_id FROM library_marks WHERE file_id = ?').bind(x).first()).toEqual({ rev: 2, deleted_by: C, req_id: 'other-req' })
    expect(await libraryLines(since)).toEqual([])
    expect(await activityFor(x)).toBe(0)
  })
  it('a restore raced by a bump of the mark: a conflict, the bump stands, no lines', async () => {
    const chat = await newChat(A)
    const x = await output(chat, 'x.csv', 'x,1\n', 'text/csv')
    expect((await del(personPrincipal(A, 'member'), [{ id: x, ifRev: 1 }])).status).toBe(200)
    const since = await lastLineId(db)
    const before = await activityFor(x)
    const s = racing({ before: () => db.prepare("UPDATE library_marks SET rev = 3, req_id = 'other-req' WHERE file_id = ?").bind(x).run() })
    expect((await call(restoreLibraryFiles, personPrincipal(B, 'member'), { method: 'POST', path: '/api/library/restore', body: { items: [{ id: x, ifRev: 2 }] } }, s)).status).toBe(409)
    expect(await db.prepare('SELECT rev, deleted_at_ms IS NOT NULL AS deleted FROM library_marks WHERE file_id = ?').bind(x).first()).toEqual({ rev: 3, deleted: 1 })
    expect(await libraryLines(since)).toEqual([])
    expect(await activityFor(x)).toBe(before)
  })
})

describe('more refusals (review fold)', () => {
  it('an empty file is refused before anything is written; no Content-Length is length_required', async () => {
    const before = await leftovers()
    expect(await (await upload(personPrincipal(A, 'member'), 'empty.csv', new Uint8Array())).json()).toEqual({ error: { code: 'invalid', reason: 'empty' } })
    const { c } = ctx(stores, personPrincipal(A, 'member'), { method: 'POST', path: '/api/library/uploads' })
    const body = new ReadableStream({ start: ctl => { ctl.enqueue(enc.encode('a,1\n')); ctl.close() } })
    const chunked = new Request('https://brand.example.test/api/library/uploads', { method: 'POST', headers: { 'X-File-Name': 'a.csv' }, body, duplex: 'half' } as RequestInit)
    expect(chunked.headers.get('content-length')).toBeNull()
    expect(await (await uploadLibraryFile({ ...c, request: chunked })).json()).toEqual({ error: { code: 'invalid', reason: 'length_required' } })
    expect(await leftovers()).toEqual(before)
  })
  it('a D1 failure at the save step removes the object and the pending row', async () => {
    const before = await leftovers()
    const err = await upload(personPrincipal(A, 'member'), 'a.csv', enc.encode('a,1\n'), {}, racing({ failBatch: true })).catch((e: unknown) => e)
    // The storage error is the cause; the message names what failed only (no D1 text in a message).
    expect(err).toMatchObject({ name: 'StoreUnavailableError', message: 'D1 failed', cause: { message: 'd1 down at the save' } })
    expect(await leftovers()).toEqual(before)
  })
  it('a cursor that is not ours is 400', async () => {
    for (const cursor of ['@@', btoa('not-a-key').replace(/=+$/, ''), btoa('12.f_short').replace(/=+$/, '')]) {
      expect((await call(listLibrary, personPrincipal(A, 'member'), { method: 'GET', path: `/api/library?cursor=${encodeURIComponent(cursor)}` })).status, cursor).toBe(400)
    }
  })
  it('the filename fallback turns % into _', async () => {
    const up = await upload(personPrincipal(A, 'member'), '100%25 sure.csv', enc.encode('a,1\n'))
    const f = (await up.json()) as LibraryFile
    expect(f.name).toBe('100%25 sure.csv')
    expect((await download(personPrincipal(B, 'member'), f.id)).headers.get('content-disposition')).toBe(`attachment; filename="100_25 sure.csv"; filename*=UTF-8''100%2525%20sure.csv`)
  })
})

describe('a # in a Library upload name (outside S-14)', () => {
  it('is kept as typed: a Library file is never a path on the runner\'s files route, so nothing is rewritten', async () => {
    const up = await upload(personPrincipal(A, 'member'), 'Invoice #1042.csv', enc.encode('a,1\n'))
    expect(up.status).toBe(201)
    const f = (await up.json()) as LibraryFile
    expect(f.name).toBe('Invoice #1042.csv')
    expect((await download(personPrincipal(B, 'member'), f.id)).headers.get('content-disposition')).toContain('filename="Invoice #1042.csv"')
  })
})

describe('the text preview of a long file (S-17)', () => {
  const LIMIT = 16 * 1024
  const previewOf = async (name: string, body: string, type = 'text/markdown') => {
    const chat = await newChat(A, 'Long files')
    const id = await output(chat, name, body, type)
    return (await listAll(personPrincipal(A, 'member'))).find(f => f.id === id)!
  }
  it('a file of exactly 16 KB is shown whole, with no cut flag', async () => {
    const body = 'a'.repeat(LIMIT)
    const f = await previewOf(`exact-${uniq()}.md`, body)
    expect(f.text).toBe(body)
    expect(f.textCut).toBeUndefined()
  })
  it('a 40 KB markdown file shows its first 16 KB and says it was cut', async () => {
    const line = '# Heading\nOne more line of the report.\n'
    const body = line.repeat(Math.ceil(40_000 / line.length))
    expect(enc.encode(body).length).toBeGreaterThan(40_000)
    const f = await previewOf(`long-${uniq()}.md`, body)
    expect(f.textCut).toBe(true)
    expect(f.text).toBe(body.slice(0, LIMIT))
    expect(f.size).toMatch(/^(39|40|41) KB$/)
  })
  it('a cut in the middle of a character drops that character: no broken one at the end', async () => {
    // 16,383 ASCII bytes, then a 3-byte character that starts at the last byte of the limit.
    const body = `${'a'.repeat(LIMIT - 1)}€ and more after it`
    const f = await previewOf(`euro-${uniq()}.csv`, body, 'text/csv')
    expect(f.textCut).toBe(true)
    expect(f.text).toBe('a'.repeat(LIMIT - 1))
    expect(f.text).not.toContain('\ufffd')
  })
  it('a long CSV, JSON or text file is cut the same way; a long image or PDF gets no text', async () => {
    for (const [name, type] of [['t.csv', 'text/csv'], ['t.json', 'application/json'], ['t.txt', 'text/plain']] as const) {
      const f = await previewOf(`${uniq()}-${name}`, 'x'.repeat(LIMIT + 500), type)
      expect([name, f.textCut, f.text?.length]).toEqual([name, true, LIMIT])
    }
    const pdf = await previewOf(`${uniq()}.pdf`, '%PDF-1.7\n'.padEnd(LIMIT + 500, 'x'), 'application/pdf')
    expect(pdf.text).toBeUndefined()
    expect(pdf.textCut).toBeUndefined()
  })
})

describe('the list without its text, for a client whose cards read their own', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  /** The first page as this viewer reads it, and the R2 reads it cost. */
  const page = async (headers: Record<string, string>) => {
    let gets = 0
    const bucket = new Proxy(env.FILES, { get(t, k) {
      if (k === 'get') return (...a: Parameters<R2Bucket['get']>) => { gets++; return t.get(...a) }
      const v: unknown = Reflect.get(t, k)
      return typeof v === 'function' ? v.bind(t) : v
    } })
    const { c } = ctx({ ...stores, library: libraryStore({ db, bucket }) }, personPrincipal(A, 'member'), { method: 'GET', path: '/api/library?limit=100' })
    const res = await listLibrary({ ...c, request: new Request(c.request, { headers }) })
    expect(res.status).toBe(200)
    return { items: ((await res.json()) as { items: LibraryFile[] }).items, gets }
  }
  /** What the client's card reads of a file, through the real download as this person. */
  const cardReads = async (p: Principal, id: string) => {
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const { c } = ctx(stores, p, { method: 'GET', path: url, params: { id } })
      return downloadLibraryFile({ ...c, request: new Request(`https://brand.example.test${url}`, { headers: init.headers }) })
    })
    return readTextHead(`/api/library/${id}/download`, new AbortController().signal)
  }

  it('reads no file from R2 and is the same list but for the text; without the header the text is there', async () => {
    const chat = await newChat(A)
    for (const [name, type] of [['a.csv', 'text/csv'], ['b.md', 'text/markdown'], ['c.txt', 'text/plain'], ['d.json', 'application/json'], ['e.pdf', 'application/pdf']] as const) await output(chat, name, `body of ${name}`, type)
    const [full, short] = [await page({}), await page({ [LIBRARY_TEXT_HEADER]: 'none' })]
    const withText = full.items.filter(f => f.text !== undefined).length
    expect(withText).toBeGreaterThanOrEqual(4)
    expect(full.gets).toBe(withText)
    expect(short.gets).toBe(0)
    expect(short.items).toEqual(full.items.map(({ text: _, textCut: __, ...f }) => f))
  })

  it("a card's own read is the text and the cut the list sent, at the limit, past it and inside a character", async () => {
    const chat = await newChat(A)
    const LIMIT = 16 * 1024
    const bodies = ['', 'a', '\ufeffsku,qty\n', 'a'.repeat(LIMIT), 'a'.repeat(LIMIT + 1),
      ...[1, 2, 3].flatMap(back => ['é', '€', '😀'].map(ch => `${'a'.repeat(LIMIT - back)}${ch} and more`))]
    const ids: string[] = []
    for (const [i, body] of bodies.entries()) ids.push(await output(chat, `h${i}.txt`, body, 'text/plain'))
    const listed = new Map((await listAll(personPrincipal(A, 'member'))).map(f => [f.id, f]))
    for (const [i, id] of ids.entries()) {
      const f = listed.get(id)!
      expect(await cardReads(personPrincipal(C, 'member'), id), `body ${i}`).toEqual({ text: f.text, cut: f.textCut === true })
    }
  })

  it("a deleted file's card gets nothing: the download's own rule answers", async () => {
    const id = await output(await newChat(A), 'gone.md', 'the secret plan', 'text/markdown')
    expect((await del(personPrincipal(A, 'member'), [{ id, ifRev: 1 }])).status).toBe(200)
    await expect(cardReads(personPrincipal(A, 'member'), id)).rejects.toThrow('answered 404')
  })
})

describe('the trash listing (review fold)', () => {
  it("lists deleted files' names and metadata only: no text preview, no image src, to anyone", async () => {
    const chat = await newChat(A, 'Ann only')
    const txt = await output(chat, 'secret.md', 'the secret plan\n', 'text/markdown')
    const png = await output(chat, 'secret.png', 'body', 'image/png')
    expect((await del(personPrincipal(A, 'member'), [{ id: txt, ifRev: 1 }, { id: png, ifRev: 1 }])).status).toBe(200)
    for (const p of [personPrincipal(C, 'member'), personPrincipal(A, 'member')]) {
      const trash = (await listAll(p, true)).filter(f => f.id === txt || f.id === png)
      expect(trash.map(f => f.id).sort()).toEqual([txt, png].sort())
      for (const f of trash) {
        expect(f.text).toBeUndefined()
        expect(f.src).toBeUndefined()
      }
      expect(JSON.stringify(trash)).not.toContain('the secret plan')
    }
  })
})

describe('an Activity line is written exactly with its change (#250 guard, in the mark batch)', () => {
  it('a delete whose batch fails inside D1 leaves no mark, no audit line and no Activity line', async () => {
    const chat = await newChat(A)
    const x = await output(chat, 'x.csv', 'x,1\n', 'text/csv')
    const since = await lastLineId(db)
    await expect(call(deleteLibraryFiles, personPrincipal(B, 'member'), { method: 'POST', path: '/api/library/delete', body: { items: [{ id: x, ifRev: 1 }] } }, racing({ breakBatch: true }))).rejects.toThrow()
    expect(await db.prepare('SELECT COUNT(*) AS n FROM library_marks WHERE file_id = ?').bind(x).first<number>('n')).toBe(0)
    expect(await libraryLines(since)).toEqual([])
    expect(await activityFor(x)).toBe(0)
  })
})

describe('HTML and SVG: kept as made safe, shown through the preview (tests 3 and 6, S-20)', () => {
  const PAGE = '<!DOCTYPE html><html><body><script>document.body.textContent = "ran"</script></body></html>'
  it('an HTML upload is kept stamped (named .pdf too: the bytes decide), listed with its frame and no src or text; the download is its stamped bytes', async () => {
    const p = personPrincipal(A, 'member')
    for (const name of ['dash.html', 'report.pdf']) {
      const res = await upload(p, name, enc.encode(PAGE))
      expect(res.status, name).toBe(201)
      const file = (await res.json()) as LibraryFile
      expect(file, name).toMatchObject({ type: 'HTML', kind: 'documents', frame: `/api/library/${file.id}/preview` })
      expect(file.src).toBeUndefined()
      expect(file.text).toBeUndefined()
      const got = await download(personPrincipal(B, 'member'), file.id)
      expect(await got.text()).toBe(`<!DOCTYPE html>${HTML_STAMP}<html><body><script>document.body.textContent = "ran"</script></body></html>`)
      expect(got.headers.get('content-disposition')).toMatch(/^attachment;/)
    }
  })

  it('an SVG upload is kept cleaned and listed as a picture whose src is its preview, never the download', async () => {
    const res = await upload(personPrincipal(A, 'member'), 'logo.svg', enc.encode('<svg onload="x"><script>alert(1)</script><a href="https://x.test"><rect width="2"/></a></svg>'))
    expect(res.status).toBe(201)
    const file = (await res.json()) as LibraryFile
    expect(file).toMatchObject({ type: 'SVG', kind: 'images', src: `/api/library/${file.id}/preview` })
    expect(file.frame).toBeUndefined()
    expect(await (await download(personPrincipal(B, 'member'), file.id)).text()).toBe('<svg xmlns="http://www.w3.org/2000/svg"><a><rect width="2"/></a></svg>')
  })

  it('the HTML preview: the page under the preview\'s stamp as text/html, with its sandboxing CSP, nosniff and same-origin only, kept through the API wrap', async () => {
    const file = (await (await upload(personPrincipal(A, 'member'), 'dash.html', enc.encode(PAGE))).json()) as LibraryFile
    for (const who of [personPrincipal(A, 'member'), personPrincipal(B, 'admin'), personPrincipal(C, 'member')]) {
      const res = await preview(who, file.id)
      expect(res.status).toBe(200)
      // The preview's policy: the listed CDNs (cdnjs and Tailwind's) and Google Fonts, still no fetch, frame or post.
      const cdns = 'https://cdnjs.cloudflare.com https://cdn.tailwindcss.com'
      const csp = `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' ${cdns}; style-src 'unsafe-inline' ${cdns} https://fonts.googleapis.com; img-src data: blob: ${cdns}; font-src data: ${cdns} https://fonts.gstatic.com; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads`
      expect(Object.fromEntries(res.headers)).toEqual({
        'content-type': 'text/html; charset=utf-8',
        'content-length': String(enc.encode(`<!DOCTYPE html>${HTML_PREVIEW_STAMP}`).length + PAGE.length - '<!DOCTYPE html>'.length),
        'x-content-type-options': 'nosniff',
        'content-security-policy': csp,
        'cache-control': 'private, no-store',
        'cross-origin-resource-policy': 'same-origin',
        'x-dns-prefetch-control': 'off',
      })
      const out = wrapped(res)
      expect(out.headers.get('content-security-policy')).toBe(csp)
      expect(out.headers.get('content-security-policy')).not.toContain('allow-same-origin')
      expect(out.headers.get('cache-control')).toBe('private, no-store')
      expect(out.headers.get('content-disposition')).toBeNull()
      expect(await out.text()).toBe(`<!DOCTYPE html>${HTML_PREVIEW_STAMP}<html><body><script>document.body.textContent = "ran"</script></body></html>`)
    }
  })

  it('the SVG preview: image/svg+xml with a script-free sandboxing CSP', async () => {
    const file = (await (await upload(personPrincipal(A, 'member'), 'dot.svg', enc.encode('<svg><circle r="1"/></svg>'))).json()) as LibraryFile
    const out = wrapped(await preview(personPrincipal(B, 'member'), file.id))
    expect(out.headers.get('content-type')).toBe('image/svg+xml')
    expect(out.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'self'; sandbox")
    expect(out.headers.get('x-content-type-options')).toBe('nosniff')
    expect(out.headers.get('x-dns-prefetch-control')).toBe('off')
  })

  // Opened as its own tab, a page has no app around it to hold it (no frame-src, no sandbox
  // attribute), so it could send itself elsewhere, and it would show under the brand's address. A browser says how it
  // loads a page (Sec-Fetch-Dest); only the way the viewer shows each type, or a script's fetch, gets it.
  it('answers only the way the viewer loads it: HTML in a frame, SVG as a picture (or a fetch, or no header); a tab is 404', async () => {
    const p = personPrincipal(A, 'member')
    const page = (await (await upload(p, 'tab.html', enc.encode(PAGE))).json()) as LibraryFile
    const pic = (await (await upload(p, 'tab.svg', enc.encode('<svg><circle r="1"/></svg>'))).json()) as LibraryFile
    const as = (id: string, dest: string) => {
      const { c } = ctx(stores, p, { method: 'GET', path: `/api/library/${id}/preview`, params: { id } })
      return previewLibraryFile({ ...c, request: new Request(`https://brand.example.test/api/library/${id}/preview`, { headers: { 'Sec-Fetch-Dest': dest } }) })
    }
    const cases: [string, string, number][] = [
      [page.id, 'iframe', 200], [page.id, 'empty', 200], [page.id, 'document', 404], [page.id, 'frame', 404], [page.id, 'object', 404], [page.id, 'embed', 404], [page.id, 'image', 404],
      [pic.id, 'image', 200], [pic.id, 'empty', 200], [pic.id, 'document', 404], [pic.id, 'iframe', 404], [pic.id, 'object', 404], [pic.id, 'embed', 404],
    ]
    for (const [id, dest, status] of cases) {
      const res = await as(id, dest)
      expect(res.status, `${id === page.id ? 'html' : 'svg'} as ${dest}`).toBe(status)
      if (status === 404) expect(await res.json()).toEqual(NOT_FOUND)
    }
  })

  it('another type, a deleted file and an unknown or malformed id are 404 on the preview', async () => {
    const p = personPrincipal(A, 'member')
    const csv = (await (await upload(p, 'a.csv', enc.encode('a,1\n'))).json()) as LibraryFile
    expect(await (await preview(p, csv.id)).json()).toEqual(NOT_FOUND)
    const page = (await (await upload(p, 'gone.html', enc.encode(PAGE))).json()) as LibraryFile
    expect((await del(p, [{ id: page.id, ifRev: page.rev }])).status).toBe(200)
    expect(await (await preview(p, page.id)).json()).toEqual(NOT_FOUND)
    for (const id of ['f_AAAAAAAAAAAAAAAAAAAAAA', 'nope']) expect(await (await preview(p, id)).json()).toEqual(NOT_FOUND)
  })

  it('a chat input is never previewed through the Library, even an HTML one', async () => {
    const chat = await newChat(A)
    const id = await input(chat, A, 'mine.html', '<p>mine</p>')
    expect(await (await preview(personPrincipal(A, 'member'), id)).json()).toEqual(NOT_FOUND)
  })
})

describe('the deleted files, row 62 with deleted=1', () => {
  it('lists the last deleted first, not the last made, each with when it was deleted, page by page', async () => {
    const chat = await newChat(A)
    const older = await output(chat, 'older.csv', 'o,1\n', 'text/csv', { atMs: 1_000 })
    const newer = await output(chat, 'newer.csv', 'n,1\n', 'text/csv', { atMs: 2_000 })
    const p = personPrincipal(A, 'member')
    const delAt = (id: string, nowMs: number) => call(deleteLibraryFiles, p, { method: 'POST', path: '/api/library/delete', body: { items: [{ id, ifRev: 1 }] }, nowMs })
    expect((await delAt(newer, 1_800_000_100_000)).status).toBe(200)
    const res = await delAt(older, 1_800_000_200_000)
    const [gone] = ((await res.json()) as { items: LibraryFile[] }).items
    const ours = (await listAll(p, true, 1)).filter(f => f.id === older || f.id === newer)
    expect(ours.map(f => f.id)).toEqual([older, newer])
    expect(ours[0]!.deletedAt).toEqual(gone!.deletedAt)
    expect(ours[0]!.deletedAt!.ms).toBeGreaterThan(ours[1]!.deletedAt!.ms)
    expect((await listAll(p)).every(f => f.deletedAt === undefined), 'a live file has none').toBe(true)
  })
})
