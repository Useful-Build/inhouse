// A picture a chat made that the Library's list leaves out (its task had read a customer's details), as a reference of
// `makeImages`, over the migrated test D1 and R2 with a fake gate and a fake image service. Ways it can fail, written
// first: the chat that made the picture can no longer work on it; another chat reaches it by its id. And one the list leaves
// out as a draft: a picture made for a file isn't one from the start; a draft can't be worked on in a later answer.
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { FakeEgressRpc } from '../egress/testing/harness.ts'
import { newFileId } from '../files-io/bytes.ts'
import { fileStore } from '../files-io/store.ts'
import { png, tEXt } from '../files-io/testing/images.ts'
import { libraryStore } from '../files/store.ts'
import { IMAGE_MODELS } from '../model/image-models.ts'
import { NO_IMAGE_CHOICES } from '../../shared/image-models.ts'
import { chooseImages } from './choose.ts'
import { makeImages, type ImageDeps, type ImagesAsk } from './make.ts'

const db = env.DB
const library = libraryStore({ db, bucket: env.FILES })
const NOW = Date.UTC(2026, 11, 29, 12)
const TURN = 't_BAAAAAAAAAAAAAAAAAAAAA'
const CHAT = 'chat-own-files'
let n = 0

/** The image service: one picture of its own for each call, and what each call sent as references. */
function world() {
  const sent: string[][] = []
  const d: ImageDeps = {
    files: fileStore({ db, bucket: env.FILES }), library, rpc: new FakeEgressRpc(), directReady: true,
    upstream: async body => {
      sent.push(((body.input_references as { image_url: { url: string } }[] | undefined) ?? []).map(r => r.image_url.url))
      return Response.json({ created: 1, data: [{ b64_json: btoa(String.fromCharCode(...await png([tEXt('n', String(++n))]))), media_type: 'image/png' }] })
    },
    fetch: () => { throw new Error('nothing is fetched') }, ownHosts: () => [], record: async () => undefined,
    timeout: () => new AbortController().signal,
    newFileId, now: () => NOW, log: () => undefined, newCallId: () => `i_${++n}`, noteRefusal: async () => undefined, choices: NO_IMAGE_CHOICES,
    setInterval: () => 0 as unknown as ReturnType<typeof setInterval>, clearInterval: () => undefined,
  }
  return { d, sent }
}
const ask = (references: string[] = []): ImagesAsk => ({ model: IMAGE_MODELS['meta/muse-image-2.0'], prompt: 'A steel bottle on wet slate', count: 1, references })

it("a picture a chat made once it had read a customer's details is still that chat's to work on, and no other chat's", async () => {
  await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_own_files', 'person', 'member', 'active', 'Mia Lund', 'mia.own@example.com', 1)").run()
  for (const id of [CHAT, `${CHAT}-b`]) await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_own_files', 'Pictures', 1, 1)").bind(id).run()
  await db.prepare("INSERT INTO customer_data_reads (at_ms, member_id, chat_id, turn_id, tool, customer_id) VALUES (?, 'm_own_files', ?, ?, 'customer_lookup', '7001')").bind(NOW - 1, CHAT, TURN).run()
  const w = world()
  const first = await makeImages({ chatId: CHAT, turnId: TURN }, ask(), w.d)
  if ('refused' in first) throw new Error(`refused: ${first.refused}`)
  const made = first.made[0]!.fileId
  // Left out of the team's list, so only the reads below can find it.
  expect(await library.live(made)).toBeNull()

  const again = await makeImages({ chatId: CHAT, turnId: TURN }, ask([made]), w.d)
  expect('refused' in again ? again : again.failed).toEqual([])
  const row = (await library.live(made, { chat: CHAT }))!
  const kept = await env.FILES.get(row.r2_key)
  expect(w.sent[1]).toEqual([`data:${row.content_type};base64,${btoa(String.fromCharCode(...new Uint8Array(await kept!.arrayBuffer())))}`])

  expect(await makeImages({ chatId: `${CHAT}-b`, turnId: TURN }, ask([made]), w.d)).toEqual({ refused: 'reference_not_found', fileIds: [made] })
  expect(w.sent).toHaveLength(2)
})

it("a picture made for a file is a draft from the start, and a draft is a later answer's to work on", async () => {
  const chatId = `${CHAT}-drafts`
  await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_own_files', 'person', 'member', 'active', 'Mia Lund', 'mia.own@example.com', 1)").run()
  await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_own_files', 'Pictures', 1, 1)").bind(chatId).run()
  const w = world()
  const turnId = 't_DRAFTAAAAAAAAAAAAAAAAA'
  const one = async (run: Parameters<typeof makeImages>[0], references: string[] = []) => {
    const r = await makeImages(run, ask(references), w.d)
    if ('refused' in r) throw new Error(`refused: ${r.refused}`)
    return r.made[0]!.fileId
  }
  const pickOf = (id: string) => db.prepare('SELECT pick FROM chat_files WHERE id = ?').bind(id).first('pick')
  const forFile = await one({ chatId, turnId, forFile: true })
  const attempt = await one({ chatId, turnId })
  const result = await one({ chatId, turnId })
  expect([await pickOf(forFile), await pickOf(attempt), await pickOf(result)]).toEqual([0, null, null])
  const files = fileStore({ db, bucket: env.FILES })
  const rpc = { chooseImages: async (of: string, results: Parameters<typeof files.choose>[2]) => {
    const c = await files.choose(chatId, of, results, NOW)
    return { results: c.results.map(f => ({ id: f.id, name: f.name })), drafts: c.drafts.length }
  } }
  expect(await chooseImages({ chatId, turnId }, [result], { files, rpc, log: () => undefined })).toMatchObject({ results: [{ id: result }], drafts: 2 })

  const next = 't_LATERAAAAAAAAAAAAAAAAA'
  for (const draft of [forFile, attempt]) expect(await one({ chatId, turnId: next }, [draft])).toMatch(/^f_/)
  expect(w.sent.slice(-2).map(s => s.length)).toEqual([1, 1])
  // A later answer leaves the earlier one's choice alone.
  expect([await pickOf(forFile), await pickOf(attempt), await pickOf(result)]).toEqual([0, 0, 1])
})
