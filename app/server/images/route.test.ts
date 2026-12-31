// The way out each image model takes, through `makeImages` over the migrated test D1 and R2 with a fake gate and a fake
// image service. Ways it can fail, written first: a model goes out by another's route; one whose route isn't set up is
// paid for, takes a place or stops the others; a refusal of the direct route's own key reads as every model's, or its
// picture hides a refusal of the gateway's.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { FakeEgressRpc } from '../egress/testing/harness.ts'
import { PreSendError, type ImageUpstream } from '../egress/gateway.ts'
import { newFileId } from '../files-io/bytes.ts'
import { fileStore } from '../files-io/store.ts'
import { png, tEXt } from '../files-io/testing/images.ts'
import { libraryStore } from '../files/store.ts'
import { IMAGE_MODEL_OF, IMAGE_MODELS } from '../model/image-models.ts'
import type { ImageModelKey } from '../../shared/contract/settings-table.ts'
import { NO_IMAGE_CHOICES } from '../../shared/image-models.ts'
import { dayFrom } from './day.ts'
import { makeImages, removeBackgrounds, type ImageDeps, type ImagesAsk } from './make.ts'

const db = env.DB
const files = fileStore({ db, bucket: env.FILES })
const MUSE = IMAGE_MODELS['meta/muse-image-2.0']
const FLUX = IMAGE_MODELS['black-forest-labs/flux-3.1-image']
const GPT = IMAGE_MODELS['openai/gpt-image-2.6-flare']
const SUNBURST = IMAGE_MODELS['openai/gpt-image-2.6-sunburst']
const NANO = IMAGE_MODELS['google/nano-banana-3']
const NOW = Date.UTC(2026, 11, 29, 12)
const TURN = 't_AAAAAAAAAAAAAAAAAAAAAA'

let n = 0
let chatId = ''
beforeEach(async () => {
  await db.exec('DELETE FROM chat_files')
  chatId = `chat-route-${++n}`
  await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_route', 'person', 'member', 'active', 'Mia Lund', 'mia.route@example.com', 1)").run()
  await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_route', 'Pictures', 1, 1)").bind(chatId).run()
})

/** A picture of its own: each has other bytes. */
const picture = () => png([tEXt('n', String(++n))])

interface World {
  d: ImageDeps
  rpc: FakeEgressRpc
  sent: { body: Record<string, unknown>; route: string }[]
  logs: Record<string, unknown>[]
  refusals: (string | null)[]
}
function world(upstream: (body: Record<string, unknown>) => Promise<Response>, over: Partial<ImageDeps> = {}): World {
  const rpc = new FakeEgressRpc()
  const w: World = { rpc, sent: [], logs: [], refusals: [], d: undefined as unknown as ImageDeps }
  const call: ImageUpstream = (body, init) => {
    w.sent.push({ body, route: init.route })
    return upstream(body)
  }
  w.d = {
    files, library: libraryStore({ db, bucket: env.FILES }), rpc, upstream: call, directReady: true,
    fetch: () => { throw new Error('nothing is fetched') }, ownHosts: () => [], record: async () => undefined,
    timeout: () => new AbortController().signal,
    newFileId, now: () => NOW, log: e => void w.logs.push(e), newCallId: () => 'i_1', noteRefusal: async r => void w.refusals.push(r), choices: NO_IMAGE_CHOICES,
    setInterval: () => 0 as unknown as ReturnType<typeof setInterval>, clearInterval: () => undefined, ...over,
  }
  return w
}
/** An answer of the Images API with one picture inline for each asked for. */
const pictures = async (body: Record<string, unknown>) =>
  Response.json({ created: 1, data: await Promise.all(Array.from({ length: (body.n as number | undefined) ?? 1 }, async () => ({ b64_json: btoa(String.fromCharCode(...await picture())), media_type: 'image/png' }))) })
/** An error of OpenRouter's own. */
const orError = (code: number, message: string, metadata?: Record<string, unknown>) => async () => Response.json({ error: { code, message, ...(metadata === undefined ? {} : { metadata }) } }, { status: code })
const ask = (over: Partial<ImagesAsk> = {}): ImagesAsk => ({ model: MUSE, prompt: 'A steel bottle on wet slate', count: 1, references: [], ...over })
const run = () => ({ chatId, turnId: TURN, requestId: 'req-1' })
const rows = async () => (await db.prepare('SELECT id FROM chat_files WHERE chat_id = ?').bind(chatId).all()).results
const booked = (w: World) => w.rpc.callsOf('releaseModelCall').map(c => (c.args[2] as { usage: { micro: number }; cut: boolean })).map(e => [e.usage.micro, e.cut])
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

it('Muse goes straight to OpenRouter and every other model and a cut-out through the gateway, each said in its log line', async () => {
  await lent('outputs/a.png', await picture())
  const w = world(pictures)
  madeOf(await makeImages(run(), ask(), w.d))
  for (const model of [FLUX, GPT, SUNBURST, NANO]) madeOf(await makeImages(run(), ask({ model }), w.d))
  madeOf(await removeBackgrounds(run(), ['outputs/a.png'], w.d))
  const routes = [['meta/muse-image-2', 'direct'], ['black-forest-labs/flux-3-1-image', 'gateway'], ['openai/gpt-image-2.6-flare', 'gateway'], ['openai/gpt-image-2.6-sunburst', 'gateway'], ['google/gemini-nano-banana-3', 'gateway'], ['recraft/remove-background', 'gateway']]
  expect(w.sent.map(s => [s.body.model, s.route])).toEqual(routes)
  expect(w.logs.filter(l => l.event === 'image_call')).toEqual([MUSE.id, FLUX.id, GPT.id, SUNBURST.id, NANO.id, 'recraft/remove-background'].map((model, i) => ({ event: 'image_call', model, route: routes[i]![1], asked: 1, made: 1, billed: false, ms: 0 })))
})
it('on an account not set up for it, Muse is refused before a place, the gate or the service is asked, and the others work', async () => {
  const w = world(pictures, { directReady: false })
  expect(await makeImages(run(), ask({ count: 3 }), w.d)).toEqual({ refused: 'model_not_set_up', model: 'Muse Image 2.0' })
  expect([w.sent, w.rpc.calls, await rows(), w.refusals, await files.imagesMadeSince(dayFrom(NOW))]).toEqual([[], [], [], [], 0])
  expect(madeOf(await makeImages(run(), ask({ model: FLUX }), w.d)).made).toHaveLength(1)
  expect(w.sent.map(s => s.route)).toEqual(['gateway'])
})
it('a route that turns out not to be set up when the request is made costs nothing, keeps no file and says so', async () => {
  const w = world(async () => { throw new PreSendError('the direct image route is not set up on this account') })
  expect(madeOf(await makeImages(run(), ask({ count: 2 }), w.d))).toEqual({ made: [], failed: ['setup', 'setup'] })
  expect([booked(w), await rows(), w.refusals]).toEqual([[[0, false]], [], []])
  expect(w.logs).toContainEqual({ event: 'image_call_failed', model: MUSE.id, route: 'direct', error: expect.stringContaining('PreSendError'), ms: 0 })
})
const DIRECT = Object.values(IMAGE_MODELS).filter(m => m.route === 'direct')
it("there is a model on the direct route to hold the next rules to", () => expect(DIRECT).not.toEqual([]))
it("a refusal of Muse's own key is Muse's alone, even where it's the brand's default: nothing of it is kept for Settings, and nothing is charged", async () => {
  const ownKey = [orError(401, 'User not found.'), orError(402, 'Insufficient credits. Add more using https://openrouter.ai/credits'), orError(403, 'Forbidden'), orError(403, 'Key limit exceeded', { limit_source: 'openrouter_key_limit', remedy_hint: 'x' })]
  // Held for whatever takes this route, Muse or a later model.
  for (const model of DIRECT) {
    for (const upstream of ownKey) {
      const w = world(upstream, { choices: { ...NO_IMAGE_CHOICES, default: (Object.keys(IMAGE_MODEL_OF) as ImageModelKey[]).find(k => IMAGE_MODEL_OF[k] === model.id)! } })
      expect(madeOf(await makeImages(run(), ask({ model }), w.d)).failed, model.id).toEqual(['key'])
      expect(w.refusals, model.id).toEqual([])
      expect(booked(w), model.id).toEqual([[0, false]])
    }
  }
})
it.each(DIRECT)("a key trouble $name's provider passes on isn't said to be the model's own key", async model => {
  const w = world(orError(401, 'Provider returned error', { provider_name: 'Meta', provider_code: 'invalid_api_key' }))
  expect(madeOf(await makeImages(run(), ask({ model }), w.d)).failed).toEqual(['service'])
  expect(w.refusals).toEqual([])
})
it.each(DIRECT)("a 403 with no word from OpenRouter, such as a block page, isn't blamed on $name's key", async model => {
  const w = world(async () => new Response('<html>Access denied</html>', { status: 403 }))
  expect(madeOf(await makeImages(run(), ask({ model }), w.d)).failed).toEqual(['service'])
  expect([w.refusals, booked(w)]).toEqual([[], [[0, false]]])
})
it("a Muse picture says nothing of the gateway's key: a refusal kept for Settings stays until a model on the gateway makes one", async () => {
  const w = world(pictures)
  expect(madeOf(await makeImages(run(), ask(), w.d)).made).toHaveLength(1)
  expect(w.refusals).toEqual([])
  expect(madeOf(await makeImages(run(), ask({ model: FLUX }), w.d)).made).toHaveLength(1)
  expect(w.refusals).toEqual([null])
})
