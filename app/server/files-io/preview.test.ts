// A saved deck's PDF preview, on the real migrations, D1 and R2: the egress's preview PUT (`x-inhouse-preview-of`),
// the ledger's word on it (`previewed`) and route 174. Ways it can fail, written down first:
//  1. a preview is kept for no deck of this turn (another path, another hash, not a deck), twice for one deck, or past
//     the answer's total; it takes a file slot or a row of its own;
//  2. a refused preview (not a PDF, a wrong hash) keeps its reservation or leaves bytes in R2;
//  3. pages are recorded for a preview whose bytes weren't kept, or a later word changes the first;
//  4. route 174 serves a deck with no preview, to someone route 41 wouldn't serve the deck to, or under the wrong name
//     or headers.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { openStores } from '../db/stores.ts'
import { ctx, personPrincipal } from '../db/test-support.ts'
import { previewKey } from '../db/r2-keys.ts'
import { handleEgress } from '../egress/index.ts'
import { egressRequest, harness, NO_CAPTURE } from '../egress/testing/harness.ts'
import { getFilePreview } from '../api/attachments.ts'
import { FILE_CAPS } from './caps.ts'
import { fileStore } from './store.ts'
import { newFileId } from './bytes.ts'
import { PPTX_TYPE, PREVIEW_MAX_BYTES, PREVIEW_OF_HEADER } from '../../shared/files/preview.ts'

const db = env.DB
const stores = openStores(env)
const files = fileStore({ db, bucket: env.FILES })
const enc = new TextEncoder()
const hex = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b as Uint8Array<ArrayBuffer>))].map(x => x.toString(16).padStart(2, '0')).join('')
let n = 0
const uniq = () => `${++n}-${Math.random().toString(36).slice(2, 8)}`
const OWNER = 'm_preview_owner'
const OTHER = 'm_preview_other'
const PDF = enc.encode('%PDF-1.7\n1 0 obj <</Type/Pages/Count 2>> endobj\n%%EOF\n')

beforeAll(async () => {
  for (const [id, email] of [[OWNER, 'preview-owner@example.com'], [OTHER, 'preview-other@example.com']]) {
    await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Pat', ?, 1)").bind(id, email).run()
  }
})

/** A chat and a turn whose answer saved a deck (and, with `csv`, a CSV) at the given paths, still pending. */
async function setup(o: { deckBytes?: number } = {}) {
  const chatId = `chat-${uniq()}`
  await db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, 1, 1)').bind(chatId, OWNER, 'Decks').run()
  const turnId = `t_${uniq()}`
  const deck = enc.encode(`PK deck ${uniq()}`)
  const deckSha = await hex(deck)
  const save = async (path: string, contentType: string, body: Uint8Array<ArrayBuffer>, declared = body.length) => {
    const id = newFileId()
    await files.reserveOutput({ id, chatId, turnId, path, name: path.slice('outputs/'.length), r2Key: `files/${chatId}/${id}`, nowMs: 1, bytes: declared }, FILE_CAPS.maxFilesPerTurn, { max: FILE_CAPS.maxAnswerBytes })
    await files.putBytes(`files/${chatId}/${id}`, body, await hex(body), contentType)
    await files.completeOutput(id, { contentType, bytes: declared, sha256: await hex(body) })
    return id
  }
  const deckId = await save('outputs/Q3 review.pptx', PPTX_TYPE, deck, o.deckBytes)
  const h = await harness({ files, bucket: env.FILES, newFileId }, { turnId, runId: 'r_preview', chatId, memberId: OWNER, sessionId: '00000000-0000-4000-8000-00000000000b', model: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5', expiresAtMs: 4_102_444_800_000 })
  const put = async (body: Uint8Array, over: { path?: string; of?: string; sha?: string; length?: number } = {}) =>
    handleEgress(egressRequest(`/files/${encodeURI(over.path ?? 'outputs/Q3 review.pptx')}`, {
      method: 'PUT', body: new TextDecoder().decode(body),
      headers: { 'x-inhouse-sha256': over.sha ?? (await hex(body)), [PREVIEW_OF_HEADER]: over.of ?? deckSha, 'content-type': 'application/pdf', ...(over.length === undefined ? {} : { 'content-length': String(over.length) }) },
    }), h.deps, NO_CAPTURE)
  const row = () => db.prepare('SELECT preview_key, preview_bytes, preview_pages FROM chat_files WHERE id = ?').bind(deckId).first<{ preview_key: string | null; preview_bytes: number | null; preview_pages: number | null }>()
  const count = async () => (await db.prepare("SELECT COUNT(*) AS n FROM chat_files WHERE turn_id = ? AND kind = 'output'").bind(turnId).first<number>('n'))
  return { chatId, turnId, deckId, deckSha, save, put, row, count }
}

describe("the preview PUT: kept on its deck's row within the answer's total, and a refused one lets go", () => {
  it("is kept beside the deck: its key and bytes on the deck's row, its bytes in R2, no row or slot of its own", async () => {
    const s = await setup()
    const res = await s.put(PDF)
    expect(res.status).toBe(201)
    expect(await s.row()).toEqual({ preview_key: previewKey(s.chatId, s.deckId), preview_bytes: PDF.length, preview_pages: null })
    expect(new Uint8Array(await (await env.FILES.get(previewKey(s.chatId, s.deckId)))!.arrayBuffer())).toEqual(PDF)
    expect(await s.count()).toBe(1)
    expect((await files.turnOutputs(s.turnId)).bytes).toBe((await db.prepare('SELECT bytes FROM chat_files WHERE id = ?').bind(s.deckId).first<number>('bytes'))! + PDF.length)
  })

  it('is refused 409 for another path or hash, for a file that is not a deck, and a second time; 400 for a header that is not a hash', async () => {
    const s = await setup()
    const csv = enc.encode('a,1\n')
    await s.save('outputs/a.csv', 'text/csv', csv)
    expect((await s.put(PDF, { path: 'outputs/other.pptx' })).status).toBe(409)
    expect((await s.put(PDF, { of: '0'.repeat(64) })).status).toBe(409)
    expect((await s.put(PDF, { path: 'outputs/a.csv', of: await hex(csv) })).status).toBe(409)
    expect((await s.put(PDF, { of: 'not-a-hash' })).status).toBe(400)
    expect(await s.row()).toEqual({ preview_key: null, preview_bytes: null, preview_pages: null })
    expect((await s.put(PDF)).status).toBe(201)
    expect((await s.put(PDF)).status).toBe(409)
    expect(await s.count()).toBe(2)
  })

  it('a body that is not a PDF (415) or not its hash (400) lets the reservation go and leaves nothing in R2', async () => {
    const s = await setup()
    expect((await s.put(enc.encode('GIF89a not a pdf'))).status).toBe(415)
    expect((await s.put(PDF, { sha: 'a'.repeat(64) })).status).toBe(400)
    expect(await s.row()).toEqual({ preview_key: null, preview_bytes: null, preview_pages: null })
    expect(await env.FILES.get(previewKey(s.chatId, s.deckId))).toBeNull()
    // Let go, the deck can still take a good one.
    expect((await s.put(PDF)).status).toBe(201)
  })

  it('refuses a preview past the largest PDF the side panel opens (413), before any reservation', async () => {
    const s = await setup()
    const res = await s.put(PDF, { length: PREVIEW_MAX_BYTES + 1 })
    expect(res.status).toBe(413)
    expect(await s.row()).toEqual({ preview_key: null, preview_bytes: null, preview_pages: null })
    expect((await s.put(PDF)).status).toBe(201)
  })

  it("counts toward the answer's total: a preview that doesn't fit what's left is refused before R2", async () => {
    const s = await setup({ deckBytes: FILE_CAPS.maxAnswerBytes - PDF.length + 1 })
    expect((await s.put(PDF)).status).toBe(409)
    expect(await s.row()).toEqual({ preview_key: null, preview_bytes: null, preview_pages: null })
    expect(await env.FILES.get(previewKey(s.chatId, s.deckId))).toBeNull()
    const fits = await setup({ deckBytes: FILE_CAPS.maxAnswerBytes - PDF.length })
    expect((await fits.put(PDF)).status).toBe(201)
  })
})

describe("the runner's word on it: pages only for a kept preview, and the first word stands", () => {
  it('pages count only for a kept preview, on a saved deck; the first word stands', async () => {
    const s = await setup()
    // Before the deck is confirmed: no such saved deck.
    expect(await files.previewed(s.chatId, s.turnId, 'outputs/Q3 review.pptx', s.deckSha, 4)).toBeNull()
    await files.confirm(s.chatId, s.turnId, 'outputs/Q3 review.pptx', s.deckSha, 2)
    // No preview kept: pages are 0 (none), whatever the word says.
    const none = await setup()
    await files.confirm(none.chatId, none.turnId, 'outputs/Q3 review.pptx', none.deckSha, 2)
    expect((await files.previewed(none.chatId, none.turnId, 'outputs/Q3 review.pptx', none.deckSha, 4))?.previewPages).toBe(0)
    expect((await none.row())?.preview_pages).toBe(0)
    // Kept: its pages, and a later word changes nothing.
    expect((await s.put(PDF)).status).toBe(201)
    const got = await files.previewed(s.chatId, s.turnId, 'outputs/Q3 review.pptx', s.deckSha, 4)
    expect(got?.previewPages).toBe(4)
    expect(got?.preview).toEqual({ r2Key: previewKey(s.chatId, s.deckId), bytes: PDF.length, pages: 4 })
    expect((await files.previewed(s.chatId, s.turnId, 'outputs/Q3 review.pptx', s.deckSha, null))?.previewPages).toBe(4)
    // A kept preview can't be let go once its pages are recorded.
    await files.dropPreview(s.deckId)
    expect((await s.row())?.preview_key).toBe(previewKey(s.chatId, s.deckId))
  })
})

describe('route 174 serves a confirmed preview to whoever may read the deck, named after it', () => {
  const get = (who: string, fileId: string, search = '') => {
    const { c } = ctx(stores, personPrincipal(who, 'member'), { method: 'GET', path: `/api/files/${fileId}/preview`, params: { fileId } })
    return getFilePreview({ ...c, request: new Request(`https://brand.example.test/api/files/${fileId}/preview${search}`) } as never)
  }

  it("serves a confirmed preview as an attachment named after the deck, to anyone on the brand (as route 41 serves the deck); 404 before, or for none", async () => {
    const s = await setup()
    await files.confirm(s.chatId, s.turnId, 'outputs/Q3 review.pptx', s.deckSha, 2)
    expect((await get(OWNER, s.deckId)).status).toBe(404)
    expect((await s.put(PDF)).status).toBe(201)
    // Kept but not yet confirmed by the runner's word: still none.
    expect((await get(OWNER, s.deckId)).status).toBe(404)
    await files.previewed(s.chatId, s.turnId, 'outputs/Q3 review.pptx', s.deckSha, 2)
    for (const who of [OWNER, OTHER]) {
      const res = await get(who, s.deckId)
      expect(res.status, who).toBe(200)
      expect(Object.fromEntries(res.headers)).toEqual({
        'content-type': 'application/pdf',
        'content-length': String(PDF.length),
        'content-disposition': `attachment; filename="Q3 review.pdf"; filename*=UTF-8''Q3%20review.pdf`,
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'private, no-store',
      })
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF)
    }
    expect((await get(OWNER, s.deckId, '?x=1')).status).toBe(400)
    expect((await get(OWNER, newFileId())).status).toBe(404)
    // The runner said none: 404.
    const none = await setup()
    await files.confirm(none.chatId, none.turnId, 'outputs/Q3 review.pptx', none.deckSha, 2)
    await files.previewed(none.chatId, none.turnId, 'outputs/Q3 review.pptx', none.deckSha, null)
    expect((await get(OWNER, none.deckId)).status).toBe(404)
  })

  it("a deck its task made once it had read a customer's details: its preview goes to the chat's owner alone, and to no one once the chat is deleted", async () => {
    const s = await setup()
    await db.prepare("INSERT INTO customer_data_reads (at_ms, member_id, chat_id, turn_id, tool, customer_id) VALUES (1, ?, ?, ?, 'customer_lookup', '7001')").bind(OWNER, s.chatId, s.turnId).run()
    await files.confirm(s.chatId, s.turnId, 'outputs/Q3 review.pptx', s.deckSha, 2)
    expect((await s.put(PDF)).status).toBe(201)
    await files.previewed(s.chatId, s.turnId, 'outputs/Q3 review.pptx', s.deckSha, 2)
    const own = await get(OWNER, s.deckId)
    expect(own.status).toBe(200)
    expect(new Uint8Array(await own.arrayBuffer())).toEqual(PDF)
    expect((await get(OTHER, s.deckId)).status).toBe(404)
    // The Library never listed it, so nothing keeps it past its chat.
    await db.prepare('UPDATE chats SET deleted_at_ms = 5 WHERE id = ?').bind(s.chatId).run()
    for (const who of [OWNER, OTHER]) expect((await get(who, s.deckId)).status, who).toBe(404)
  })

  it("outlives the deck's chat, as the deck does in the Library, until the Library deletes the deck", async () => {
    const s = await setup()
    await files.confirm(s.chatId, s.turnId, 'outputs/Q3 review.pptx', s.deckSha, 2)
    expect((await s.put(PDF)).status).toBe(201)
    await files.previewed(s.chatId, s.turnId, 'outputs/Q3 review.pptx', s.deckSha, 2)
    await db.prepare('UPDATE chats SET deleted_at_ms = 5 WHERE id = ?').bind(s.chatId).run()
    expect(await stores.library.live(s.deckId)).toMatchObject({ id: s.deckId, chat_deleted: 1 })
    for (const who of [OWNER, OTHER]) {
      const res = await get(who, s.deckId)
      expect(res.status, who).toBe(200)
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF)
    }
    expect(await stores.library.delete([{ id: s.deckId, ifRev: 1 }], { actorId: OWNER, requestId: `req-${uniq()}`, nowMs: 6 })).toHaveProperty('ok')
    for (const who of [OWNER, OTHER]) expect((await get(who, s.deckId)).status, who).toBe(404)
  })
})
