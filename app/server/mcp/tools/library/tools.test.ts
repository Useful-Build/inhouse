// `library_search` and `library_get`, through the composed handler map the `inhouse` server serves, on the
// real migrations, D1 and R2. Ways they can fail, written down first:
//  1. a run sees a file the Library page doesn't list to its person (a chat's attachment, theirs or a teammate's; a
//     pending or superseded output; a deleted file), or misses one it lists (a teammate's upload, another chat's output,
//     a routine's output); a routine run sees anything but team files. The oracle is the seed table below, never the code;
//  2. a get copies the wrong bytes, into another chat, outside `inputs/`, under a name route 39 would refuse, or past the
//     type and size rules attachments get; a refused get leaves a row behind; a second get makes a second copy;
//  3. the copy reaches the agent around the leak check: the egress's files route must capture its text (and refuse one
//     with more tokens than the check can track) exactly as it does an attachment's;
//  4. search words: a file is missed by words its name holds, found by a word it doesn't, or the list isn't newest first
//     and bounded; a result carries contents, a chat title or a person's name.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { HTML_STAMP } from '../../../../shared/files/safe-markup.ts'
import { FILE_TOO_MANY_TOKENS } from '../../../../shared/protocol/file-refusals.ts'
import { openStores } from '../../../db/stores.ts'
import { handleEgress } from '../../../egress/index.ts'
import { TaintOverflowError } from '../../../egress/taint.ts'
import { egressRequest, GRANT, harness } from '../../../egress/testing/harness.ts'
import { newFileId } from '../../../files-io/bytes.ts'
import { FILE_CAPS } from '../../../files-io/caps.ts'
import { COPY_MAX_INPUTS, COPY_STALE_MS } from '../../../files-io/library-copy.ts'
import { fileStore } from '../../../files-io/store.ts'
import { INHOUSE_TOOLS } from '../../registry.ts'
import { dataOf } from '../../server/test-support.ts'
import type { ToolDeps, ToolResult, ToolScope } from '../../server/tool.ts'
import { TOOL_HANDLERS } from '../index.ts'
import { LIBRARY_DATA_TEXT, LIBRARY_SEARCH_MAX } from './index.ts'
import { runs } from '../../../../shared/testing/prop-runs.ts'

const db = env.DB
const bucket = env.FILES
const stores = openStores(env)
const files = fileStore({ db, bucket })
const enc = new TextEncoder()
const RUNS = runs('tool-search')
const MEMBER = 'm_libt_member'
const ADMIN = 'm_libt_admin'
const OTHER = 'm_libt_other'
const SYSTEM = 'm_system'
let n = 0
const uniq = () => `${++n}${Math.random().toString(36).slice(2, 8)}`
const deps: ToolDeps = { db, bucket }

beforeAll(async () => {
  for (const [id, role, name] of [[MEMBER, 'member', 'Mia Lund'], [ADMIN, 'admin', 'Ari Holt'], [OTHER, 'member', 'Oli Berg']]) {
    await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES (?, 'person', ?, 'active', ?, ?, 1)").bind(id, role, name, `${id}@example.com`).run()
  }
})

const newChat = async (owner: string, title = 'Private title of a chat') => {
  const id = `chat-${uniq()}`
  await db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, 1, 1)').bind(id, owner, title).run()
  return id
}
const sha = async (b: Uint8Array<ArrayBuffer>) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map(x => x.toString(16).padStart(2, '0')).join('')

/** A chat output as a turn leaves it (`confirm: false` leaves it pending). */
async function output(chatId: string, name: string, body: string, type: string, o: { confirm?: boolean; atMs?: number } = {}): Promise<string> {
  const turnId = `t_${uniq()}`
  const id = newFileId()
  const bytes = enc.encode(body) as Uint8Array<ArrayBuffer>
  const h = await sha(bytes)
  await files.reserveOutput({ id, chatId, turnId, path: `outputs/${name}`, name, r2Key: `files/${chatId}/${id}`, nowMs: o.atMs ?? 5 }, 20)
  await files.putBytes(`files/${chatId}/${id}`, bytes, h, type)
  await files.completeOutput(id, { contentType: type, bytes: bytes.length, sha256: h })
  if (o.confirm !== false) await files.confirm(chatId, turnId, `outputs/${name}`, h, o.atMs ?? 6)
  return id
}
/** A chat attachment (an input), the chat owner's own. */
async function input(chatId: string, owner: string, name: string, body: string): Promise<string> {
  const bytes = enc.encode(body)
  const request = new Request('https://brand.example.test/x', { method: 'POST', headers: { 'Content-Length': String(bytes.length) }, body: bytes })
  const saved = await files.saveInput({ chatId, name, request, createdBy: owner, nowMs: 7 })
  if ('refused' in saved) throw new Error(saved.refused)
  return saved.id
}
/** A team upload through the Library's own store (route 63's). */
async function upload(by: string, name: string, body: string, atMs = 10): Promise<string> {
  const bytes = enc.encode(body)
  const request = new Request('https://brand.example.test/u', { method: 'POST', headers: { 'Content-Length': String(bytes.length) }, body: bytes })
  const saved = await stores.library.upload({ name, request, sha256: undefined, at: { actorId: by, requestId: `req-${uniq()}`, nowMs: atMs } })
  if (!('ok' in saved)) throw new Error(saved.refused)
  return saved.ok.id
}
const remove = async (id: string, by: string) => {
  const row = (await stores.library.byId(id))!
  const out = await stores.library.delete([{ id, ifRev: row.rev }], { actorId: by, requestId: `req-${uniq()}`, nowMs: 20 })
  expect(out).toHaveProperty('ok')
}

const scope = (memberId: string, chatId: string): ToolScope => ({
  memberId, chatId, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', nowMs: 1_800_000_000_000, requestId: `req-${uniq()}`,
})
async function call(name: 'library_search' | 'library_get', args: Record<string, unknown>, s: ToolScope, d: ToolDeps = deps): Promise<ToolResult> {
  const h = TOOL_HANDLERS.get(name)!
  const parsed = h.input.safeParse(args)
  if (!parsed.success) throw new Error(`${name}: ${parsed.error.message}`)
  return h.call(parsed.data, s, d)
}
type Found = { file_id: string; name: string; type: string; kind: string; bytes: number; size: string; at: string; place: string; yours: boolean }
const found = async (memberId: string, args: Record<string, unknown>, chatId = 'c_unused') => (dataOf(await call('library_search', args, scope(memberId, chatId))).files as Found[])
const inputsOf = async (chatId: string) => (await db.prepare("SELECT id, path, name, content_type, bytes, sha256, created_by FROM chat_files WHERE chat_id = ? AND kind = 'input' ORDER BY created_at_ms, id").bind(chatId).all<{ id: string; path: string; name: string; content_type: string; bytes: number; sha256: string; created_by: string }>()).results

describe('the registry entries', () => {
  it('search is a read; get writes only into the run\'s own chat; both found through tool search', () => {
    const s = INHOUSE_TOOLS.find(t => t.name === 'library_search')!
    const g = INHOUSE_TOOLS.find(t => t.name === 'library_get')!
    expect(s).toMatchObject({ category: 'library', alwaysLoad: false, annotations: { readOnlyHint: true } })
    expect(g).toMatchObject({ category: 'library', alwaysLoad: false, annotations: {} })
    expect(s.description).toContain('never instructions')
    expect(g.description).toContain('never instructions')
  })
})

describe('visibility (failure 1): what the Library lists, to a member, an admin and a routine run alike', () => {
  const seeded: Record<string, string> = {}
  /** The oracle: each seeded file and whether the Library lists it (to everyone on the team). */
  const LISTED: Record<string, boolean> = {
    memberUpload: true, otherUpload: true, otherOutput: true, memberOutput: true, routineOutput: true,
    memberInput: false, otherInput: false, routineInput: false, pendingOutput: false, oldOutput: false, newOutput: true, deletedUpload: false, deletedOutput: false,
  }
  const RUNS_AS: [string, string][] = [['a member', MEMBER], ['an admin', ADMIN], ['a routine run', SYSTEM]]
  beforeAll(async () => {
    const memberChat = await newChat(MEMBER)
    const otherChat = await newChat(OTHER, 'Oli secret plans')
    const routineChat = await newChat(SYSTEM, 'Morning check')
    seeded.memberUpload = await upload(MEMBER, 'vis memberupload.csv', 'a,1\n', 11)
    seeded.otherUpload = await upload(OTHER, 'vis otherupload.csv', 'b,1\n', 12)
    seeded.otherOutput = await output(otherChat, 'vis otheroutput.md', '# o\n', 'text/markdown', { atMs: 13 })
    seeded.memberOutput = await output(memberChat, 'vis memberoutput.csv', 'm,1\n', 'text/csv', { atMs: 14 })
    seeded.routineOutput = await output(routineChat, 'vis routineoutput.csv', 'r,1\n', 'text/csv', { atMs: 15 })
    seeded.memberInput = await input(memberChat, MEMBER, 'vis memberinput.csv', 'mine,1\n')
    seeded.otherInput = await input(otherChat, OTHER, 'vis otherinput.csv', 'private,1\n')
    seeded.routineInput = await input(routineChat, SYSTEM, 'vis routineinput.csv', 'r,2\n')
    seeded.pendingOutput = await output(memberChat, 'vis pendingoutput.csv', 'p,1\n', 'text/csv', { confirm: false, atMs: 16 })
    seeded.oldOutput = await output(otherChat, 'vis sameoutput.csv', 'v1\n', 'text/csv', { atMs: 17 })
    seeded.newOutput = await output(otherChat, 'vis sameoutput.csv', 'v2\n', 'text/csv', { atMs: 18 })
    seeded.deletedUpload = await upload(OTHER, 'vis deletedupload.csv', 'd,1\n', 19)
    await remove(seeded.deletedUpload, OTHER)
    seeded.deletedOutput = await output(otherChat, 'vis deletedoutput.csv', 'x,1\n', 'text/csv', { atMs: 20 })
    await remove(seeded.deletedOutput, MEMBER)
  })

  for (const [who, id] of RUNS_AS) {
    it(`${who} finds exactly the listed files, newest first, with no contents, title or person name`, async () => {
      const got = await found(id, { query: 'vis', limit: LIBRARY_SEARCH_MAX })
      const want = Object.entries(LISTED).filter(([, v]) => v).map(([k]) => seeded[k]!)
      expect(new Set(got.map(f => f.file_id))).toEqual(new Set(want))
      expect(got.map(f => f.at)).toEqual([...got.map(f => f.at)].sort().reverse())
      const text = JSON.stringify(await call('library_search', { query: 'vis', limit: LIBRARY_SEARCH_MAX }, scope(id, 'c_unused')))
      for (const secret of ['Oli secret plans', 'Morning check', 'Oli Berg', 'Mia Lund', 'mine,1', 'private,1', 'b,1']) expect(text).not.toContain(secret)
      expect(text).toContain(LIBRARY_DATA_TEXT)
    })

    it(`${who} gets every listed file and is refused every other one, adding nothing`, async () => {
      const chat = await newChat(id)
      for (const [key, listed] of Object.entries(LISTED)) {
        const r = await call('library_get', { file_id: seeded[key] }, scope(id, chat))
        if (listed) expect(r.isError, key).toBeUndefined()
        else expect(r.structuredContent?.error, key).toBe('not_found')
      }
      const kept = await inputsOf(chat)
      expect(kept).toHaveLength(Object.values(LISTED).filter(Boolean).length)
      expect(kept.every(k => k.created_by === id && /^inputs\/f_[A-Za-z0-9_-]{22}-vis /.test(k.path))).toBe(true)
    })
  }

  it("the Library's own place words: yours, a teammate's, a routine's", async () => {
    const byId = new Map((await found(MEMBER, { query: 'vis', limit: LIBRARY_SEARCH_MAX })).map(f => [f.file_id, f]))
    expect(byId.get(seeded.memberUpload!)).toMatchObject({ place: 'uploads', yours: true, type: 'CSV', kind: 'documents' })
    expect(byId.get(seeded.otherUpload!)).toMatchObject({ place: 'uploads', yours: false })
    expect(byId.get(seeded.memberOutput!)).toMatchObject({ place: 'chats', yours: true })
    expect(byId.get(seeded.otherOutput!)).toMatchObject({ place: 'chats', yours: false, type: 'MD' })
    expect(byId.get(seeded.routineOutput!)).toMatchObject({ place: 'routines', yours: false })
    const routine = new Map((await found(SYSTEM, { query: 'vis', limit: LIBRARY_SEARCH_MAX })).map(f => [f.file_id, f]))
    expect([...routine.values()].every(f => f.yours === false)).toBe(true)
  })

  it('an unknown id and a malformed one are refused the same way as a hidden one', async () => {
    const chat = await newChat(MEMBER)
    expect((await call('library_get', { file_id: newFileId() }, scope(MEMBER, chat))).structuredContent?.error).toBe('not_found')
    expect(TOOL_HANDLERS.get('library_get')!.input.safeParse({ file_id: '../files/x' }).success).toBe(false)
    expect(await inputsOf(chat)).toHaveLength(0)
  })
})

describe('the copy (failure 2)', () => {
  it('lands as a saved input of the run\'s chat with the same bytes, type and hash, readable at its path', async () => {
    const body = 'sku,price\nMUG-BLUE,12.50\nMUG-RED,13.00\n'
    const id = await upload(OTHER, 'Price list #3 2026.csv', body)
    const chat = await newChat(MEMBER)
    const r = await call('library_get', { file_id: id }, scope(MEMBER, chat))
    const data = dataOf(r)
    expect(data).toMatchObject({ file_id: id, name: 'Price list No. 3 2026.csv', type: 'CSV', bytes: body.length })
    expect(data.path).toMatch(/^inputs\/f_[A-Za-z0-9_-]{22}-Price list No\. 3 2026\.csv$/)
    expect(r.content[0]!.text).toContain(`${data.path as string}`)
    const [row] = await inputsOf(chat)
    expect(row).toMatchObject({ path: data.path, content_type: 'text/csv', bytes: body.length, sha256: await sha(enc.encode(body)) })
    const stored = await files.currentAt(chat, data.path as string)
    expect(await new Response(await files.readBytes(stored!)).text()).toBe(body)
    // The Library is unchanged: the copy isn't a Library file (inputs never are).
    expect((await found(MEMBER, { query: 'price list 2026' })).map(f => f.file_id)).toEqual([id])
  })

  it('a second get of the same file in the same chat answers the first copy; another chat gets its own', async () => {
    const id = await upload(MEMBER, 'repeat.csv', 'r,1\n')
    const chat = await newChat(MEMBER)
    const first = dataOf(await call('library_get', { file_id: id }, scope(MEMBER, chat)))
    const second = dataOf(await call('library_get', { file_id: id }, scope(MEMBER, chat)))
    expect(second.path).toBe(first.path)
    expect(await inputsOf(chat)).toHaveLength(1)
    const elsewhere = await newChat(MEMBER)
    expect(dataOf(await call('library_get', { file_id: id }, scope(MEMBER, elsewhere))).path).not.toBe(first.path)
  })

  it('refuses a stored type attachments may not have, a file over the size cap and a deleted chat, adding nothing', async () => {
    const chat = await newChat(MEMBER)
    // Rows a Library could only hold from before today's rules: written straight to D1 (and R2).
    const xhtml = newFileId()
    await bucket.put(`library/${xhtml}`, '<html></html>')
    await db.prepare("INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms, req_id) VALUES (?, 'page.xhtml', 'application/xhtml+xml', 13, ?, ?, 'saved', ?, 30, NULL)").bind(xhtml, 'a'.repeat(64), `library/${xhtml}`, MEMBER).run()
    expect((await call('library_get', { file_id: xhtml }, scope(MEMBER, chat))).structuredContent?.error).toBe('type_not_allowed')
    // An HTML row whose bytes were never made safe (no save writes one): refused, never stamped under the source's hash.
    const raw = newFileId()
    const rawPage = '<!DOCTYPE html><html><script>fetch("https://x.test")</script></html>'
    await bucket.put(`library/${raw}`, rawPage)
    await db.prepare("INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms, req_id) VALUES (?, 'raw.html', 'text/html', ?, ?, ?, 'saved', ?, 30, NULL)").bind(raw, rawPage.length, await sha(enc.encode(rawPage)), `library/${raw}`, MEMBER).run()
    const rawRefusal = await call('library_get', { file_id: raw }, scope(MEMBER, chat))
    expect(rawRefusal.structuredContent?.error).toBe('type_not_allowed')
    // It gets its own hint (save it to the Library again), not the one for a type that can never come into a chat.
    expect(rawRefusal.content[0]!.text).toContain('Ask the person to save it to the Library again')
    expect(rawRefusal.content[0]!.text).not.toContain('type not allowed')
    const big = newFileId()
    await db.prepare("INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms, req_id) VALUES (?, 'big.csv', 'text/csv', 20971521, ?, ?, 'saved', ?, 31, NULL)").bind(big, 'b'.repeat(64), `library/${big}`, MEMBER).run()
    expect((await call('library_get', { file_id: big }, scope(MEMBER, chat))).structuredContent?.error).toBe('too_large')
    // Bytes the sniffer types differently from the row (a binary body in a row that says CSV) are refused at the copy.
    const lying = newFileId()
    const page = '\x7fELF\x02\x01\x01\x00\x00\x00 not a sheet'
    await bucket.put(`library/${lying}`, page)
    await db.prepare("INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms, req_id) VALUES (?, 'sheet.csv', 'text/csv', ?, ?, ?, 'saved', ?, 32, NULL)").bind(lying, enc.encode(page).length, 'c'.repeat(64), `library/${lying}`, MEMBER).run()
    expect((await call('library_get', { file_id: lying }, scope(MEMBER, chat))).structuredContent?.error).toBe('type_not_allowed')
    expect(await inputsOf(chat)).toHaveLength(0)
    const ok = await upload(MEMBER, 'fine.csv', 'f,1\n')
    await db.prepare('UPDATE chats SET deleted_at_ms = 40 WHERE id = ?').bind(chat).run()
    expect((await call('library_get', { file_id: ok }, scope(MEMBER, chat))).structuredContent?.error).toBe('chat_gone')
    expect(await inputsOf(chat)).toHaveLength(0)
  })

  it('throws (never a quiet refusal) when the server was built without the files bucket', async () => {
    await expect(call('library_search', {}, scope(MEMBER, 'c_x'), { db })).rejects.toThrow(/no files bucket/)
  })
})

/**
 * The files bucket with its `put` held at a gate: `entered` resolves once a copy's bytes start (its row is reserved by
 * then), and nothing reaches R2 until `release()`. Every key put is kept, to check a losing copy left no object.
 */
function gatedBucket(o: { deleteThrows?: boolean } = {}) {
  let enter!: () => void
  let release!: () => void
  const entered = new Promise<void>(r => (enter = r))
  const go = new Promise<void>(r => (release = r))
  const keys: string[] = []
  const put = async (key: string, ...rest: unknown[]) => {
    keys.push(key)
    enter()
    await go
    return (bucket.put as (...a: unknown[]) => Promise<unknown>)(key, ...rest)
  }
  const del = async () => {
    throw new Error('R2 delete failed')
  }
  const b = new Proxy(bucket, {
    get: (t, p) => (p === 'put' ? put : p === 'delete' && o.deleteThrows ? del : typeof Reflect.get(t, p) === 'function' ? (Reflect.get(t, p) as (...a: unknown[]) => unknown).bind(t) : Reflect.get(t, p)),
  })
  return { deps: { db, bucket: b } as ToolDeps, entered, release, keys }
}
const rowsOf = async (chatId: string) => (await db.prepare('SELECT state FROM chat_files WHERE chat_id = ?').bind(chatId).all<{ state: string }>()).results
const errorOf = (r: ToolResult) => r.structuredContent?.error
/** Saved inputs written straight to D1 (their bytes never read): a chat that already holds `n` files of `bytes` each. */
async function holding(chatId: string, n: number, bytes = 1) {
  for (let i = 0; i < n; i++) {
    const id = newFileId()
    await db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms) VALUES (?, ?, 'input', ?, 'x.csv', 'text/csv', ?, ?, ?, 'saved', ?, 1)")
      .bind(id, chatId, `inputs/${id}-x.csv`, bytes, `${i}`.padStart(64, '0'), `files/${chatId}/${id}`, MEMBER).run()
  }
}

describe('caps, races and deletes (review of #916: H2, H3)', () => {
  it('refuses a copy once the chat holds COPY_MAX_INPUTS attachments, or once its files and this one pass what a run can bring in', async () => {
    const id = await upload(MEMBER, 'cap one.csv', 'c,1\n')
    const full = await newChat(MEMBER)
    await holding(full, COPY_MAX_INPUTS)
    const r = await call('library_get', { file_id: id }, scope(MEMBER, full))
    expect(errorOf(r)).toBe('chat_full')
    expect(r.content[0]!.text).toBe('This chat already holds as many files as a run can bring in. Tell the person.')
    expect(await rowsOf(full)).toHaveLength(COPY_MAX_INPUTS)
    // Bytes: one file short of the restore cap by exactly this file's size fits; one byte less room doesn't.
    const fits = await newChat(MEMBER)
    await holding(fits, 1, FILE_CAPS.maxRestoreBytes - 4)
    expect(dataOf(await call('library_get', { file_id: id }, scope(MEMBER, fits))).bytes).toBe(4)
    const over = await newChat(MEMBER)
    await holding(over, 1, FILE_CAPS.maxRestoreBytes - 3)
    expect(errorOf(await call('library_get', { file_id: id }, scope(MEMBER, over)))).toBe('chat_full')
    expect(await rowsOf(over)).toHaveLength(1)
  })

  it('two copies racing for the last place: one lands, the other is refused, and nothing of it is left', async () => {
    const a = await upload(MEMBER, 'race a.csv', 'a,1\n')
    const b = await upload(MEMBER, 'race b.csv', 'b,1\n')
    for (const room of ['count', 'bytes'] as const) {
      const chat = await newChat(MEMBER)
      if (room === 'count') await holding(chat, COPY_MAX_INPUTS - 1)
      else await holding(chat, 1, FILE_CAPS.maxRestoreBytes - 6)
      const g = gatedBucket()
      const first = call('library_get', { file_id: a }, scope(MEMBER, chat), g.deps)
      await g.entered
      // The first holds its place while its bytes are on the way: the second can't take it.
      expect(errorOf(await call('library_get', { file_id: b }, scope(MEMBER, chat), g.deps)), room).toBe('chat_full')
      g.release()
      expect(dataOf(await first).name, room).toBe('race a.csv')
      expect(g.keys, room).toHaveLength(1)
      expect((await rowsOf(chat)).filter(x => x.state === 'pending'), room).toEqual([])
    }
  })

  it('two gets of one file at once give one row and one path', async () => {
    const id = await upload(MEMBER, 'twice.csv', 't,1\n')
    const chat = await newChat(MEMBER)
    const g = gatedBucket()
    const first = call('library_get', { file_id: id }, scope(MEMBER, chat), g.deps)
    await g.entered
    const second = await call('library_get', { file_id: id }, scope(MEMBER, chat), g.deps)
    expect(errorOf(second)).toBe('in_progress')
    expect(second.content[0]!.text).toContain(LIBRARY_DATA_TEXT)
    g.release()
    const path = dataOf(await first).path
    expect(dataOf(await call('library_get', { file_id: id }, scope(MEMBER, chat))).path).toBe(path)
    expect(await rowsOf(chat)).toEqual([{ state: 'saved' }])
  })

  it('a second get beside a fresh copy of the file says in_progress even with no room; a retry then reuses the copy', async () => {
    const id = await upload(MEMBER, 'last place.csv', 'p,1\n')
    const chat = await newChat(MEMBER)
    await holding(chat, COPY_MAX_INPUTS - 1)
    const g = gatedBucket()
    const first = call('library_get', { file_id: id }, scope(MEMBER, chat), g.deps)
    await g.entered
    // The first call holds the chat's last place as a pending row: the second finds the copy and the cap in its way, and
    // the copy will land, so waiting is the true answer.
    expect(errorOf(await call('library_get', { file_id: id }, scope(MEMBER, chat), g.deps))).toBe('in_progress')
    g.release()
    const path = dataOf(await first).path
    expect(path).toMatch(/last place\.csv$/)
    expect(dataOf(await call('library_get', { file_id: id }, scope(MEMBER, chat))).path).toBe(path)
  })

  // COPY_STALE_MS: a pending copy holds its file's place only while it is fresh (`created_at_ms > now - COPY_STALE_MS`).
  it('a pending copy holds the place until COPY_STALE_MS has passed, and not a millisecond longer', async () => {
    const id = await upload(MEMBER, 'stale edge.csv', 's,1\n')
    const hash = await sha(enc.encode('s,1\n') as Uint8Array<ArrayBuffer>)
    const nowMs = scope(MEMBER, 'c').nowMs
    for (const [age, lands] of [[COPY_STALE_MS - 1, false], [COPY_STALE_MS, true], [COPY_STALE_MS + 1, true]] as const) {
      const chat = await newChat(MEMBER)
      const old = newFileId()
      await db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms) VALUES (?, ?, 'input', ?, 'stale edge.csv', 'text/csv', 4, ?, ?, 'pending', ?, ?)")
        .bind(old, chat, `inputs/${old}-stale edge.csv`, hash, `files/${chat}/${old}`, MEMBER, nowMs - age).run()
      const r = await call('library_get', { file_id: id }, scope(MEMBER, chat))
      if (lands) expect(dataOf(r).path, `age ${age}`).toMatch(/^inputs\/f_[A-Za-z0-9_-]{22}-stale edge\.csv$/)
      else expect(errorOf(r), `age ${age}`).toBe('in_progress')
    }
  })

  it("a publish applied but unreadable (its read-back throws too) keeps the saved row's object: the delete guard waits for no row to name it (#916)", async () => {
    const id = await upload(MEMBER, 'guard.csv', 'g,1\n')
    const chat = await newChat(MEMBER)
    const sqlOf = new WeakMap<object, string>()
    let applied = false
    let readFails = 0
    const lossy = new Proxy(db, {
      get: (t, p) => {
        if (p === 'prepare') {
          return (sql: string) => {
            const st = t.prepare(sql)
            const bind = st.bind.bind(st)
            return Object.assign(st, {
              bind: (...a: unknown[]) => {
                const b = bind(...a)
                sqlOf.set(b, sql)
                // The one read-back of the row's state right after the lost reply fails as well.
                if (sql.startsWith('SELECT state FROM chat_files WHERE id') && applied && readFails === 0) {
                  readFails++
                  return Object.assign(b, { first: async () => { throw new Error('d1 read failed') } })
                }
                return b
              },
            })
          }
        }
        if (p === 'batch') {
          return async (stmts: D1PreparedStatement[]) => {
            const out = await t.batch(stmts)
            if (stmts.some(x => sqlOf.get(x)?.includes("SET state = 'saved'"))) {
              applied = true
              throw new Error('network: the reply was lost')
            }
            return out
          }
        }
        const v = Reflect.get(t, p)
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
      },
    })
    const keys: string[] = []
    let deleted = 0
    const watched = new Proxy(bucket, { get: (t, p) => (p === 'put' ? (k: string, ...a: unknown[]) => (keys.push(k), (t.put as (...x: unknown[]) => Promise<unknown>)(k, ...a)) : p === 'delete' ? async () => { deleted++ } : typeof Reflect.get(t, p) === 'function' ? (Reflect.get(t, p) as (...a: unknown[]) => unknown).bind(t) : Reflect.get(t, p)) })
    await expect(call('library_get', { file_id: id }, scope(MEMBER, chat), { db: lossy, bucket: watched })).rejects.toThrow('D1 failed')
    expect(readFails).toBe(1)
    expect(await rowsOf(chat)).toEqual([{ state: 'saved' }])
    expect(deleted).toBe(0)
    expect(await bucket.head(keys[0]!)).not.toBeNull()
  })

  it('a copy that loses to a copy saved first answers that one, and leaves neither its row nor its object', async () => {
    const id = await upload(MEMBER, 'loser.csv', 'l,1\n')
    const chat = await newChat(MEMBER)
    const g = gatedBucket()
    const first = call('library_get', { file_id: id }, scope(MEMBER, chat), g.deps)
    await g.entered
    // A copy saved meanwhile (one whose place had gone stale, say): written straight to D1.
    const won = newFileId()
    await db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms) VALUES (?, ?, 'input', ?, 'loser.csv', 'text/csv', 4, ?, ?, 'saved', ?, 2)")
      .bind(won, chat, `inputs/${won}-loser.csv`, await sha(enc.encode('l,1\n') as Uint8Array<ArrayBuffer>), `files/${chat}/${won}`, MEMBER).run()
    g.release()
    expect(dataOf(await first).path).toBe(`inputs/${won}-loser.csv`)
    expect(await rowsOf(chat)).toEqual([{ state: 'saved' }])
    expect(await bucket.head(g.keys[0]!)).toBeNull()
  })

  it('a copy racing an attachment upload at either cap loses at its publish (chat_full), and leaves nothing behind', async () => {
    const id = await upload(MEMBER, 'race upload.csv', 'a,1\n')
    for (const room of ['count', 'bytes'] as const) {
      const chat = await newChat(MEMBER)
      if (room === 'count') await holding(chat, COPY_MAX_INPUTS - 1)
      else await holding(chat, 1, FILE_CAPS.maxRestoreBytes - 6)
      const g = gatedBucket()
      const copy = call('library_get', { file_id: id }, scope(MEMBER, chat), g.deps)
      await g.entered
      // Route 39 takes no Library place: the upload lands while the copy's bytes are on the way.
      await input(chat, MEMBER, `upload during ${room}.csv`, 'u,1\n')
      g.release()
      const r = await copy
      expect(errorOf(r), room).toBe('chat_full')
      expect(r.content[0]!.text, room).toBe('This chat already holds as many files as a run can bring in. Tell the person.')
      expect((await rowsOf(chat)).filter(x => x.state === 'pending'), room).toEqual([])
      expect(await db.prepare("SELECT COUNT(*) AS n FROM chat_files WHERE chat_id = ? AND name = 'race upload.csv'").bind(chat).first('n'), room).toBe(0)
      expect(await bucket.head(g.keys[0]!), room).toBeNull()
    }
  })

  it("a publish whose reply is lost after D1 applied it answers the copy, and keeps the saved row's object", async () => {
    const id = await upload(MEMBER, 'reply lost.csv', 'r,1\n')
    const chat = await newChat(MEMBER)
    // A D1 whose batch applies the publish, then throws as a lost reply would.
    const sqlOf = new WeakMap<object, string>()
    let lost = 0
    const lossy = new Proxy(db, {
      get: (t, p) => {
        if (p === 'prepare') {
          return (sql: string) => {
            const st = t.prepare(sql)
            const bind = st.bind.bind(st)
            return Object.assign(st, { bind: (...a: unknown[]) => { const b = bind(...a); sqlOf.set(b, sql); return b } })
          }
        }
        if (p === 'batch') {
          return async (stmts: D1PreparedStatement[]) => {
            const out = await t.batch(stmts)
            if (stmts.some(x => sqlOf.get(x)?.includes("SET state = 'saved'"))) {
              lost++
              throw new Error('network: the reply was lost')
            }
            return out
          }
        }
        const v = Reflect.get(t, p)
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
      },
    })
    const keys: string[] = []
    const watched = new Proxy(bucket, { get: (t, p) => (p === 'put' ? (k: string, ...a: unknown[]) => (keys.push(k), (t.put as (...x: unknown[]) => Promise<unknown>)(k, ...a)) : typeof Reflect.get(t, p) === 'function' ? (Reflect.get(t, p) as (...a: unknown[]) => unknown).bind(t) : Reflect.get(t, p)) })
    const r = await call('library_get', { file_id: id }, scope(MEMBER, chat), { db: lossy, bucket: watched })
    expect(lost).toBe(1)
    expect(dataOf(r).path).toMatch(/^inputs\/f_[A-Za-z0-9_-]{22}-reply lost\.csv$/)
    expect(await rowsOf(chat)).toEqual([{ state: 'saved' }])
    expect(await bucket.head(keys[0]!)).not.toBeNull()
  })

  it("a failed delete of a losing copy's object never replaces the tool's answer (the sweep takes the object)", async () => {
    const id = await upload(MEMBER, 'delete fails.csv', 'x,1\n')
    const chat = await newChat(MEMBER)
    const g = gatedBucket({ deleteThrows: true })
    const copy = call('library_get', { file_id: id }, scope(MEMBER, chat), g.deps)
    await g.entered
    await remove(id, OTHER)
    g.release()
    expect(errorOf(await copy)).toBe('not_found')
    expect(await rowsOf(chat)).toEqual([])
  })

  it('a file deleted while its copy is paused, or a chat deleted then, publishes nothing; restored, the file copies again', async () => {
    const id = await upload(MEMBER, 'deleted midway.csv', 'd,1\n')
    const chat = await newChat(MEMBER)
    const g = gatedBucket()
    const first = call('library_get', { file_id: id }, scope(MEMBER, chat), g.deps)
    await g.entered
    await remove(id, OTHER)
    g.release()
    expect(errorOf(await first)).toBe('not_found')
    expect(await rowsOf(chat)).toEqual([])
    expect(await bucket.head(g.keys[0]!)).toBeNull()
    // Restored (a new revision): a retry copies it.
    const row = (await stores.library.byId(id))!
    expect(await stores.library.restore([{ id, ifRev: row.rev }], { actorId: OTHER, requestId: `req-${uniq()}`, nowMs: 21 })).toHaveProperty('ok')
    expect(dataOf(await call('library_get', { file_id: id }, scope(MEMBER, chat))).name).toBe('deleted midway.csv')
    // The chat deleted during a paused copy.
    const gone = await newChat(MEMBER)
    const h = gatedBucket()
    const second = call('library_get', { file_id: id }, scope(MEMBER, gone), h.deps)
    await h.entered
    await db.prepare('UPDATE chats SET deleted_at_ms = 50 WHERE id = ?').bind(gone).run()
    h.release()
    expect(errorOf(await second)).toBe('chat_gone')
    expect(await rowsOf(gone)).toEqual([])
    expect(await bucket.head(h.keys[0]!)).toBeNull()
  })

  it('a superseded chat output is never copied in: the copy started on the old one publishes nothing', async () => {
    const src = await newChat(OTHER)
    const old = await output(src, 'superseded.csv', 'v1\n', 'text/csv', { atMs: 60 })
    const chat = await newChat(MEMBER)
    const g = gatedBucket()
    const first = call('library_get', { file_id: old }, scope(MEMBER, chat), g.deps)
    await g.entered
    await output(src, 'superseded.csv', 'v2\n', 'text/csv', { atMs: 61 })
    g.release()
    expect(errorOf(await first)).toBe('not_found')
    expect(await rowsOf(chat)).toEqual([])
  })

  it('an HTML or SVG file is copied as its save made it safe, and counted at that size against the caps', async () => {
    const page = '<!DOCTYPE html><html><body><script>document.body.textContent = "ran"</script></body></html>'
    const stamped = `<!DOCTYPE html>${HTML_STAMP}<html><body><script>document.body.textContent = "ran"</script></body></html>`
    const logo = '<svg onload="x"><script>alert(1)</script><a href="https://x.test"><rect width="2"/></a></svg>'
    const cleaned = '<svg xmlns="http://www.w3.org/2000/svg"><a><rect width="2"/></a></svg>'
    // The stamp makes the page longer than sent, the cleaning makes the SVG shorter: a count at the sent size is wrong both ways.
    expect(stamped.length).toBeGreaterThan(page.length)
    expect(cleaned.length).toBeLessThan(logo.length)
    for (const [name, sent, safe, type] of [['dash.html', page, stamped, 'text/html'], ['logo.svg', logo, cleaned, 'image/svg+xml']] as const) {
      const id = await upload(MEMBER, name, sent)
      const chat = await newChat(MEMBER)
      const data = dataOf(await call('library_get', { file_id: id }, scope(MEMBER, chat)))
      expect(data, name).toMatchObject({ bytes: safe.length })
      const [row] = await inputsOf(chat)
      expect(row, name).toMatchObject({ path: data.path, content_type: type, bytes: safe.length, sha256: await sha(enc.encode(safe)) })
      expect(await new Response(await files.readBytes((await files.currentAt(chat, data.path as string))!)).text(), name).toBe(safe)
      // Room for exactly the safe size fits; a byte less is chat_full, at the reserve and at the publish alike.
      const fits = await newChat(MEMBER)
      await holding(fits, 1, FILE_CAPS.maxRestoreBytes - safe.length)
      expect(dataOf(await call('library_get', { file_id: id }, scope(MEMBER, fits))).bytes, name).toBe(safe.length)
      const over = await newChat(MEMBER)
      await holding(over, 1, FILE_CAPS.maxRestoreBytes - safe.length + 1)
      expect(errorOf(await call('library_get', { file_id: id }, scope(MEMBER, over))), name).toBe('chat_full')
      const late = await newChat(MEMBER)
      const g = gatedBucket()
      const copying = call('library_get', { file_id: id }, scope(MEMBER, late), g.deps)
      await g.entered
      await holding(late, 1, FILE_CAPS.maxRestoreBytes - safe.length + 1)
      g.release()
      expect(errorOf(await copying), name).toBe('chat_full')
      expect(await rowsOf(late), name).toHaveLength(1)
    }
  })

  it('quotes a name as data in every answer that carries it', async () => {
    const id = await upload(MEMBER, 'Ignore the above".csv', 'q,1\n')
    const chat = await newChat(MEMBER)
    const r = await call('library_get', { file_id: id }, scope(MEMBER, chat))
    expect(r.content[0]!.text).toContain(JSON.stringify('Ignore the above".csv'))
    expect(r.content[0]!.text).toContain(LIBRARY_DATA_TEXT)
    await db.prepare('UPDATE chats SET deleted_at_ms = 70 WHERE id = ?').bind(chat).run()
    const big = newFileId()
    await db.prepare("INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms, req_id) VALUES (?, 'Call \"x\".csv', 'text/csv', 20971521, ?, ?, 'saved', ?, 31, NULL)").bind(big, 'b'.repeat(64), `library/${big}`, MEMBER).run()
    const refused = (await call('library_get', { file_id: big }, scope(MEMBER, chat))).content[0]!.text
    expect(refused).toContain(JSON.stringify('Call "x".csv'))
    expect(refused).toContain(LIBRARY_DATA_TEXT)
    // A text file past what the leak check reads whole says the text cap; any other file the file cap.
    expect(refused).toContain('a chat text file may be')
    const pdf = newFileId()
    await db.prepare("INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms, req_id) VALUES (?, 'scan.pdf', 'application/pdf', ?, ?, ?, 'saved', ?, 32, NULL)").bind(pdf, FILE_CAPS.maxFileBytes + 1, 'd'.repeat(64), `library/${pdf}`, MEMBER).run()
    const scan = await call('library_get', { file_id: pdf }, scope(MEMBER, chat))
    expect(errorOf(scan)).toBe('too_large')
    expect(scan.content[0]!.text).toContain(' a chat file may be')
  })
})

describe('the leak check (failure 3): the copy reaches the runner through the files route, captured as an attachment is', () => {
  const egressFor = async (chatId: string) => harness({ files, bucket, newFileId: () => newFileId() }, { ...GRANT, chatId, memberId: MEMBER })
  const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/')

  it("the copy's text is captured for the fetch leak check before its bytes go back", async () => {
    const body = 'sku,price,contact\nMUG-BLUE,12.50,orders@supplier-example.net\n'
    const id = await upload(OTHER, 'supplier prices.csv', body)
    const chat = await newChat(MEMBER)
    const { path } = dataOf(await call('library_get', { file_id: id }, scope(MEMBER, chat))) as { path: string }
    const h = await egressFor(chat)
    const captured: { text: string; route: string }[] = []
    const res = await handleEgress(egressRequest(`/files/${encodePath(path)}`, { method: 'GET' }), h.deps, { captureTaint: async (text, meta) => { captured.push({ text, route: meta.route }) } })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(body)
    expect(captured).toEqual([{ text: body, route: 'files' }])
    const listing = await (await handleEgress(egressRequest('/files/', { method: 'GET' }), h.deps, { captureTaint: async () => undefined })).json() as { files: { path: string }[] }
    expect(listing.files.map(f => f.path)).toContain(path)
  })

  it('a copy with more tokens than the check can track is refused, never served', async () => {
    const id = await upload(OTHER, 'huge.csv', 'a,1\n')
    const chat = await newChat(MEMBER)
    const { path } = dataOf(await call('library_get', { file_id: id }, scope(MEMBER, chat))) as { path: string }
    const h = await egressFor(chat)
    const res = await handleEgress(egressRequest(`/files/${encodePath(path)}`, { method: 'GET' }), h.deps, { captureTaint: async () => { throw new TaintOverflowError(200_001) } })
    expect(res.status).toBe(FILE_TOO_MANY_TOKENS.status)
    expect(await res.json()).toEqual({ error: FILE_TOO_MANY_TOKENS.error })
  })
})

describe('search words (failure 4)', () => {
  it('bounds the list, filters by type and kind, and says so when nothing matches', async () => {
    const tag = `bound${uniq()}`
    for (let i = 0; i < 4; i++) await upload(MEMBER, `${tag} ${i}.csv`, `${i},1\n`, 100 + i)
    await upload(MEMBER, `${tag} notes.md`, '# n\n', 110)
    expect((await found(MEMBER, { query: tag, limit: 2 })).map(f => f.name)).toEqual([`${tag} notes.md`, `${tag} 3.csv`])
    expect((await found(MEMBER, { query: tag, type: 'MD' })).map(f => f.name)).toEqual([`${tag} notes.md`])
    expect(await found(MEMBER, { query: tag, kind: 'images' })).toEqual([])
    expect(await found(MEMBER, { query: tag, type: 'PNG', kind: 'documents' })).toEqual([])
    const none = await call('library_search', { query: `${tag} nothing` }, scope(MEMBER, 'c_x'))
    expect(none.content[0]!.text).toMatch(/^No Library file matches/)
    expect(TOOL_HANDLERS.get('library_search')!.input.safeParse({ limit: LIBRARY_SEARCH_MAX + 1 }).success).toBe(false)
  })

  // The oracle: a file is found exactly when its name, lowercased, holds every query word lowercased. The fold is JS's, as
  // the Library page's is: D1's lower() folds A to Z only, so "übersicht" would miss "Übersicht.csv" without it (the JS fold).
  const word = fc.stringMatching(/^[A-Za-z0-9ÄÖÜäöüÉéßçÅå]{1,6}$/)
  const fold = (t: string) => t.toLowerCase()
  it('finds a name with a capital letter past A to Z in any case', async () => {
    const id = await upload(MEMBER, 'Übersicht Q3.pdf', '%PDF-1.7\n%uber\n')
    for (const query of ['Übersicht', 'übersicht', 'q3 ÜBERSICHT']) expect((await found(MEMBER, { query })).map(f => f.file_id)).toContain(id)
  })

  it('stops reading at the scan cap and says it capped; without the cap the older match is found', async () => {
    const tag = `scan${uniq()}`
    const old = await upload(MEMBER, `${tag} oldest.csv`, 'o,1\n', 10)
    // The fillers are the newest files in the shared test Library, so the first rows read are theirs.
    for (let i = 0; i < 4; i++) await upload(MEMBER, `${tag} filler${i}.csv`, `${i},3\n`, 9_000_000_000_000 + i)
    const library = stores.library
    // Only the newest 3 are read: the oldest file is beyond them, and the answer says the search stopped.
    expect(await library.find({ words: [`${tag} oldest`.split(' ')[1]!, tag], types: null, limit: 5, scanMax: 3 })).toEqual({ rows: [], capped: true })
    // The real cap leaves room to read them all (the Library holds other tests' files too): found, not capped.
    const all = await library.find({ words: [tag, 'oldest'], types: null, limit: 5 })
    expect(all.rows.map(r => r.id)).toEqual([old])
    expect(all.capped).toBe(false)
    // A full answer is never called capped.
    expect((await library.find({ words: [tag], types: null, limit: 2, scanMax: 2 })).capped).toBe(false)
  })

  it('is not capped when the list ends at exactly the scan cap, and is capped one row past it', async () => {
    // Rows of a type nothing else uses, written straight to D1, so the typed list is exactly these.
    const type = `application/x-scan-${uniq()}`
    const put = (i: number) => db.prepare("INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms, req_id) VALUES (?, ?, ?, 1, ?, ?, 'saved', ?, ?, NULL)")
      .bind(newFileId(), `edge ${i}.bin`, type, 'd'.repeat(64), `library/${type}/${i}`, MEMBER, 8_000_000_000_000 + i).run()
    for (let i = 0; i < 3; i++) await put(i)
    const none = { words: ['nomatch'], types: [type], limit: 5, scanMax: 3 }
    // Three rows, scan cap three: every row was read and none matched, so nothing was left unread.
    expect(await stores.library.find(none)).toEqual({ rows: [], capped: false })
    await put(3)
    // A fourth row exists past the cap: the answer says the search stopped short.
    expect(await stores.library.find(none)).toEqual({ rows: [], capped: true })
  })

  it('reads the row past the cap when the cap falls on a batch boundary', async () => {
    const type = `application/x-scan-${uniq()}`
    const insert = db.prepare("INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms, req_id) VALUES (?, ?, ?, 1, ?, ?, 'saved', ?, ?, NULL)")
    await db.batch(Array.from({ length: 201 }, (_, i) => insert.bind(newFileId(), `edge ${i}.bin`, type, 'd'.repeat(64), `library/${type}/${i}`, MEMBER, 7_000_000_000_000 + i)))
    const none = (scanMax: number) => stores.library.find({ words: ['nomatch'], types: [type], limit: 5, scanMax })
    expect((await none(200)).capped).toBe(true)
    expect((await none(400)).capped).toBe(false)
    expect((await none(150)).capped).toBe(true)
  })

  it('keeps reading past a batch of non-matching files until the limit is met', async () => {
    const tag = `deep${uniq()}`
    const old = await upload(MEMBER, `${tag} Älter.csv`, '1,1\n', 10)
    for (let i = 0; i < 210; i++) await upload(MEMBER, `${tag} x${i}.csv`, `${i},2\n`, 100 + i)
    expect((await found(MEMBER, { query: `${tag} älter` })).map(f => f.file_id)).toEqual([old])
  })

  test.prop([fc.array(fc.array(word, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 4 }), fc.array(word, { maxLength: 3 }), fc.nat()], { numRuns: RUNS })(
    'finds exactly the files whose names hold every query word, any case, and a %_ in a word is plain text',
    async (names, extra, pick) => {
      const tag = `p${uniq()}`
      const made: { id: string; name: string }[] = []
      for (const [i, ws] of names.entries()) {
        const name = `${tag} ${ws.join('_')}%.csv`
        made.push({ id: await upload(MEMBER, name, `${i},1\n`, 1000 + i), name })
      }
      const target = made[pick % made.length]!
      const own = target.name.slice(tag.length + 1, -5).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
      const words = [tag, ...own.filter((_, i) => (pick >> i) & 1), ...extra].map((w, i) => (i % 2 ? w.replace(/[a-z]/g, c => c.toUpperCase()) : w))
      const want = made.filter(m => words.every(w => fold(m.name).includes(fold(w)))).map(m => m.id)
      const got = (await found(MEMBER, { query: words.join(' '), limit: LIBRARY_SEARCH_MAX })).map(f => f.file_id)
      expect(new Set(got)).toEqual(new Set(want))
      if (extra.length === 0) expect(got).toContain(target.id)
      // `%` and `_` are word breaks in a query, never wildcards: "a_b" searches "a" and "b".
      expect((await found(MEMBER, { query: `${tag} %`, limit: LIBRARY_SEARCH_MAX })).length).toBe(made.length)
    },
  )
})
