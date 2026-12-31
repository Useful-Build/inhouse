// The ending of a made picture's name, through `makeImages` and `removeBackgrounds` over the migrated test D1 and R2 with a
// fake gate and a fake image service. The way it can fail: a provider answers another type than it was asked for, or than
// a cut-out is thought to be, and the file is named for the one that was expected.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { FakeEgressRpc } from '../egress/testing/harness.ts'
import { newFileId } from '../files-io/bytes.ts'
import { fileStore } from '../files-io/store.ts'
import { JPEG, png, tEXt, webp } from '../files-io/testing/images.ts'
import { libraryStore } from '../files/store.ts'
import { IMAGE_MODELS } from '../model/image-models.ts'
import { NO_IMAGE_CHOICES } from '../../shared/image-models.ts'
import { makeImages, removeBackgrounds, type ImageDeps, type ImagesAsk } from './make.ts'

const db = env.DB
const files = fileStore({ db, bucket: env.FILES })
const FLUX = IMAGE_MODELS['black-forest-labs/flux-3.1-image']
const GPT = IMAGE_MODELS['openai/gpt-image-2.6-flare']
const NANO = IMAGE_MODELS['google/nano-banana-3']
const NOW = Date.UTC(2026, 11, 29, 12)
const TURN = 't_AAAAAAAAAAAAAAAAAAAAAA'

let n = 0
let chatId = ''
beforeEach(async () => {
  await db.exec('DELETE FROM chat_files')
  chatId = `chat-ending-${++n}`
  await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_ending', 'person', 'member', 'active', 'Mia Lund', 'mia.ending@example.com', 1)").run()
  await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_ending', 'Pictures', 1, 1)").bind(chatId).run()
})

/** A picture of its own: each has other bytes. */
const picture = () => png([tEXt('n', String(++n))])

function world(upstream: () => Promise<Response>): { d: ImageDeps; rpc: FakeEgressRpc } {
  const rpc = new FakeEgressRpc()
  const d: ImageDeps = {
    files, library: libraryStore({ db, bucket: env.FILES }), rpc, upstream, directReady: true,
    fetch: () => { throw new Error('nothing is fetched') }, ownHosts: () => [], record: async () => undefined,
    timeout: () => new AbortController().signal,
    newFileId, now: () => NOW, log: () => undefined, newCallId: () => 'i_1', noteRefusal: async () => undefined, choices: NO_IMAGE_CHOICES,
    setInterval: () => 0 as unknown as ReturnType<typeof setInterval>, clearInterval: () => undefined,
  }
  return { d, rpc }
}
/** An answer of the Images API with these pictures inline. It calls each a PNG, whatever its bytes are. */
const answered = (pictures: Uint8Array[]) => Response.json({ created: 1, data: pictures.map(p => ({ b64_json: btoa(String.fromCharCode(...p)), media_type: 'image/png' })) })
const ask = (over: Partial<ImagesAsk> = {}): ImagesAsk => ({ model: FLUX, prompt: 'A steel bottle on wet slate', count: 1, references: [], ...over })
const run = () => ({ chatId, turnId: TURN, requestId: 'req-1' })
const madeOf = (r: Awaited<ReturnType<typeof makeImages>>) => {
  if ('refused' in r) throw new Error(`refused: ${r.refused}`)
  return { made: r.made, failed: r.failed.map(f => f.why) }
}
/** A file the runner sent for a call: its bytes in, never confirmed (egress/files.ts PUT). */
async function lent(path: string, body: Uint8Array<ArrayBuffer>): Promise<void> {
  const id = newFileId()
  await files.reserveOutput({ id, chatId, turnId: TURN, path, name: path.split('/').at(-1)!, r2Key: `files/${chatId}/${id}`, nowMs: NOW + ++n }, 50)
  await files.putBytes(`files/${chatId}/${id}`, body, undefined, 'image/png')
  await files.completeOutput(id, { contentType: 'image/png', bytes: body.length, sha256: 'a'.repeat(64) })
}

it.each([['WebP', webp(), 'image/webp', 'webp'], ['JPEG', JPEG, 'image/jpeg', 'jpg']] as const)('%s bytes are named by their own type, whatever was asked for, in the chat, the row and the tool\'s answer', async (_type, body, contentType, ending) => {
  await lent('outputs/photo.png', await picture())
  for (const make of [
    // Asked for JPEG, for PNG, and for no type at all.
    (d: ImageDeps) => makeImages(run(), ask({ model: FLUX }), d), (d: ImageDeps) => makeImages(run(), ask({ model: GPT }), d),
    (d: ImageDeps) => makeImages(run(), ask({ model: NANO }), d), (d: ImageDeps) => removeBackgrounds(run(), ['outputs/photo.png'], d),
  ]) {
    const w = world(async () => answered([body]))
    const [m] = madeOf(await make(w.d)).made
    expect(m).toMatchObject({ name: expect.stringMatching(new RegExp(`^[a-z0-9-]+-1\\.${ending}$`)) as string, contentType })
    // The path the runner asks for the agent's copy by.
    expect(await files.currentAt(chatId, `outputs/${m!.name}`)).toMatchObject({ id: m!.fileId, name: m!.name, contentType })
    expect(w.rpc.callsOf('emitTurnFile').map(c => c.args[1])).toEqual([`outputs/${m!.name}`])
  }
})
