// The agent's choice of its answer's results (`chooseImages`), over the migrated test D1 and R2. Ways it can fail, written
// first:
//  1. the Library gains a try or a step, or loses a result; a file nobody chose anything of reads another way than before;
//  2. a draft can't be worked on, opened or downloaded any more, or someone who couldn't read it now can;
//  3. a file of another answer, another task or the person's own attachment is marked or saved; a refused call changes something;
//  4. a second choice leaves something of the first;
//  5. a chosen picture from the agent's folder is saved twice, or the answer holds both versions of one it changed after;
//  6. the chat is told before every result is saved, or of a file by itself;
//  7. a picture made for a file is listed in the Library.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { FakeEgressRpc } from '../egress/testing/harness.ts'
import { newFileId } from '../files-io/bytes.ts'
import { stmt } from '../db/sql.ts'
import { fileStore, savedOfTurnsStmt, turnFileOf, type TurnFileRow } from '../files-io/store.ts'
import { png, pngChunk, tEXt } from '../files-io/testing/images.ts'
import { libraryStore } from '../files/store.ts'
import { chooseImages, type ChooseDeps } from './choose.ts'

const db = env.DB
const files = fileStore({ db, bucket: env.FILES })
const library = libraryStore({ db, bucket: env.FILES })
const OWNER = 'm_choose'
const TURN = `t_${'C'.repeat(22)}`
let n = 0
let chatId = ''

const newChat = async () => {
  const id = `chat-choose-${++n}`
  await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'Pictures', 1, 1)").bind(id, OWNER).run()
  return id
}
beforeEach(async () => {
  await db.exec('DELETE FROM library_marks')
  await db.exec('DELETE FROM chat_files')
  await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Mia Lund', 'mia.choose@example.com', 1)").bind(OWNER).run()
  chatId = await newChat()
})

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('')
const picture = () => png([tEXt('n', String(++n))])
/** A file of the turn with its bytes in, as the runner's PUT leaves it: waiting for its confirm. */
async function sent(path: string, body: Uint8Array<ArrayBuffer>, contentType = 'image/png', turnId = TURN, chat = chatId): Promise<{ id: string; path: string; sha256: string }> {
  const id = newFileId()
  const r2Key = `files/${chat}/${id}`
  const sha256 = hex(await crypto.subtle.digest('SHA-256', body))
  expect(await files.reserveOutput({ id, chatId: chat, turnId, path, name: path.split('/').pop()!, r2Key, nowMs: ++n, bytes: body.length }, 50)).toBe(true)
  await files.putBytes(r2Key, body, sha256, contentType)
  await files.completeOutput(id, { contentType, bytes: body.length, sha256 })
  return { id, path, sha256 }
}
const saved = async (...a: Parameters<typeof sent>) => {
  const f = await sent(...a)
  await files.confirm(a[4] ?? chatId, a[3] ?? TURN, f.path, f.sha256, ++n)
  return f
}
/** Pictures an image model made in one call of the turn, saved as `makeImages` saves them. */
async function made(count: number, draft = false): Promise<string[]> {
  const slots = Array.from({ length: count }, () => {
    const id = newFileId()
    return { id, chatId, turnId: TURN, path: `outputs/${id}.png`, name: `${id}.png`, r2Key: `files/${chatId}/${id}`, nowMs: ++n }
  })
  expect(await files.reserveImages(slots, { model: 'meta/muse-image-2.0', call: `i_${++n}`, draft }, { perTurn: 50, answerBytes: 1e9, perDay: 1000, dayFrom: 0 })).toBe(true)
  for (const s of slots) {
    const body = await picture()
    const sha256 = hex(await crypto.subtle.digest('SHA-256', body))
    await files.putBytes(s.r2Key, body, sha256, 'image/png')
    await files.completeOutput(s.id, { contentType: 'image/png', bytes: body.length, sha256, width: 400, height: 500 })
    await files.confirm(chatId, TURN, s.path, sha256, ++n)
  }
  return slots.map(s => s.id)
}

/** `told`: the choice as stored when the chat is told of it, which is all it's told. */
function world() {
  const rpc = new FakeEgressRpc()
  const told: { results: string[]; drafts: string[] }[] = []
  // As the chat's agent object does it while the turn runs (core-ingest.ts).
  rpc.chooseImages = async (turnId, results) => {
    const c = await files.choose(chatId, turnId, results, ++n)
    const stored = await files.chosenOf(chatId, turnId)
    told.push({ results: stored.results.map(f => f.id), drafts: stored.drafts.sort() })
    return { results: c.results.map(f => ({ id: f.id, name: f.name })), drafts: c.drafts.length }
  }
  const d: ChooseDeps = { files, rpc, log: () => undefined }
  return { rpc, told, choose: (...images: string[]) => chooseImages({ chatId, turnId: TURN }, images, d) }
}
const picks = async () => Object.fromEntries((await db.prepare('SELECT id, pick FROM chat_files WHERE chat_id = ?').bind(chatId).all<{ id: string; pick: number | null }>()).results.map(r => [r.id, r.pick]))
const states = async () => (await db.prepare('SELECT path, state, pick FROM chat_files WHERE chat_id = ? ORDER BY created_at_ms, id').bind(chatId).all()).results
const listed = async () => (await library.page({ deleted: false, limit: 100, before: null })).rows.map(r => r.id)
const found = async () => (await library.find({ words: [], types: null, limit: 100 })).rows.map(r => r.id)

describe('the Library gains the results and nothing else (failures 1 and 6)', () => {
  it('fifteen tries and eight finished pictures from the agent\'s folder: the eight, and the chat is told once, with all eight saved', async () => {
    const tries = [...await made(10), ...await made(5)]
    expect((await listed()).sort()).toEqual([...tries].sort())
    const finals = await Promise.all(Array.from({ length: 8 }, async (_, i) => sent(`outputs/final-${i}.png`, await picture())))
    const order = [3, 0, 1, 2, 7, 6, 5, 4].map(i => finals[i]!)
    const w = world()
    expect(await w.choose(...order.map(f => f.path))).toEqual({ results: order.map(f => ({ id: f.id, name: f.path.slice('outputs/'.length) })), drafts: 15 })
    expect((await listed()).sort()).toEqual(finals.map(f => f.id).sort())
    expect((await found()).sort()).toEqual(finals.map(f => f.id).sort())
    expect(w.told).toEqual([{ results: order.map(f => f.id), drafts: [...tries].sort() }])
    // No file is announced by itself, as the runner's or a made picture's save is.
    expect(w.rpc.calls).toEqual([])
  })

  it('with nothing chosen, every file has no value and is listed, as one from before there was a choice', async () => {
    const all = [...await made(3), (await saved('outputs/chart.png', await picture())).id]
    expect(Object.values(await picks())).toEqual([null, null, null, null])
    expect((await listed()).sort()).toEqual([...all].sort())
    expect((await files.savedById(all[0]!))).not.toHaveProperty('pick')
  })

  it('a file the agent saved and did not list keeps no value, and so does a picture that came after the choice', async () => {
    const [a] = await made(2)
    const report = await saved('outputs/report.pdf', await picture(), 'application/pdf')
    await world().choose(a!)
    const [late] = await made(1)
    expect(await picks()).toMatchObject({ [a!]: 1, [report.id]: null, [late!]: null })
  })

  it('pictures made for a file start as drafts, and one of them can still be chosen', async () => {
    const [own] = await made(1)
    const [forFile, other] = await made(2, true)
    expect(await listed()).toEqual([own])
    await world().choose(forFile!, own!)
    expect(await picks()).toEqual({ [forFile!]: 1, [own!]: 2, [other!]: 0 })
  })
})

describe('a draft is still its task\'s file (failure 2)', () => {
  it('its owner opens it and the trash holds it, and nobody reads it who could not before', async () => {
    const [draft, result] = await made(2)
    await world().choose(result!)
    expect(await listed()).toEqual([result])
    expect((await library.live(draft!, { person: OWNER }))?.id).toBe(draft)
    expect((await files.savedById(draft!))?.ownerId).toBe(OWNER)
    const at = { actorId: OWNER, requestId: 'req-draft', nowMs: 5 }
    expect(await library.delete([{ id: draft!, ifRev: 1 }], at)).toHaveProperty('ok')
    // A person can find what was deleted, to put it back.
    expect((await library.page({ deleted: true, limit: 10, before: null })).rows.map(r => r.id)).toEqual([draft])

    await db.prepare("INSERT INTO customer_data_reads (at_ms, member_id, chat_id, turn_id, tool, customer_id) VALUES (0, ?, ?, ?, 'customer_lookup', '7001')").bind(OWNER, chatId, TURN).run()
    expect(await library.live(result!)).toBeNull()
    expect(await library.byId(draft!)).toBeNull()
  })
})

describe('a file that was chosen and then deleted', () => {
  it('is still its answer\'s result in the history, marked deleted, and a restore gives it its place back', async () => {
    const [draft, first, second] = await made(3)
    await world().choose(first!, second!)
    const at = { actorId: OWNER, requestId: 'req-result', nowMs: 5 }
    const shown = async () => {
      const turns = savedOfTurnsStmt(chatId, stmt('SELECT ?', TURN))
      return Object.fromEntries((await db.prepare(turns.sql).bind(...turns.params).all<TurnFileRow>()).results.map(turnFileOf).map(f => [f.fileId, [f.pick, f.deleted]]))
    }
    const gone = await library.delete([{ id: first!, ifRev: 1 }, { id: second!, ifRev: 1 }], at)
    if (!('ok' in gone)) throw new Error('not deleted')
    expect(await shown()).toEqual({ [draft!]: [0, undefined], [first!]: [1, true], [second!]: [2, true] })
    // No draft is listed in its place.
    expect(await listed()).toEqual([])
    expect(await library.restore([{ id: first!, ifRev: gone.ok.find(f => f.id === first)!.rev }], { ...at, requestId: 'req-back' })).toHaveProperty('ok')
    expect(await shown()).toEqual({ [draft!]: [0, undefined], [first!]: [1, undefined], [second!]: [2, true] })
    expect(await listed()).toEqual([first])
  })
})

describe('only this answer\'s pictures (failure 3)', () => {
  it('refuses what it can\'t show, says which, and saves and marks nothing', async () => {
    const [mine] = await made(1)
    const final = await sent('outputs/final.png', await picture())
    const earlier = await saved('outputs/earlier.png', await picture(), 'image/png', `t_${'E'.repeat(22)}`)
    const other = await newChat()
    const theirs = await saved('outputs/theirs.png', await picture(), 'image/png', TURN, other)
    const report = await saved('outputs/report.pdf', await picture(), 'application/pdf')
    const attached = await files.saveInput({ chatId, name: 'photo.png', createdBy: OWNER, nowMs: 1, request: new Request('https://files.test/', { method: 'POST', body: await picture(), headers: { 'content-length': String((await picture()).length) } }) })
    if ('refused' in attached) throw new Error(attached.refused)
    const before = await states()
    const w = world()
    expect(await w.choose(final.path, earlier.id, theirs.id, attached.id, newFileId(), 'outputs/gone.png', 'outputs/earlier.png')).toMatchObject({ refused: 'not_found', images: [earlier.id, theirs.id, attached.id, expect.any(String), 'outputs/gone.png', 'outputs/earlier.png'] })
    expect(await w.choose(mine!, report.id)).toEqual({ refused: 'not_a_picture', images: [report.id] })
    expect(await w.choose(mine!, final.path, mine!)).toEqual({ refused: 'twice', images: [mine] })
    expect(await w.choose(final.id, final.path)).toEqual({ refused: 'twice', images: [final.path] })
    expect(await states()).toEqual(before)
    expect((await files.savedById(theirs.id))).not.toHaveProperty('pick')
    expect(w.told).toEqual([])
  })

  it('a call whose turn was stopped first says so, and leaves everything as it was', async () => {
    const [a] = await made(2)
    const final = await sent('outputs/final.png', await picture())
    const rpc = new FakeEgressRpc()
    rpc.chooseImages = async () => ({ refused: 'stopped' })
    expect(await chooseImages({ chatId, turnId: TURN }, [a!, final.path], { files, rpc, log: () => undefined })).toEqual({ refused: 'stopped' })
    expect((await states()).map(r => [r.state, r.pick])).toEqual([['saved', null], ['saved', null], ['pending', null]])
  })

  it('a file that is gone by the time of the write fails the choice, and none is marked', async () => {
    const [a] = await made(2)
    await expect(files.choose(chatId, TURN, [(await files.savedById(a!))!, { path: 'outputs/gone.png', sha256: 'x' }].map(f => ({ path: f.path, sha256: f.sha256, size: null })), ++n)).rejects.toThrow('a chosen file is gone')
    expect(Object.values(await picks())).toEqual([null, null])
  })

  it('a picture a newer one of its path replaced is not named by its old id, and the two are never both named', async () => {
    const old = await saved('outputs/final.png', await picture())
    const edited = await sent('outputs/final.png', await picture())
    expect(await world().choose(old.id, edited.path)).toEqual({ refused: 'twice', images: [edited.path] })
    await files.confirm(chatId, TURN, edited.path, edited.sha256, ++n)
    expect(await world().choose(old.id)).toEqual({ refused: 'not_found', images: [old.id] })
    expect(Object.values(await picks())).toEqual([null, null])
  })
})

describe('a second choice (failure 4)', () => {
  it('replaces the first: what it leaves out is a draft, made by a model or not', async () => {
    const [a, b, c] = await made(3)
    const final = await sent('outputs/final.png', await picture())
    const w = world()
    await w.choose(a!, final.path, b!)
    expect(await w.choose(c!, a!)).toEqual({ results: [c, a].map(id => ({ id, name: `${id}.png` })), drafts: 2 })
    expect(await picks()).toEqual({ [c!]: 1, [a!]: 2, [b!]: 0, [final.id]: 0 })
    expect(w.told.at(-1)!.drafts).toEqual([b, final.id].sort())
  })
})

describe('a chosen picture from the agent\'s folder (failure 5)', () => {
  it('sent again unchanged at the run\'s end, it is still one file, in its place', async () => {
    const body = await picture()
    const final = await sent('outputs/final.png', body)
    await world().choose(final.path)
    const again = await sent('outputs/final.png', body)
    expect(await files.confirm(chatId, TURN, again.path, again.sha256, ++n)).toMatchObject({ id: final.id, pick: 1 })
    expect(await states()).toEqual([{ path: final.path, state: 'saved', pick: 1 }])
  })

  it('changed after it was chosen, the new one takes its place and the old one is a draft', async () => {
    const [a] = await made(1)
    const final = await sent('outputs/final.png', await picture())
    await world().choose(a!, final.path)
    const edited = await sent('outputs/final.png', await picture())
    expect(await files.confirm(chatId, TURN, edited.path, edited.sha256, ++n)).toMatchObject({ id: edited.id, pick: 2 })
    // A repeat of the confirm, as after a lost reply, changes nothing.
    await files.confirm(chatId, TURN, edited.path, edited.sha256, ++n)
    expect(await picks()).toEqual({ [a!]: 1, [final.id]: 0, [edited.id]: 2 })
    expect((await listed()).sort()).toEqual([a, edited.id].sort())
  })

  it('saved under the same name by a later answer, it keeps its place in this one and the new one has none', async () => {
    const final = await sent('outputs/final.png', await picture())
    await world().choose(final.path)
    const later = await saved('outputs/final.png', await picture(), 'image/png', `t_${'L'.repeat(22)}`)
    expect(await picks()).toEqual({ [final.id]: 1, [later.id]: null })
  })

  it('carries its size, so the chat can hold its shape; one that is shown turned carries none', async () => {
    const flat = await sent('outputs/flat.png', await picture())
    const turned = await sent('outputs/turned.png', await png([pngChunk('eXIf', turnedNote())]))
    await world().choose(flat.path, turned.path)
    expect(await files.savedById(flat.id)).toMatchObject({ pixels: { width: 1, height: 1 }, pick: 1 })
    expect(await files.savedById(turned.id)).not.toHaveProperty('pixels')
  })
})

/** A TIFF block that says: turn this a quarter (orientation 6). */
function turnedNote(): Uint8Array {
  return new Uint8Array([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0])
}
