// A vector model's pictures, which are SVG files, through `makeImages` over the migrated test D1 and R2 with a fake gate and
// a fake image service. Ways it can fail, written first: a file is kept with a script, a handler or an outside address in
// it, by either way a picture comes (its address, or inline); its row tells of what came and not of what was kept, or gives
// the wrong shape; it's booked at another price; an SVG from a model that makes none, one too large or a web page is kept.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { FakeEgressRpc } from '../egress/testing/harness.ts'
import { newFileId } from '../files-io/bytes.ts'
import { fileStore } from '../files-io/store.ts'
import { libraryStore } from '../files/store.ts'
import { IMAGE_MODELS, type ImageModel } from '../model/image-models.ts'
import { NO_IMAGE_CHOICES } from '../../shared/image-models.ts'
import { makeImages, type ImageDeps } from './make.ts'

const db = env.DB
const files = fileStore({ db, bucket: env.FILES })
const VECTOR = IMAGE_MODELS['recraft/recraft-v4.1-vector']
const FLUX = IMAGE_MODELS['black-forest-labs/flux-3.1-image']
const NS = 'xmlns="http://www.w3.org/2000/svg"'
const HOSTILE = `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><svg ${NS} viewBox="0 0 1344 768" onload="alert(1)"><script>alert(2)</script>`
  + '<foreignObject><iframe src="https://x.example/"/></foreignObject><style>.a{fill:url(https://x.example/f)}</style><image href="https://x.example/p.png"/>'
  + '<a href="javascript:alert(3)"><path onclick="alert(4)" fill="#1F4D3A" d="M0 0h9v9z"/></a><animate attributeName="href" to="javascript:alert(5)"/></svg>'

let n = 0
let chatId = ''
beforeEach(async () => {
  await db.exec('DELETE FROM chat_files')
  chatId = `chat-vector-${++n}`
  await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_vector', 'person', 'member', 'active', 'Mia Lund', 'mia.vector@example.com', 1)").run()
  await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_vector', 'Marks', 1, 1)").bind(chatId).run()
})

/** One picture asked of `model`, whose answer is `body` (by default at an address, as OpenRouter gives it). */
async function made(body: string, { model = VECTOR as ImageModel, way = 'address' as 'address' | 'inline' | 'data', cost = undefined as number | undefined } = {}) {
  const rpc = new FakeEgressRpc()
  const sent: { body: Record<string, unknown>; route: string }[] = []
  const d: ImageDeps = {
    files, library: libraryStore({ db, bucket: env.FILES }), rpc, directReady: true, choices: NO_IMAGE_CHOICES,
    upstream: async (asked, init) => {
      sent.push({ body: asked, route: init.route })
      return Response.json({ data: [{ ...(way === 'inline' ? { b64_json: btoa(body) } : { url: way === 'data' ? `data:image/svg+xml;base64,${btoa(body)}` : 'https://pictures.example/1' }), media_type: 'image/svg+xml' }], ...(cost === undefined ? {} : { usage: { cost } }) })
    },
    fetch: (async (input: RequestInfo | URL) => String(input).startsWith('https://cloudflare-dns.com/')
      ? Response.json({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] }) : new Response(body)) as typeof fetch,
    ownHosts: () => [], record: async () => undefined, timeout: () => new AbortController().signal,
    newFileId, now: () => Date.UTC(2026, 11, 29, 12), log: () => undefined, newCallId: () => 'i_1', noteRefusal: async () => undefined,
    setInterval: () => 0 as unknown as ReturnType<typeof setInterval>, clearInterval: () => undefined,
  }
  const r = await makeImages({ chatId, turnId: 't_AAAAAAAAAAAAAAAAAAAAAA' }, { model, prompt: 'A leaf mark', count: 1, references: [] }, d)
  if ('refused' in r) throw new Error(`refused: ${r.refused}`)
  const row = await db.prepare('SELECT id, name, state, bytes, sha256, content_type, ai_model, r2_key FROM chat_files WHERE chat_id = ?').bind(chatId).first<Record<string, string | number>>()
  return {
    sent, row, made: r.made, failed: r.failed.map(f => f.why),
    held: rpc.callsOf('admitModelCall').map(c => (c.args[2] as { micro: number }).micro),
    booked: rpc.callsOf('releaseModelCall').map(c => (c.args[2] as { usage: { micro: number } }).usage.micro),
  }
}

it.each([['at an address', 'address'], ['inline', 'inline'], ['in a data: address', 'data']] as const)('an SVG that comes %s is cleaned, then kept as an SVG file of its own shape, at 8 cents', async (_how, way) => {
  const r = await made(HOSTILE, { way })
  expect(r.failed).toEqual([])
  expect(r.sent.map(s => [s.body.model, s.body.output_format, s.route])).toEqual([['recraft/recraft-v4.1-vector', 'svg', 'gateway']])
  expect([r.held, r.booked]).toEqual([[80_000], [80_000]])
  const kept = await (await env.FILES.get(r.row!.r2_key as string))!.text()
  expect(kept).toBe(`<svg ${NS} viewBox="0 0 1344 768"><style>.a{fill:none}</style><image/><a><path fill="#1F4D3A" d="M0 0h9v9z"/></a></svg>`)
  const bytes = new TextEncoder().encode(kept)
  const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('')
  expect(r.row).toMatchObject({ state: 'saved', content_type: 'image/svg+xml', ai_model: 'recraft/recraft-v4.1-vector', bytes: bytes.length, sha256 })
  expect(r.row!.name).toMatch(/^a-leaf-mark-[0-9a-f]{6}-1\.svg$/)
  expect(r.made).toEqual([{ fileId: r.row!.id, name: r.row!.name, bytes: bytes.length, contentType: 'image/svg+xml' }])
  expect(await files.savedById(r.row!.id as string)).toMatchObject({ image: { model: 'Recraft V4.1 Vector', width: 1344, height: 768 } })
})

it('is booked at what the answer says it billed', async () => {
  expect(await made(`<svg ${NS}/>`, { cost: 0.06 })).toMatchObject({ failed: [], held: [80_000], booked: [60_000] })
})

it.each([
  ['an SVG from a model that makes none', `<svg ${NS}/>`, FLUX],
  ['an SVG over 5 MiB', `<svg ${NS}><desc>${'a'.repeat(5_242_880)}</desc></svg>`, VECTOR],
  ['an SVG over 5 MiB once its text is escaped again', `<svg ${NS}><desc>${'& '.repeat(1_000_000)}</desc></svg>`, VECTOR],
  ['a web page from the vector model', '<html><script>alert(1)</script></html>', VECTOR],
])('%s is not kept', async (_what, body, model) => {
  expect(await made(body, { model })).toMatchObject({ made: [], failed: ['unsaved'], row: null })
})
