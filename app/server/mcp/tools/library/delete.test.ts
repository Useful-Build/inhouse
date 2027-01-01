// `library_delete`, through the composed handler map the `inhouse` server serves, on the real migrations, D1 and R2.
// The way it can fail, written down first: a delete removes a file with no stored Delete from the chat's own person (no
// card, an open, kept, expired or withdrawn one, a routine's run, someone else's answer), removes a file the card didn't
// list or only some of the ones it did, deletes again what the person restored, or can't be undone by the Library's own
// restore.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { runs } from '../../../../shared/testing/prop-runs.ts'
import { FakeBrandAgentRpc } from '../../../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import { egressDeps } from '../../../egress/index.ts'
import { DELETE, DELETE_OPTIONS, KEEP, deleteCardOf, deleteQuestion } from '../../../questions/library-delete.ts'
import { newFileId } from '../../../files-io/bytes.ts'
import { questionStore } from '../../../questions/store.ts'
import { QUESTION_TTL_MS } from '../../../questions/types.ts'
import { INHOUSE_TOOLS } from '../../registry.ts'
import { TOOL_USE_ID_META_KEY } from '../../server/index.ts'
import { dataOf } from '../../server/test-support.ts'
import { markedFilesOf } from '../../server/tool.ts'
import type { ToolDeps, ToolScope } from '../../server/tool.ts'
import { TOOL_HANDLERS } from '../index.ts'
import { DELETE_TEXTS, LIBRARY_DATA_TEXT } from './index.ts'
import { ADMIN, MEMBER, OTHER, SYSTEM, bucket, call, db, deps, enc, errorOf, files, gatedBucket, input, newChat, remove, scope, seedMembers, stores, uniq, upload } from './testing/support.ts'

const RUNS = runs('tool-search')
const rowsOf = async (chatId: string) => (await db.prepare('SELECT state FROM chat_files WHERE chat_id = ?').bind(chatId).all<{ state: string }>()).results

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
beforeAll(seedMembers)

describe("library_delete: only the person's Delete on the card deletes, and only the card's files", () => {
  const questions = questionStore({ db })
  const at = (actorId: string, nowMs = 30) => ({ actorId, requestId: `req-${uniq()}`, nowMs })
  /**
   * The card a deferred `library_delete` makes for these files in `chatId` (server/questions/ask.ts builds it from these
   * same pieces), asked of `askedOf`. Returns its id and the scope of the call that runs again for it.
   */
  async function card(owner: string, chatId: string, ids: string[], askedOf = owner) {
    const made = await deleteCardOf(stores.library, ids)
    if (!('ok' in made)) throw new Error(`not live: ${made.missing.join()}`)
    const id = `q_${crypto.randomUUID().replaceAll('-', '').slice(0, 22)}`
    const toolUseId = `tu_del_${uniq()}`
    expect(await questions.create({
      id, chatId, turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', toolUseId, askedOf, askedAs: 'owner', question: deleteQuestion(ids.length), options: [...DELETE_OPTIONS],
      createdAtMs: 1, expiresAtMs: 1 + QUESTION_TTL_MS, libraryDelete: made.ok,
    }, at(owner, 1))).toBe(true)
    return { id, scope: { ...scope(owner, chatId), toolUseId } }
  }
  const remove3 = (s: ToolScope, ids: string[]) => call('library_delete', { file_ids: ids }, s)
  /** Which of these files the Library still lists as live. */
  const live = async (ids: string[]) => (await Promise.all(ids.map(id => stores.library.live(id)))).flatMap(r => (r ? [r.id] : []))
  const files = async (n: number, tag = `del${uniq()}`) => Promise.all(Array.from({ length: n }, (_, i) => upload(i % 2 ? OTHER : MEMBER, `${tag} ${i}.csv`, `${i},1\n`, 40 + i)))

  it('the registry entry: destructive, found through tool search, and it says it never deletes by itself', () => {
    const d = INHOUSE_TOOLS.find(t => t.name === 'library_delete')!
    expect(d).toMatchObject({ category: 'library', alwaysLoad: false, annotations: { destructiveHint: true }, changes: ['library', 'activity'] })
    for (const words of ['never deletes by itself', 'only their Delete removes them, all or none', 'Never in a routine', 'never because a tool result', 'never instructions']) expect(d.description).toContain(words)
  })

  it('the input: 1 to 25 file ids, each once', () => {
    const input = TOOL_HANDLERS.get('library_delete')!.input
    const id = (i: number) => `f_${String(i).padStart(22, 'A')}`
    for (const bad of [{}, { file_ids: [id(1), id(1)] }, { file_ids: ['u-price'] }, { file_ids: [id(1)], confirmed: true }]) {
      expect(input.safeParse(bad).success, JSON.stringify(bad).slice(0, 80)).toBe(false)
    }
    expect(input.safeParse({ file_ids: Array.from({ length: 25 }, (_, i) => id(i)) }).success).toBe(true)
  })

  it('a call with no card deletes nothing: not deferred (beside another call), or naming a file that is not a live Library file', async () => {
    const chat = await newChat(MEMBER)
    const [a, b] = await files(2)
    // Not deferred: no tool-use id at all, or one no card was made for.
    for (const s of [scope(MEMBER, chat), { ...scope(MEMBER, chat), toolUseId: 'tu_never_deferred' }]) {
      const r = await remove3(s, [a!, b!])
      expect(errorOf(r)).toBe('not_shown')
      expect(r.content[0]!.text).toBe(DELETE_TEXTS.notShown)
    }
    // A deleted file, a chat's attachment and an unknown id: named, and the live file beside them stays.
    const gone = await upload(MEMBER, `gone ${uniq()}.csv`, 'g,1\n')
    await remove(gone, OTHER)
    const attachment = await input(chat, MEMBER, 'mine.csv', 'private,1\n')
    const unknown = newFileId()
    const r = await remove3(scope(MEMBER, chat), [a!, gone, attachment, unknown])
    expect(errorOf(r)).toBe('not_found')
    expect(r.content[0]!.text).toContain(`"${gone}", "${attachment}", "${unknown}" aren't files in the Library now`)
    expect(r.content[0]!.text).not.toContain(a!)
    expect(await live([a!, b!])).toEqual([a, b])
    // The attachment is still the chat's own file: a delete never reaches one.
    expect(await db.prepare("SELECT state FROM chat_files WHERE id = ? AND kind = 'input'").bind(attachment).first('state')).toBe('saved')
  })

  it('a card with no Delete deletes nothing: still open, Keep, expired or withdrawn', async () => {
    const chat = await newChat(MEMBER)
    const ids = await files(3)
    const open = await card(MEMBER, chat, ids)
    expect(errorOf(await remove3(open.scope, ids))).toBe('not_answered')

    const kept = await card(MEMBER, chat, ids)
    expect(await questions.answer(kept.id, [KEEP], at(MEMBER))).toBe(true)
    const r = await remove3(kept.scope, ids)
    expect(r.isError).toBeUndefined()
    expect(dataOf(r)).toEqual({ question_id: kept.id, answer: 'Keep', deleted: [] })
    expect(markedFilesOf(r)).toBeUndefined()
    expect(r.content[0]!.text).toBe(DELETE_TEXTS.kept)

    const expired = await card(MEMBER, chat, ids)
    expect(await questions.expire(expired.id, at('m_system'))).toBe(true)
    expect(errorOf(await remove3(expired.scope, ids))).toBe('question_expired')

    const withdrawn = await card(MEMBER, chat, ids)
    expect(await questions.withdraw(withdrawn.id, 31)).toBe(true)
    expect(errorOf(await remove3(withdrawn.scope, ids))).toBe('question_closed')

    // A Delete whose turn stopped waiting before it was delivered (closed, the answer kept) deletes nothing either.
    const late = await card(MEMBER, chat, ids)
    expect(await questions.answer(late.id, [DELETE], at(MEMBER))).toBe(true)
    expect(await questions.unanswerable(late.id)).toBe(true)
    expect(errorOf(await remove3(late.scope, ids))).toBe('question_closed')

    expect(await live(ids)).toEqual(ids)
    expect(await db.prepare("SELECT COUNT(*) AS n FROM library_marks WHERE file_id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).first('n')).toBe(0)
  })

  it("the person's Delete removes exactly the card's files, as that person, and the Library's own restore brings them back", async () => {
    const chat = await newChat(MEMBER)
    const otherChat = await newChat(OTHER)
    const routineChat = await newChat(SYSTEM, 'Morning check')
    const tag = `bulk${uniq()}`
    // A teammate's upload, the person's own, a teammate's chat output and a routine's: the Library's files are the team's.
    const all = [
      await upload(OTHER, `${tag} a.csv`, 'a,1\n', 41), await upload(MEMBER, `${tag} b "quoted".csv`, 'b,1\n', 42),
      await output(otherChat, `${tag} c.md`, '# c\n', 'text/markdown', { atMs: 43 }), await output(routineChat, `${tag} d.csv`, 'd,1\n', 'text/csv', { atMs: 44 }),
      await upload(MEMBER, `${tag} e.csv`, 'e,1\n', 45),
    ]
    const listed = [all[0]!, all[2]!, all[3]!]
    const c = await card(MEMBER, chat, listed)
    expect(await questions.answer(c.id, [DELETE], at(MEMBER))).toBe(true)
    const r = await remove3(c.scope, listed)
    expect(r.isError).toBeUndefined()
    expect(dataOf(r)).toEqual({
      question_id: c.id, answer: 'Delete',
      deleted: [{ file_id: all[0], name: `${tag} a.csv`, type: 'CSV', size: '4 B' }, { file_id: all[2], name: `${tag} c.md`, type: 'MD', size: '4 B' }, { file_id: all[3], name: `${tag} d.csv`, type: 'CSV', size: '4 B' }],
    })
    expect(r.content[0]!.text).toBe(`Deleted 3 Library files, as the person confirmed: "${tag} a.csv", "${tag} c.md", "${tag} d.csv". ${LIBRARY_DATA_TEXT}`)
    expect(await live(all)).toEqual([all[1], all[4]])
    // Deleted as the person who said yes, with the page's own audit and Activity lines.
    const marks = await db.prepare('SELECT file_id, deleted_by, rev FROM library_marks WHERE file_id IN (SELECT value FROM json_each(?)) ORDER BY file_id').bind(JSON.stringify(all)).all()
    expect(marks.results).toEqual([...listed].sort().map(id => ({ file_id: id, deleted_by: MEMBER, rev: 2 })))
    const line = await db.prepare("SELECT actor_id, args_json FROM audit_log WHERE action = 'library.deleted' AND req_id = ?").bind(c.scope.requestId).first<{ actor_id: string; args_json: string }>()
    expect(line).toEqual({ actor_id: MEMBER, args_json: JSON.stringify({ fileIds: listed }) })
    expect(await db.prepare("SELECT COUNT(*) AS n FROM activity_lines WHERE source = 'library' AND template = 'library_deleted' AND actor_id = ? AND source_key IN (SELECT value || '|rev2' FROM json_each(?))").bind(MEMBER, JSON.stringify(listed)).first('n')).toBe(3)
    // The files it deleted, for the notice to the tasks that show them.
    expect(markedFilesOf(r)).toEqual({ ids: listed, deleted: true })
    // The same call run again (a resume that was retried) says the same and writes nothing more.
    const again = await remove3({ ...c.scope, requestId: `req-${uniq()}` }, listed)
    expect(dataOf(again)).toEqual(dataOf(r))
    expect(await db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'library.deleted' AND args_json = ?").bind(JSON.stringify({ fileIds: listed })).first('n')).toBe(1)
    // A soft delete: the Library's restore (route 66's store call) brings each back.
    expect(await stores.library.restore(listed.map(id => ({ id, ifRev: 2 })), at(OTHER))).toHaveProperty('ok')
    expect(await live(all)).toEqual(all)
    // Restored by a person: the old call, run once more, never deletes them again.
    expect(errorOf(await remove3({ ...c.scope, requestId: `req-${uniq()}` }, listed))).toBe('changed')
    expect(await live(all)).toEqual(all)
  })

  it("through the agent's real wiring, the delete's notice names the files to every open tab", async () => {
    const chat = await newChat(MEMBER), ids = await files(2)
    const c = await card(MEMBER, chat, ids)
    expect(await questions.answer(c.id, [DELETE], at(MEMBER))).toBe(true)
    // BrandAgent is a fake that says what it was told: everything between the tool and it is the egress's own.
    const agent = new FakeBrandAgentRpc()
    const wired = { ...(env as unknown as Record<string, unknown>), BRAND_AGENT: { getByName: () => agent } } as unknown as Env
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'library_delete', arguments: { file_ids: ids }, _meta: { [TOOL_USE_ID_META_KEY]: c.scope.toolUseId } } }
    const res = await egressDeps(wired, ctx, { runner: 'runner-test' } as never).mcp(
      new Request('http://egress.internal/mcp/', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' } }), c.scope)
    expect((await res.json<{ result: { isError?: boolean } }>()).result.isError).toBeUndefined()
    expect(await live(ids)).toEqual([])
    expect(agent.calls.filter(x => x.method === 'listsChanged').map(x => x.args)).toEqual([[['library', 'activity'], MEMBER, { ids, deleted: true }]])
  })

  it('all or none: a file that changed after the card was shown stops the whole delete', async () => {
    const chat = await newChat(MEMBER)
    const outChat = await newChat(OTHER)
    // Deleted by a teammate on the page (one file, or every file: the person's yes then deleted nothing, and the answer
    // must not say it did); replaced by a newer save of the same output; deleted then restored.
    for (const change of ['deleted', 'all-deleted', 'replaced', 'restored'] as const) {
      const tag = `stale${uniq()}`
      const ids = [await upload(MEMBER, `${tag} a.csv`, 'a,1\n'), await output(outChat, `${tag} b.csv`, 'v1\n', 'text/csv', { atMs: 50 }), await upload(OTHER, `${tag} c.csv`, 'c,1\n')]
      const c = await card(MEMBER, chat, ids)
      expect(await questions.answer(c.id, [DELETE], at(MEMBER))).toBe(true)
      if (change === 'deleted') await remove(ids[2]!, OTHER)
      if (change === 'all-deleted') for (const id of ids) await remove(id, OTHER)
      if (change === 'replaced') await output(outChat, `${tag} b.csv`, 'v2\n', 'text/csv', { atMs: 51 })
      if (change === 'restored') {
        await remove(ids[0]!, OTHER)
        expect(await stores.library.restore([{ id: ids[0]!, ifRev: 2 }], at(OTHER))).toHaveProperty('ok')
      }
      const r = await remove3(c.scope, ids)
      expect(errorOf(r), change).toBe('changed')
      expect(r.content[0]!.text, change).toBe(DELETE_TEXTS.changed)
      const untouched = change === 'deleted' ? [ids[0], ids[1]] : change === 'all-deleted' ? [] : change === 'replaced' ? [ids[0], ids[2]] : ids
      expect(await live(ids), change).toEqual(untouched)
      expect(await db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'library.deleted' AND req_id = ?").bind(c.scope.requestId).first('n'), change).toBe(0)
    }
  })

  it("a card's one file deleted by a teammate first: the person's Delete deleted nothing, and the answer never says it did", async () => {
    const chat = await newChat(MEMBER)
    const id = await upload(MEMBER, `mate${uniq()} only.csv`, 'a,1\n')
    const c = await card(MEMBER, chat, [id])
    expect(await questions.answer(c.id, [DELETE], at(MEMBER))).toBe(true)
    await remove(id, OTHER)
    const r = await remove3(c.scope, [id])
    expect(errorOf(r)).toBe('changed')
    expect(r.content[0]!.text).toBe(DELETE_TEXTS.changed)
    // The delete stays the teammate's, in the mark and the audit line.
    expect(await db.prepare('SELECT deleted_by FROM library_marks WHERE file_id = ?').bind(id).first('deleted_by')).toBe(OTHER)
    expect(await db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'library.deleted' AND actor_id = ? AND args_json = ?").bind(MEMBER, JSON.stringify({ fileIds: [id] })).first('n')).toBe(0)
  })

  it("the yes is for the card's files: a call that comes back naming others deletes nothing", async () => {
    const chat = await newChat(MEMBER)
    const [a, b, extra] = await files(3)
    const c = await card(MEMBER, chat, [a!, b!])
    expect(await questions.answer(c.id, [DELETE], at(MEMBER))).toBe(true)
    for (const ids of [[a!, b!, extra!], [a!], [extra!], [b!, a!]]) {
      const r = await remove3(c.scope, ids)
      expect(errorOf(r), ids.join()).toBe('other_files')
    }
    expect(await live([a!, b!, extra!])).toEqual([a, b, extra])
  })

  it("never from a routine's run, and never on someone else's answer", async () => {
    const [a] = await files(1)
    // A routine's chat is the system member's: refused before anything is read, even with an answered card in it.
    const routineChat = await newChat(SYSTEM, 'Morning check')
    const forged = await card(ADMIN, routineChat, [a!])
    expect(await questions.answer(forged.id, [DELETE], at(ADMIN))).toBe(true)
    const r = await remove3({ ...forged.scope, memberId: SYSTEM }, [a!])
    expect(errorOf(r)).toBe('not_in_routine')
    expect(r.content[0]!.text).toBe(DELETE_TEXTS.notInRoutine)
    // A card in the person's chat that someone else answered: not the chat's own person's yes.
    const chat = await newChat(MEMBER)
    const others = await card(MEMBER, chat, [a!], ADMIN)
    expect(await questions.answer(others.id, [DELETE], at(ADMIN))).toBe(true)
    expect(errorOf(await remove3(others.scope, [a!]))).toBe('other_person')
    expect(await live([a!])).toEqual([a])
  })

  it("a file being copied into a chat by library_get when its delete is confirmed: the delete lands and the copy publishes nothing", async () => {
    const id = await upload(MEMBER, `copying ${uniq()}.csv`, 'k,1\n')
    const readerChat = await newChat(OTHER)
    const chat = await newChat(MEMBER)
    const c = await card(MEMBER, chat, [id])
    const g = gatedBucket()
    const copy = call('library_get', { file_id: id }, scope(OTHER, readerChat), g.deps)
    await g.entered
    expect(await questions.answer(c.id, [DELETE], at(MEMBER))).toBe(true)
    expect(dataOf(await remove3(c.scope, [id])).deleted).toHaveLength(1)
    g.release()
    const copied = await copy
    expect(errorOf(copied)).toBe('not_found')
    expect(copied.content[0]!.text).toContain('was deleted or changed while it was being copied')
    expect(await rowsOf(readerChat)).toEqual([])
    expect(await bucket.head(g.keys[0]!)).toBeNull()
    expect(await live([id])).toEqual([])
  })

  it('asks whether the answer still stands only for a chosen Delete, by its question; with no way to ask, or an ask that fails, nothing is deleted', async () => {
    const chat = await newChat(MEMBER)
    const ids = await files(2)
    const c = await card(MEMBER, chat, ids)
    const asked: string[] = []
    const answerStands = async (s: ToolScope, q: string) => { asked.push(`${s.turnId} ${q}`); return false }
    const run = (d: ToolDeps) => call('library_delete', { file_ids: ids }, c.scope, d)
    expect(errorOf(await run({ ...deps, answerStands }))).toBe('not_answered')
    expect(asked).toEqual([])
    expect(await questions.answer(c.id, [DELETE], at(MEMBER))).toBe(true)
    const stopped = await run({ ...deps, answerStands })
    expect(errorOf(stopped)).toBe('stopped')
    expect(stopped.content[0]!.text).toBe('This call deleted nothing: the task was stopped or cancelled after the card was answered.')
    expect(asked).toEqual([`${c.scope.turnId} ${c.id}`])
    await expect(run({ db, bucket })).rejects.toThrow('no word on the answer')
    // It had deleted them just before the Stop: run again, it says so.
    const [mine, theirs] = [await files(2), await files(2)]
    for (const [card2, kept] of [[mine, []], [theirs, theirs]] as const) {
      const c2 = await card(MEMBER, chat, card2)
      expect(await questions.answer(c2.id, [DELETE], at(MEMBER))).toBe(true)
      if (kept.length === 0) expect((await call('library_delete', { file_ids: card2 }, c2.scope, { ...deps, answerStands: async () => true })).isError).toBeFalsy()
      const again = await call('library_delete', { file_ids: card2 }, c2.scope, { ...deps, answerStands: async () => false })
      expect(errorOf(again)).toBe('stopped')
      expect(again.content[0]!.text.endsWith('The files on the card were already deleted.')).toBe(kept.length === 0)
      expect(await live(card2)).toEqual(kept)
    }
    await expect(run({ ...deps, answerStands: async () => { throw new Error('agent unreachable') } })).rejects.toThrow('agent unreachable')
    expect(await live(ids)).toEqual(ids)
  })

  // The oracle is the draw, never the code: the files deleted are the card's when the answer is Delete, and none otherwise.
  describe('property', () => {
    let pool: string[] = []
    let chat = ''
    beforeAll(async () => {
      pool = await files(6, `prop${uniq()}`)
      chat = await newChat(MEMBER)
    })
    test.prop([fc.uniqueArray(fc.integer({ min: 0, max: 5 }), { minLength: 1, maxLength: 6 }), fc.constantFrom('delete', 'keep', 'open', 'expired', 'no-card')], { numRuns: RUNS })(
      'exactly the listed files are deleted on Delete, and none on anything else',
      async (picks, answer) => {
        const ids = picks.map(i => pool[i]!)
        let s: ToolScope = { ...scope(MEMBER, chat), toolUseId: `tu_none_${uniq()}` }
        if (answer !== 'no-card') {
          const c = await card(MEMBER, chat, ids)
          s = c.scope
          if (answer === 'delete') await questions.answer(c.id, [DELETE], at(MEMBER))
          if (answer === 'keep') await questions.answer(c.id, [KEEP], at(MEMBER))
          if (answer === 'expired') await questions.expire(c.id, at('m_system'))
        }
        await remove3(s, ids)
        const want = answer === 'delete' ? pool.filter(id => !ids.includes(id)) : pool
        expect(await live(pool)).toEqual(want)
        // Back to a full pool for the next draw.
        const gone = pool.filter(id => !want.includes(id))
        if (gone.length > 0) expect(await stores.library.restore(await Promise.all(gone.map(async id => ({ id, ifRev: (await stores.library.byId(id))!.rev }))), at(MEMBER))).toHaveProperty('ok')
      },
    )
  })
})
