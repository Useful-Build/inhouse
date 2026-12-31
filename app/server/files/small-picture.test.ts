// The small copies of the Library's pictures, through the real handlers on the real D1 and R2, with a stand-in for the
// Images binding (it reads the whole original and answers a short WebP). Ways they can fail, written down first:
//  1. a picture is transformed, or its original read, again on a later view;
//  2. a picture shows nothing when there's no binding, the transform fails or the copy can't be kept: it must show the
//     original, and a failure must be logged;
//  3. a type or size that has no small copy is offered one (a GIF or WebP that may be animated, an SVG, a tiny file, one
//     over the binding's limit), so a GIF stops moving or a request can only fail;
//  4. someone gets a copy of a file they can't download: a chat attachment, a deleted or replaced file, or one deleted
//     while its copy was made;
//  5. a deleted picture leaves its copy behind.
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteLibraryFiles, downloadLibraryFile, listLibrary, previewLibraryFile, restoreLibraryFiles } from '../api/library.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { chatFileKey, libraryKey, smallPictureKey } from '../db/r2-keys.ts'
import { openStores } from '../db/stores.ts'
import { ctx, personPrincipal } from '../db/test-support.ts'
import { newFileId } from '../files-io/bytes.ts'
import type { LibraryFile } from '../../shared/contract/library.ts'
import { SMALL_PICTURE_FROM, SMALL_PICTURE_MAX, smallPicture } from './small-picture.ts'

const db = env.DB
const bucket = env.FILES
const ME = personPrincipal('m_small', 'member')
const KB200 = 200 * 1024
const SMALL = new TextEncoder().encode('a small webp')
const CHAT = 'chat-small'

let transforms = 0
let during: () => Promise<unknown> = async () => undefined
let answer: () => Response = () => new Response(SMALL, { headers: { 'Content-Type': 'image/webp' } })
const images = {
  input: (body: ReadableStream) => ({
    transform: () => ({
      output: async () => {
        transforms++
        await new Response(body).arrayBuffer()
        await during()
        const r = answer()
        return { response: () => r, contentType: () => r.headers.get('Content-Type') ?? '' }
      },
    }),
  }),
} as unknown as ImagesBinding

const gets: string[] = []
let putFails = false
let deleteFails = false
const counted = new Proxy(bucket, {
  get(t, k) {
    const v = Reflect.get(t, k) as unknown
    if (typeof v !== 'function') return v
    return (...a: unknown[]) => {
      if (k === 'get') gets.push(String(a[0]))
      if (k === 'put' && putFails) throw new Error('r2 down')
      if (k === 'delete' && deleteFails) throw new Error('r2 down')
      return (v as (...x: unknown[]) => unknown).apply(t, a)
    }
  },
})
const withImages = openStores({ ...env, FILES: counted, IMAGES: images })
const without = openStores({ ...env, FILES: counted })

const call = (handler: (c: ApiCtx) => Promise<Response>, path: string, o: { id?: string; body?: unknown; dest?: string; stores?: typeof without } = {}) => {
  const { c } = ctx(o.stores ?? withImages, ME, { method: o.body ? 'POST' : 'GET', path, params: o.id ? { id: o.id } : undefined, body: o.body })
  return handler(o.dest ? { ...c, request: new Request(c.request, { headers: { 'Sec-Fetch-Dest': o.dest } }) } : c)
}
const small = (id: string, o: { dest?: string; stores?: typeof without } = {}) => call(previewLibraryFile, `/api/library/${id}/preview`, { id, ...o })
const listed = async (id: string, stores = withImages) => {
  const page = await (await call(listLibrary, '/api/library?limit=100', { stores })).json() as { items: LibraryFile[] }
  return page.items.find(f => f.id === id)
}
const trash = async (id: string, ifRev = 1) => expect((await call(deleteLibraryFiles, '/api/library/delete', { body: { items: [{ id, ifRev }] } })).status).toBe(200)

let at = 1e12
/** A saved upload of `bytes` bytes (its row says `declared`, when given). */
async function picture(type = 'image/jpeg', bytes = KB200, declared = bytes): Promise<{ id: string; key: string; copy: string }> {
  const id = newFileId()
  const key = libraryKey(id)
  await bucket.put(key, new Uint8Array(bytes))
  await db.prepare("INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms) VALUES (?, 'p', ?, ?, ?, ?, 'saved', 'm_small', ?)")
    .bind(id, type, declared, 'a'.repeat(64), key, ++at).run()
  return { id, key, copy: smallPictureKey(key) }
}
/** A chat file row with its object, as a turn or a person leaves it. */
async function chatFile(kind: 'output' | 'input', replacedAtMs: number | null = null, chat = CHAT) {
  const id = newFileId()
  const key = chatFileKey(chat, id)
  await bucket.put(key, new Uint8Array(KB200))
  await db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms, replaced_at_ms) VALUES (?, ?, ?, ?, 'p.png', 'image/png', ?, ?, ?, 'saved', ?, ?, ?)")
    .bind(id, chat, kind, `outputs/${id}.png`, KB200, 'a'.repeat(64), key, `t_${id}`, ++at, replacedAtMs).run()
  return { id, key, copy: smallPictureKey(key) }
}
const has = async (key: string) => (await bucket.head(key)) !== null
let errors: unknown[] = []

beforeAll(async () => {
  await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_small', 'person', 'member', 'active', 'Ann Lee', 'small@example.com', 1)").run()
  await db.prepare("INSERT OR IGNORE INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_small', 'Photos', 1, 1)").bind(CHAT).run()
})
beforeEach(() => {
  transforms = 0
  gets.length = 0
  errors = []
  putFails = false
  deleteFails = false
  during = async () => undefined
  answer = () => new Response(SMALL, { headers: { 'Content-Type': 'image/webp' } })
  vi.spyOn(console, 'error').mockImplementation(e => { errors.push(e) })
})
afterEach(() => { vi.restoreAllMocks() })

describe('a picture on a card or a row (failure 1)', () => {
  it('is transformed and read whole on its first view only; every later view reads the small copy once', async () => {
    const p = await picture()
    const file = await listed(p.id)
    expect(file).toMatchObject({ small: `/api/library/${p.id}/preview`, src: `/api/library/${p.id}/download` })
    for (let view = 1; view <= 3; view++) {
      gets.length = 0
      const res = await small(p.id, { dest: 'image' })
      expect(res.status).toBe(200)
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(SMALL)
      expect(gets).toEqual(view === 1 ? [p.copy, p.key] : [p.copy])
      expect(Object.fromEntries(res.headers)).toMatchObject({ 'content-type': 'image/webp', 'content-length': String(SMALL.length), 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" })
    }
    expect(transforms).toBe(1)
    expect(errors).toEqual([])
  })

  it('asked for twice at once, answers both and keeps one copy', async () => {
    const p = await picture()
    const both = await Promise.all([small(p.id), small(p.id)])
    for (const res of both) expect(new Uint8Array(await res.arrayBuffer())).toEqual(SMALL)
    expect(await (await bucket.get(p.copy))!.text()).toBe('a small webp')
  })
})

describe('what draws the original (failures 2 and 3)', () => {
  const original = async (res: Response) => {
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/jpeg')
    expect((await res.arrayBuffer()).byteLength).toBe(KB200)
  }
  it('with no Images binding the list offers no small picture, and an address from before still answers the original', async () => {
    const p = await picture()
    expect((await listed(p.id, without))?.small).toBeUndefined()
    await original(await small(p.id, { stores: without }))
  })
  it.each([
    ['the transform fails', () => { throw Object.assign(new Error('quota'), { code: 9422 }) }, 'Error:9422'],
    ['the answer is not a WebP', () => new Response('x', { headers: { 'Content-Type': 'image/jpeg' } }), 'Error'],
  ])('when %s: the original, logged, and nothing kept', async (_, bad, error) => {
    answer = bad
    const p = await picture()
    await original(await small(p.id))
    expect(errors).toEqual([{ event: 'small_picture_failed', step: 'transform', fileId: p.id, error }])
    expect(await has(p.copy)).toBe(false)
  })
  it('a copy that cannot be kept is still shown, and logged', async () => {
    const p = await picture()
    putFails = true
    expect(await (await small(p.id)).text()).toBe('a small webp')
    expect(errors).toMatchObject([{ event: 'small_picture_failed', step: 'keep', fileId: p.id }])
  })
  it.each([
    ['a GIF', 'image/gif', KB200], ['a WebP', 'image/webp', KB200], ['an SVG', 'image/svg+xml', KB200],
    ['a light PNG', 'image/png', SMALL_PICTURE_FROM - 1], ['a JPEG over the binding\'s limit', 'image/jpeg', SMALL_PICTURE_MAX + 1],
  ])('%s is offered none, and no request transforms it', async (_, type, bytes) => {
    const p = await picture(type, 10, bytes)
    const file = await listed(p.id)
    expect(file?.src).toBeDefined()
    expect(file?.small).toBeUndefined()
    await small(p.id)
    expect(transforms).toBe(0)
  })
  it('a PNG and a JPEG at the edges of the range are offered one', async () => {
    for (const [type, bytes] of [['image/png', SMALL_PICTURE_FROM], ['image/jpeg', SMALL_PICTURE_MAX]] as const) expect((await listed((await picture(type, 10, bytes)).id))?.small).toBeDefined()
  })
})

describe('who gets one, and when it goes (failures 4 and 5)', () => {
  it('a chat attachment, a replaced output and a page opened as a tab are 404, even with a copy already kept', async () => {
    const live = await chatFile('output')
    expect((await small(live.id)).status).toBe(200)
    expect((await small(live.id, { dest: 'document' })).status).toBe(404)
    for (const f of [await chatFile('input'), await chatFile('output', 5)]) {
      await bucket.put(f.copy, SMALL)
      expect((await small(f.id)).status).toBe(404)
    }
  })
  it("a picture its task made once it had read a customer's details gets its small copy for the chat's owner, and nothing for a teammate", async () => {
    const lookup = 'chat-small-lookup'
    await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_small', 'Lookup', 1, 1)").bind(lookup).run()
    await db.prepare("INSERT INTO customer_data_reads (at_ms, member_id, chat_id, turn_id, tool, customer_id) VALUES (1, 'm_small', ?, 't_small', 'customer_lookup', '7001')").bind(lookup).run()
    const p = await chatFile('output', null, lookup)
    // Twice: the copy is kept, so the second view reads it and nothing is made again.
    for (const view of [1, 2]) {
      const res = await small(p.id, { dest: 'image' })
      expect(res.status, String(view)).toBe(200)
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(SMALL)
    }
    expect([transforms, await has(p.copy)]).toEqual([1, true])
    const teammate = ctx(withImages, personPrincipal('m_small_mate', 'admin'), { method: 'GET', path: `/api/library/${p.id}/preview`, params: { id: p.id } }).c
    expect((await previewLibraryFile(teammate)).status).toBe(404)
  })
  it('a deleted picture has no small address and its copy is gone at once; a restored one makes it again', async () => {
    const p = await picture()
    await small(p.id)
    expect(await has(p.copy)).toBe(true)
    await trash(p.id)
    expect(await has(p.copy)).toBe(false)
    expect((await small(p.id)).status).toBe(404)
    const deleted = await (await call(listLibrary, '/api/library?deleted=1&limit=100')).json() as { items: LibraryFile[] }
    expect(deleted.items.find(f => f.id === p.id)?.small).toBeUndefined()
    await call(restoreLibraryFiles, '/api/library/restore', { body: { items: [{ id: p.id, ifRev: 2 }] } })
    expect(await (await small(p.id)).text()).toBe('a small webp')
    expect(await has(p.copy)).toBe(true)
  })
  it('a picture deleted while its copy is made answers 404 and leaves no copy', async () => {
    const p = await picture()
    during = () => trash(p.id)
    expect((await small(p.id)).status).toBe(404)
    expect(await has(p.copy)).toBe(false)
  })
  it('a picture deleted while its copy is made is 404 when the copy can\'t be kept, and when it can\'t be removed, each logged', async () => {
    const unkept = await picture()
    during = async () => { await trash(unkept.id); putFails = true }
    expect((await small(unkept.id)).status).toBe(404)
    expect(errors).toMatchObject([{ event: 'small_picture_failed', step: 'keep', fileId: unkept.id }])
    putFails = false
    errors = []
    const unremoved = await picture()
    during = async () => { await trash(unremoved.id); deleteFails = true }
    expect((await small(unremoved.id)).status).toBe(404)
    expect(errors).toMatchObject([{ event: 'small_picture_failed', step: 'remove', fileId: unremoved.id }])
  })
  it('when the check that the picture is still live fails, the error surfaces and no copy is sent', async () => {
    const p = await picture()
    const down = new Error('d1 down')
    const made = smallPicture({ images, bucket, stillLive: () => Promise.reject(down) }, { id: p.id, content_type: 'image/jpeg', bytes: KB200, r2_key: p.key })
    await expect(made).rejects.toBe(down)
  })
  it('the viewer\'s download is the original, whatever the copy holds', async () => {
    const p = await picture()
    await small(p.id)
    expect((await (await call(downloadLibraryFile, `/api/library/${p.id}/download`, { id: p.id })).arrayBuffer()).byteLength).toBe(KB200)
  })
})
