// A picture a model made and was paid for that didn't reach the chat (images/make.ts), over the migrated test D1 and R2
// with a fake gate and a fake image service whose pictures come by address, as every model here is asked to answer.
// Amounts and times are literals from the price list and the brief. Ways it can fail, written first:
//  1. the same call made again buys a new picture, or asks the gate for money, while the first can still be fetched;
//  2. an owed picture goes to another chat, another prompt or other settings, or to two calls at once;
//  3. it is fetched again without end, so its prompt can make no new picture there; or one that can never come is kept;
//  4. it holds a place of the day while it is owed, or comes in past the day's limit;
//  5. a Stop or a refusal of the money loses it while its address still gives it, or it is still taken after that;
//  6. what was written of it stays in R2 with no file.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { FakeEgressRpc } from '../egress/testing/harness.ts'
import type { ImageUpstream } from '../egress/gateway.ts'
import { newFileId } from '../files-io/bytes.ts'
import { fileStore } from '../files-io/store.ts'
import { png, tEXt } from '../files-io/testing/images.ts'
import { libraryStore } from '../files/store.ts'
import { IMAGE_MODELS } from '../model/image-models.ts'
import { NO_IMAGE_CHOICES } from '../../shared/image-models.ts'
import { dayFrom } from './day.ts'
import { makeImages, removeBackgrounds, type ImageDeps, type ImagesAsk, type ImagesMade, type ImagesRefused } from './make.ts'

const db = env.DB
const files = fileStore({ db, bucket: env.FILES })
const MUSE = IMAGE_MODELS['meta/muse-image-2.0']
const NOW = Date.UTC(2026, 11, 29, 12)
const HOUR = 3_600_000
const TURN = 't_AAAAAAAAAAAAAAAAAAAAAA'
const ONE_IP = { Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] }
const PICS = 'https://pics.provider.example/'

let n = 0
let chatId = ''
const newChat = async (id: string) => void await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_img', 'Pictures', 1, 1)").bind(id).run()
beforeEach(async () => {
  await db.exec('DELETE FROM chat_files')
  chatId = `chat-owed-${++n}`
  await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_img', 'person', 'member', 'active', 'Mia Lund', 'mia@example.com', 1)").run()
  await newChat(chatId)
})

/** A picture of its own: each has other bytes. */
const picture = () => png([tEXt('n', String(++n))])
const dataUrl = (b: Uint8Array) => `data:image/png;base64,${btoa(String.fromCharCode(...b))}`

interface World { d: ImageDeps; rpc: FakeEgressRpc; sent: Record<string, unknown>[]; fetched: string[]; logs: Record<string, unknown>[]; now: number }
/**
 * A world whose model answers each picture by an address of its own (`name` of the request, then its place in the
 * answer), and where the download of an address answers 502 the first `misses(address)` times it is tried.
 */
function world(misses: (address: string) => number = () => 0, over: Partial<ImageDeps> = {}, name: (body: Record<string, unknown>, i: number) => string = (_b, i) => String(i)): World {
  const rpc = new FakeEgressRpc()
  const w: World = { rpc, sent: [], fetched: [], logs: [], now: NOW, d: undefined as unknown as ImageDeps }
  const tried = new Map<string, number>()
  const upstream: ImageUpstream = async body => {
    w.sent.push(body)
    const i = w.sent.length - 1
    return Response.json({ data: Array.from({ length: (body.n as number | undefined) ?? 1 }, (_, k) => ({ url: `${PICS}${name(body, i)}-${k}.png` })) })
  }
  w.d = {
    files, library: libraryStore({ db, bucket: env.FILES }), rpc, upstream, directReady: true,
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.startsWith('https://cloudflare-dns.com/')) return Response.json(ONE_IP)
      w.fetched.push(url)
      const nth = tried.get(url) ?? 0
      tried.set(url, nth + 1)
      return nth < misses(url) ? new Response('down', { status: 502 }) : new Response(await picture())
    }) as typeof fetch,
    ownHosts: () => ['app.brand.example'], record: async () => undefined, timeout: () => new AbortController().signal,
    newFileId, now: () => w.now, log: e => void w.logs.push(e), newCallId: () => 'i_1', noteRefusal: async () => undefined, choices: NO_IMAGE_CHOICES,
    setInterval: () => 0 as unknown as ReturnType<typeof setInterval>, clearInterval: () => undefined, ...over,
  }
  return w
}
/** A world where the download of the first picture made fails once, and no other does. */
const lostFirst = (over: Partial<ImageDeps> = {}) => world(at => (at === `${PICS}0-0.png` ? 1 : 0), over)

const ask = (over: Partial<ImagesAsk> = {}): ImagesAsk => ({ model: MUSE, prompt: 'A steel bottle on wet slate', count: 1, references: [], ...over })
const run = (chat = chatId) => ({ chatId: chat, turnId: TURN, requestId: 'req-1' })
const done = (r: ImagesMade | ImagesRefused): ImagesMade => {
  if ('refused' in r) throw new Error(`refused: ${r.refused}`)
  return r
}
/** Of a call's pictures in order: whether each was only fetched. */
const again = (r: ImagesMade | ImagesRefused) => done(r).made.map(m => m.again === true)
const notSaved = (over: Record<string, unknown> = {}) => ({ n: 1, name: expect.stringMatching(/-[0-9a-f]{6}-1$/) as string, why: 'unsaved', ...over })
const owed = async () => (await db.prepare('SELECT ai_source, state, turn_id, bytes, created_at_ms FROM chat_files WHERE chat_id = ? AND ai_source IS NOT NULL ORDER BY ai_source').bind(chatId).all<Record<string, string | number | null>>()).results
const saved = async () => (await db.prepare("SELECT ai_model, turn_id, content_type FROM chat_files WHERE chat_id = ? AND state = 'saved'").bind(chatId).all<Record<string, string | null>>()).results
/** What the gate was asked for, call by call, and what was booked with it. */
const admitted = (w: World) => w.rpc.callsOf('admitModelCall').map(c => (c.args[2] as { micro: number }).micro)
const booked = (w: World) => w.rpc.callsOf('releaseModelCall').map(c => (c.args[2] as { usage: { micro: number } }).usage.micro)

describe('the same call made again (failures 1 and 3)', () => {
  it('fetches the picture that was paid for: the model and the gate are asked nothing, and it is saved as the turn\'s own', async () => {
    const w = lostFirst()
    expect(await makeImages(run(), ask(), w.d)).toEqual({ made: [], failed: [notSaved({ owed: true })] })
    expect(booked(w)).toEqual([10_000])
    expect(await owed()).toEqual([{ ai_source: `${PICS}0-0.png`, state: 'pending', turn_id: null, bytes: 0, created_at_ms: NOW }])
    const before = w.rpc.calls.length
    const second = done(await makeImages(run(), ask(), w.d))
    expect(second).toEqual({ made: [{ fileId: expect.any(String) as string, name: expect.stringMatching(/-1\.jpg$/) as string, bytes: expect.any(Number) as number, contentType: 'image/png', again: true }], failed: [] })
    expect(w.sent).toHaveLength(1)
    // Of the gate, nothing: the chat is told of the place and the file, and that is all.
    expect(w.rpc.calls.slice(before).map(c => c.method)).toEqual(['imagesNoted', 'emitTurnFile'])
    expect(w.fetched).toEqual([`${PICS}0-0.png`, `${PICS}0-0.png`])
    expect(w.logs).toContainEqual({ event: 'image_fetched_again', model: 'meta/muse-image-2.0' })
    expect([admitted(w), booked(w)]).toEqual([[10_000], [10_000]])
    expect(await saved()).toEqual([{ ai_model: 'meta/muse-image-2.0', turn_id: TURN, content_type: 'image/png' }])
    expect(await owed()).toEqual([])
  })
  it('fetches it once: one that does not come then either is given up, and only the call after that buys a new one', async () => {
    const w = world(at => (at === `${PICS}0-0.png` ? 2 : 0))
    await makeImages(run(), ask(), w.d)
    expect(await makeImages(run(), ask(), w.d)).toEqual({ made: [], failed: [notSaved()] })
    expect([w.sent.length, await owed(), await saved()]).toEqual([1, [], []])
    expect(again(await makeImages(run(), ask(), w.d))).toEqual([false])
    expect([w.sent.length, admitted(w), booked(w)]).toEqual([2, [10_000, 10_000], [10_000, 10_000]])
  })
  it('with two of three not saved, asking for the two fetches both and buys nothing', async () => {
    const w = world(at => (at.endsWith('-2.png') ? 0 : 1))
    const first = done(await makeImages(run(), ask({ count: 3 }), w.d))
    expect([first.made.length, first.failed.map(f => [f.n, f.why, f.owed])]).toEqual([1, [[1, 'unsaved', true], [2, 'unsaved', true]]])
    expect(again(await makeImages(run(), ask({ count: 2 }), w.d))).toEqual([true, true])
    expect([w.sent.length, admitted(w), booked(w)]).toEqual([1, [30_000], [30_000]])
    expect(await saved()).toHaveLength(3)
  })
  it('in a call for more, takes its place: only the others are asked of the model and of the gate', async () => {
    const w = lostFirst()
    await makeImages(run(), ask(), w.d)
    expect(again(await makeImages(run(), ask({ count: 3 }), w.d))).toEqual([true, false, false])
    expect(w.sent.map(s => s.n)).toEqual([1, 2])
    expect([admitted(w), booked(w)]).toEqual([[10_000, 20_000], [10_000, 20_000]])
  })
  it('a save that failed here is owed as a lost download is', async () => {
    let fails = 1
    const putBytes: typeof files.putBytes = async (...a) => {
      if (fails-- > 0) throw new Error('R2 is down')
      return files.putBytes(...a)
    }
    const w = world(() => 0, { files: { ...files, putBytes } })
    expect(await makeImages(run(), ask(), w.d)).toEqual({ made: [], failed: [notSaved({ owed: true })] })
    expect(w.logs).toContainEqual(expect.objectContaining({ event: 'image_save_failed' }))
    expect(again(await makeImages(run(), ask(), w.d))).toEqual([true])
    expect([w.sent.length, booked(w)]).toEqual([1, [10_000]])
  })
  it('what could not be fetched again is not kept: bytes that are no picture, an address that is not fetched here, a picture in the answer itself', async () => {
    const page = world()
    const usual = page.d.fetch
    page.d.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith(PICS) ? new Response('<html>gone</html>') : usual(input, init))) as typeof fetch
    const inside = world(() => 0, { upstream: async () => Response.json({ data: [{ url: 'https://127.0.0.1/a.png' }] }) })
    const inline = world(() => 0, {
      upstream: async () => Response.json({ data: [{ b64_json: btoa(String.fromCharCode(...await picture())) }] }),
      files: { ...files, putBytes: async () => { throw new Error('R2 is down') } },
    })
    for (const w of [page, inside, inline]) expect(await makeImages(run(), ask(), w.d)).toEqual({ made: [], failed: [notSaved()] })
    expect(await owed()).toEqual([])
  })
})

describe('whose it is (failure 2)', () => {
  it('is not given to another prompt, other settings or another chat: each of those buys its own', async () => {
    const w = lostFirst()
    await makeImages(run(), ask(), w.d)
    await newChat(`${chatId}-b`)
    for (const other of [() => makeImages(run(), ask({ prompt: 'A steel bottle on dry slate' }), w.d), () => makeImages(run(), ask({ aspect: '4:5' }), w.d), () => makeImages(run(`${chatId}-b`), ask(), w.d)]) {
      expect(again(await other())).toEqual([false])
    }
    expect([w.sent.length, booked(w)]).toEqual([4, [10_000, 10_000, 10_000, 10_000]])
    expect(await owed()).toHaveLength(1)
    expect(again(await makeImages(run(), ask(), w.d))).toEqual([true])
    expect(w.fetched.at(-1)).toBe(`${PICS}0-0.png`)
  })
  it('two of the same call at once: one fetches it, and the other buys its own', async () => {
    const w = lostFirst()
    await makeImages(run(), ask(), w.d)
    const both = await Promise.all([makeImages(run(), ask(), w.d), makeImages(run(), ask(), w.d)])
    expect(both.flatMap(again).sort()).toEqual([false, true])
    expect([w.sent.length, booked(w)]).toEqual([2, [10_000, 10_000]])
  })
  it('a cut-out is owed by the picture it is of: asked for alone it is fetched, and the other one costs nothing more', async () => {
    const [a, b] = [await picture(), await picture()]
    for (const [path, body] of [['outputs/a.png', a], ['outputs/b.png', b]] as const) {
      const id = newFileId()
      await files.reserveOutput({ id, chatId, turnId: TURN, path, name: path.slice(8), r2Key: `files/${chatId}/${id}`, nowMs: NOW + ++n }, 50)
      await files.putBytes(`files/${chatId}/${id}`, body, undefined, 'image/png')
      await files.completeOutput(id, { contentType: 'image/png', bytes: body.length, sha256: 'a'.repeat(64) })
    }
    const of = (body: Record<string, unknown>) => ((body.input_references as { image_url: { url: string } }[])[0]!.image_url.url === dataUrl(a) ? 'a' : 'b')
    const w = world(at => (at === `${PICS}a-0.png` ? 1 : 0), {}, of)
    const first = done(await removeBackgrounds(run(), ['outputs/a.png', 'outputs/b.png'], w.d))
    expect([first.made.length, first.failed]).toEqual([1, [notSaved({ input: 'outputs/a.png', owed: true })]])
    expect(again(await removeBackgrounds(run(), ['outputs/a.png'], w.d))).toEqual([true])
    expect([w.sent.length, booked(w)]).toEqual([2, [20_000]])
  })
})

describe('the limits and the money (failures 4 and 5)', () => {
  it('holds no place of the day while it is owed, and comes only while the day has one for it', async () => {
    const w = lostFirst({ choices: { ...NO_IMAGE_CHOICES, perDay: 1 } })
    await makeImages(run(), ask(), w.d)
    expect(await files.imagesMadeSince(dayFrom(NOW))).toBe(0)
    // Another picture takes the day's one place.
    expect(again(await makeImages(run(), ask({ prompt: 'A mug' }), w.d))).toEqual([false])
    expect(await makeImages(run(), ask(), w.d)).toEqual({ refused: 'day_limit', perDay: 1, left: 0 })
    expect(await owed()).toHaveLength(1)
    // A call the limit lets through finds it still there.
    w.d.choices = { ...NO_IMAGE_CHOICES, perDay: 2 }
    expect(again(await makeImages(run(), ask(), w.d))).toEqual([true])
    expect(await files.imagesMadeSince(dayFrom(NOW))).toBe(2)
  })
  it('a call refused its money leaves it owed, and a call for it alone needs none', async () => {
    const w = lostFirst()
    await makeImages(run(), ask(), w.d)
    w.rpc.admitAnswer = { refused: 'cap_reached' }
    expect(await makeImages(run(), ask({ count: 2 }), w.d)).toEqual({ refused: 'spending_limit' })
    expect([w.sent.length, (await owed()).map(o => [o.ai_source, o.created_at_ms])]).toEqual([1, [[`${PICS}0-0.png`, NOW]]])
    expect(again(await makeImages(run(), ask(), w.d))).toEqual([true])
    expect(admitted(w)).toEqual([10_000, 10_000])
    expect(booked(w)).toEqual([10_000])
  })
  it('a Stop before it reached the chat leaves it owed from when it was made, as often as that happens, with nothing left in R2', async () => {
    const w = world()
    const keys: string[] = []
    w.rpc.emitTurnFile = async () => {
      keys.push(...(await db.prepare('SELECT r2_key FROM chat_files WHERE chat_id = ?').bind(chatId).all<{ r2_key: string }>()).results.map(r => r.r2_key))
      return false
    }
    const stopped = { made: [], failed: [{ n: 1, name: expect.any(String) as string, why: 'stopped', owed: true }] }
    expect(await makeImages(run(), ask(), w.d)).toEqual(stopped)
    w.now = NOW + HOUR
    expect(await makeImages(run(), ask(), w.d)).toEqual(stopped)
    expect(await owed()).toEqual([{ ai_source: `${PICS}0-0.png`, state: 'pending', turn_id: null, bytes: 0, created_at_ms: NOW }])
    expect(keys).toHaveLength(2)
    for (const key of keys) expect(await env.FILES.head(key)).toBeNull()
    w.rpc.emitTurnFile = async () => true
    expect(again(await makeImages(run(), ask(), w.d))).toEqual([true])
    expect([w.sent.length, booked(w)]).toEqual([1, [10_000]])
  })
  it('is owed for 20 hours from when it was made: after that its address gives nothing, and the same call buys a new one', async () => {
    const [late, inTime] = [lostFirst(), lostFirst()]
    await makeImages(run(), ask(), late.d)
    late.now = NOW + 20 * HOUR + 1
    expect(again(await makeImages(run(), ask(), late.d))).toEqual([false])
    expect(late.sent).toHaveLength(2)
    await db.exec('DELETE FROM chat_files')
    await makeImages(run(), ask(), inTime.d)
    inTime.now = NOW + 20 * HOUR
    expect(again(await makeImages(run(), ask(), inTime.d))).toEqual([true])
    expect(inTime.sent).toHaveLength(1)
  })
})
