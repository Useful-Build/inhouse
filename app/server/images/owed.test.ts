// A picture a model made and was paid for that didn't reach the chat (images/make.ts), over the migrated test D1 and R2
// with a fake gate and a fake image service whose pictures come by address, as every model here is asked to answer.
// Amounts and times are literals from the price list and the brief. Ways it can fail, written first:
//  1. the same call made again buys a new picture, or asks the gate for money, while the first can still be fetched;
//  2. an owed picture goes to another chat, another prompt or other settings, or to two calls at once;
//  3. it is fetched again without end, so its prompt can make no new picture there; one try that failed, or a Stop,
//     gives it up while its address still works; or one that can never come is kept;
//  4. it holds a place of the day while it is owed, or comes in past the day's limit;
//  5. a Stop or a refusal of the money loses it while its address still gives it, or it is still taken after that;
//  6. what was written of it stays in R2 with no file, or failing to take that back loses the picture;
//  7. it is kept only when its call ends, so a Worker that ends first loses it.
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
const FLUX = IMAGE_MODELS['black-forest-labs/flux-3.1-image']
const VECTOR = IMAGE_MODELS['recraft/recraft-v4.1-vector']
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

interface World { d: ImageDeps; rpc: FakeEgressRpc; sent: Record<string, unknown>[]; fetched: string[]; logs: Record<string, unknown>[]; now: number; /** What an address gives, when not a picture of its own. */ file?: string }
/**
 * A world whose model answers each picture by an address of its own (`name` of the request, then its place in the
 * answer), and where the `nth` download of an address answers with `status(address, nth)`: the picture on a 200.
 */
function world(status: (address: string, nth: number) => number = () => 200, over: Partial<ImageDeps> = {}, name: (body: Record<string, unknown>, i: number) => string = (_b, i) => String(i)): World {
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
      const answer = status(url, nth)
      return answer === 200 ? new Response(w.file ?? await picture()) : new Response('no', { status: answer })
    }) as typeof fetch,
    ownHosts: () => ['app.brand.example'], record: async () => undefined, timeout: () => new AbortController().signal,
    newFileId, now: () => w.now, log: e => void w.logs.push(e), newCallId: () => 'i_1', noteRefusal: async () => undefined, choices: NO_IMAGE_CHOICES,
    setInterval: () => 0 as unknown as ReturnType<typeof setInterval>, clearInterval: () => undefined, ...over,
  }
  return w
}
const FIRST = `${PICS}0-0.png`
/** The first `times` downloads of this address answer `status`, and every other download gives its picture. */
const failing = (address: string, times: number, status = 502) => (at: string, nth: number) => (at === address && nth < times ? status : 200)
/** A world where the download of the first picture made fails once, and no other does. */
const lostFirst = (over: Partial<ImageDeps> = {}) => world(failing(FIRST, 1), over)

const ask = (over: Partial<ImagesAsk> = {}): ImagesAsk => ({ model: MUSE, prompt: 'A steel bottle on wet slate', count: 1, references: [], ...over })
const run = (chat = chatId) => ({ chatId: chat, turnId: TURN, requestId: 'req-1' })
const done = (r: ImagesMade | ImagesRefused): ImagesMade => {
  if ('refused' in r) throw new Error(`refused: ${r.refused}`)
  return r
}
/** Of a call's pictures in order: whether each was only fetched. */
const again = (r: ImagesMade | ImagesRefused) => done(r).made.map(m => m.again !== undefined)
const notSaved = (over: Record<string, unknown> = {}) => ({ n: 1, name: expect.stringMatching(/-[0-9a-f]{6}-1$/) as string, why: 'unsaved', ...over })
const owed = async () => (await db.prepare('SELECT ai_source, state, turn_id, bytes, created_at_ms FROM chat_files WHERE chat_id = ? AND ai_source IS NOT NULL ORDER BY ai_source').bind(chatId).all<Record<string, string | number | null>>()).results
const saved = async () => (await db.prepare("SELECT ai_model, turn_id, content_type FROM chat_files WHERE chat_id = ? AND state = 'saved'").bind(chatId).all<Record<string, string | null>>()).results
/** What the gate was asked for, call by call, and what was booked with it. */
const admitted = (w: World) => w.rpc.callsOf('admitModelCall').map(c => (c.args[2] as { micro: number }).micro)
const booked = (w: World) => w.rpc.callsOf('releaseModelCall').map(c => (c.args[2] as { usage: { micro: number } }).usage.micro)

describe('the same call made again (failures 1 and 3)', () => {
  it('fetches the picture that was paid for: the model and the gate are asked nothing, and it is saved as the turn\'s own', async () => {
    const w = lostFirst()
    const first = done(await makeImages(run(), ask(), w.d))
    expect(first).toEqual({ made: [], failed: [notSaved({ owed: true })] })
    expect(booked(w)).toEqual([10_000])
    expect(await owed()).toEqual([{ ai_source: FIRST, state: 'pending', turn_id: null, bytes: 0, created_at_ms: NOW }])
    const before = w.rpc.calls.length
    const second = done(await makeImages(run(), ask(), w.d))
    // Under the name the person saw on the place that stayed empty, not one of this call's own.
    expect(second).toEqual({ made: [{ fileId: expect.any(String) as string, name: `${first.failed[0]!.name}.png`, bytes: expect.any(Number) as number, contentType: 'image/png', again: true }], failed: [] })
    expect(w.sent).toHaveLength(1)
    // Of the gate, nothing: the chat is told of the place and the file, and that is all.
    expect(w.rpc.calls.slice(before).map(c => c.method)).toEqual(['imagesNoted', 'emitTurnFile'])
    expect(w.fetched).toEqual([`${PICS}0-0.png`, `${PICS}0-0.png`])
    expect(w.logs).toContainEqual({ event: 'image_fetched_again', model: 'meta/muse-image-2.0' })
    expect([admitted(w), booked(w)]).toEqual([[10_000], [10_000]])
    expect(await saved()).toEqual([{ ai_model: 'meta/muse-image-2.0', turn_id: TURN, content_type: 'image/png' }])
    expect(await owed()).toEqual([])
  })
  it('an address that only fails for now keeps it: the third try brings it, with nothing bought in between', async () => {
    const w = world(failing(FIRST, 3))
    await makeImages(run(), ask(), w.d)
    for (const _ of [1, 2]) expect(await makeImages(run(), ask(), w.d)).toEqual({ made: [], failed: [notSaved({ owed: true, again: true })] })
    expect(again(await makeImages(run(), ask(), w.d))).toEqual([true])
    expect([w.sent.length, admitted(w), booked(w)]).toEqual([1, [10_000], [10_000]])
  })
  it('keeps the name the person first saw through every try, so a Retry of any place that stayed empty names the picture that came', async () => {
    const w = world(failing(FIRST, 3))
    const { name } = done(await makeImages(run(), ask(), w.d)).failed[0]!
    const kept = () => db.prepare('SELECT name, path FROM chat_files WHERE chat_id = ?').bind(chatId).all()
    for (const _ of [1, 2]) {
      expect(done(await makeImages(run(), ask(), w.d)).failed.map(f => f.name)).toEqual([name])
      // No bytes yet to say its type, so no ending.
      expect((await kept()).results).toEqual([{ name, path: `outputs/${name}` }])
    }
    expect(done(await makeImages(run(), ask(), w.d)).made.map(m => m.name)).toEqual([`${name}.png`])
    expect((await kept()).results).toEqual([{ name: `${name}.png`, path: `outputs/${name}.png` }])
    expect(w.rpc.callsOf('emitTurnFile').map(c => c.args[1])).toEqual([`outputs/${name}.png`])
  })
  it('an SVG a vector model made is fetched again as the SVG it is, cleaned, with nothing new charged', async () => {
    const w = lostFirst()
    w.file = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" onload="alert(1)"><script>alert(2)</script><path d="M0 0h8v8z"/></svg>'
    const first = done(await makeImages(run(), ask({ model: VECTOR }), w.d))
    expect(first).toEqual({ made: [], failed: [notSaved({ owed: true })] })
    const second = done(await makeImages(run(), ask({ model: VECTOR }), w.d))
    expect(second).toEqual({ made: [{ fileId: expect.any(String) as string, name: `${first.failed[0]!.name}.svg`, bytes: expect.any(Number) as number, contentType: 'image/svg+xml', again: true }], failed: [] })
    const { r2_key } = (await db.prepare("SELECT r2_key FROM chat_files WHERE chat_id = ? AND state = 'saved'").bind(chatId).first<{ r2_key: string }>())!
    const kept = await (await env.FILES.get(r2_key))!.text()
    expect([kept.includes('<path'), /script|onload/.test(kept)]).toEqual([true, false])
    expect([w.sent.length, admitted(w).length, booked(w).length, await owed()]).toEqual([1, 1, 1, []])
  })
  it('an SVG that cannot be made safe would come the same again: it is not kept, and asking again is a new picture', async () => {
    const w = world()
    w.file = '<!DOCTYPE svg><g/>'
    expect(await makeImages(run(), ask({ model: VECTOR }), w.d)).toEqual({ made: [], failed: [notSaved()] })
    expect(await owed()).toEqual([])
    await makeImages(run(), ask({ model: VECTOR }), w.d)
    expect([w.sent.length, admitted(w).length]).toEqual([2, 2])
  })
  it('each of two that were not saved comes back under its own name', async () => {
    const w = world((_at, nth) => (nth > 0 ? 200 : 502))
    const names = done(await makeImages(run(), ask({ count: 2 }), w.d)).failed.map(f => `${f.name}.png`)
    expect(done(await makeImages(run(), ask({ count: 2 }), w.d)).made.map(m => m.name).sort()).toEqual(names.sort())
  })
  it('is given up after 3 tries that failed, and only the call after that buys a new one', async () => {
    const w = world(failing(FIRST, 4))
    await makeImages(run(), ask(), w.d)
    for (const _ of [1, 2]) await makeImages(run(), ask(), w.d)
    // Not owed any more, and said to be one this call didn't charge for.
    expect(await makeImages(run(), ask(), w.d)).toEqual({ made: [], failed: [notSaved({ again: true })] })
    expect([w.sent.length, await owed(), await saved()]).toEqual([1, [], []])
    expect(again(await makeImages(run(), ask(), w.d))).toEqual([false])
    expect([w.sent.length, admitted(w), booked(w)]).toEqual([2, [10_000, 10_000], [10_000, 10_000]])
  })
  it('an address that says no for good is given up at once, on the first download or on a later one', async () => {
    const gone = world(failing(FIRST, 9, 404))
    expect(await makeImages(run(), ask(), gone.d)).toEqual({ made: [], failed: [notSaved()] })
    const later = world((at, nth) => (at !== FIRST || nth > 1 ? 200 : nth === 0 ? 502 : 403))
    await makeImages(run(), ask(), later.d)
    expect(await makeImages(run(), ask(), later.d)).toEqual({ made: [], failed: [notSaved({ again: true })] })
    expect(await owed()).toEqual([])
    // "Come back later" is not that no.
    const busy = world(failing(FIRST, 1, 429))
    expect(await makeImages(run(), ask(), busy.d)).toEqual({ made: [], failed: [notSaved({ owed: true })] })
  })
  it('is owed from the moment it fails, not from the end of a call that may run for minutes more', async () => {
    const w = world(failing(FIRST, 1))
    const usual = w.d.upstream
    let release = () => undefined as void
    const held = new Promise<void>(resolve => { release = resolve })
    let asked = 0
    w.d.upstream = async (body, init) => {
      if (asked++ === 1) await held
      return usual(body, init)
    }
    const going = makeImages(run(), ask({ model: FLUX, count: 2 }), w.d)
    let rows = await owed()
    for (let i = 0; i < 2000 && rows.length === 0; i++) {
      await new Promise(resolve => setTimeout(resolve, 0))
      rows = await owed()
    }
    expect(rows.map(r => r.ai_source)).toEqual([FIRST])
    release()
    const r = done(await going)
    expect([r.made.length, r.failed.map(f => [f.why, f.owed])]).toEqual([1, [['unsaved', true]]])
  })
  it('with two of three not saved, asking for the two fetches both and buys nothing', async () => {
    const w = world((at, nth) => (at.endsWith('-2.png') || nth > 0 ? 200 : 502))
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
  it('a save that failed here is owed as a lost download is, also when what was written can\'t be taken back either', async () => {
    let fails = 1
    const putBytes: typeof files.putBytes = async (...a) => {
      if (fails-- > 0) throw new Error('R2 is down')
      return files.putBytes(...a)
    }
    const w = world(undefined, { files: { ...files, putBytes, deleteBytes: async () => { throw new Error('R2 is down') } } })
    expect(await makeImages(run(), ask(), w.d)).toEqual({ made: [], failed: [notSaved({ owed: true })] })
    expect(w.logs.map(l => l.event)).toEqual(expect.arrayContaining(['image_save_failed', 'image_owed_bytes_left']))
    expect(await owed()).toHaveLength(1)
    expect(again(await makeImages(run(), ask(), w.d))).toEqual([true])
    expect([w.sent.length, booked(w)]).toEqual([1, [10_000]])
  })
  it('what could not be fetched again is not kept: bytes that are no picture, an address that is not fetched here, a picture in the answer itself', async () => {
    const page = world()
    const usual = page.d.fetch
    page.d.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith(PICS) ? new Response('<html>gone</html>') : usual(input, init))) as typeof fetch
    const inside = world(undefined, { upstream: async () => Response.json({ data: [{ url: 'https://127.0.0.1/a.png' }] }) })
    const inline = world(undefined, {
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
    expect(w.fetched.at(-1)).toBe(FIRST)
  })
  it('two of the same call at once: one fetches it, and the other buys its own', async () => {
    const w = lostFirst()
    await makeImages(run(), ask(), w.d)
    const both = await Promise.all([makeImages(run(), ask(), w.d), makeImages(run(), ask(), w.d)])
    expect(both.flatMap(again).sort()).toEqual([false, true])
    expect([w.sent.length, booked(w)]).toEqual([2, [10_000, 10_000]])
  })
  /** A picture the agent wrote in this turn, to work from. */
  const lent = async (path: string) => {
    const [id, body] = [newFileId(), await picture()]
    await files.reserveOutput({ id, chatId, turnId: TURN, path, name: path.slice(8), r2Key: `files/${chatId}/${id}`, nowMs: NOW + ++n }, 50)
    await files.putBytes(`files/${chatId}/${id}`, body, undefined, 'image/png')
    await files.completeOutput(id, { contentType: 'image/png', bytes: body.length, sha256: 'a'.repeat(64) })
    return body
  }
  it('the pictures to work from are part of what was asked: the same words over another picture buy their own', async () => {
    for (const path of ['outputs/a.png', 'outputs/b.png']) await lent(path)
    const w = lostFirst()
    await makeImages(run(), ask({ references: ['outputs/a.png'] }), w.d)
    expect(again(await makeImages(run(), ask({ references: ['outputs/b.png'] }), w.d))).toEqual([false])
    expect(again(await makeImages(run(), ask(), w.d))).toEqual([false])
    expect(again(await makeImages(run(), ask({ references: ['outputs/a.png'] }), w.d))).toEqual([true])
    expect([w.sent.length, booked(w)]).toEqual([3, [10_000, 10_000, 10_000]])
  })
  it('a cut-out is owed by the picture it is of: asked for alone it is fetched, and another picture\'s cut-out is bought', async () => {
    const a = await lent('outputs/a.png')
    await lent('outputs/b.png')
    const of = (body: Record<string, unknown>) => ((body.input_references as { image_url: { url: string } }[])[0]!.image_url.url === dataUrl(a) ? 'a' : 'b')
    const w = world(failing(`${PICS}a-0.png`, 1), {}, of)
    const first = done(await removeBackgrounds(run(), ['outputs/a.png', 'outputs/b.png'], w.d))
    expect([first.made.length, first.failed]).toEqual([1, [notSaved({ input: 'outputs/a.png', owed: true })]])
    expect(again(await removeBackgrounds(run(), ['outputs/b.png'], w.d))).toEqual([false])
    expect(again(await removeBackgrounds(run(), ['outputs/a.png'], w.d))).toEqual([true])
    expect([w.sent.length, booked(w)]).toEqual([3, [20_000, 10_000]])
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
    expect([w.sent.length, (await owed()).map(o => [o.ai_source, o.created_at_ms])]).toEqual([1, [[FIRST, NOW]]])
    expect(again(await makeImages(run(), ask(), w.d))).toEqual([true])
    expect(admitted(w)).toEqual([10_000, 10_000])
    expect(booked(w)).toEqual([10_000])
  })
  it('a Stop before it reached the chat leaves it owed from when it was made, however often: a Stop is no try, and nothing stays in R2', async () => {
    const w = world()
    const keys: string[] = []
    w.rpc.emitTurnFile = async () => {
      keys.push(...(await db.prepare('SELECT r2_key FROM chat_files WHERE chat_id = ?').bind(chatId).all<{ r2_key: string }>()).results.map(r => r.r2_key))
      return false
    }
    const first = done(await makeImages(run(), ask(), w.d))
    expect(first).toEqual({ made: [], failed: [{ n: 1, name: expect.stringMatching(/-[0-9a-f]{6}-1$/) as string, why: 'stopped', owed: true }] })
    const { name } = first.failed[0]!
    // More often than a failing address is tried.
    for (const hours of [1, 2, 3, 4]) {
      w.now = NOW + hours * HOUR
      expect(await makeImages(run(), ask(), w.d)).toEqual({ made: [], failed: [{ n: 1, name, why: 'stopped', owed: true, again: true }] })
    }
    expect(await owed()).toEqual([{ ai_source: FIRST, state: 'pending', turn_id: null, bytes: 0, created_at_ms: NOW }])
    // Its bytes had given the place their type's ending, and they are gone: it has the name it was first given.
    expect((await db.prepare('SELECT name, path FROM chat_files WHERE chat_id = ?').bind(chatId).all()).results).toEqual([{ name, path: `outputs/${name}` }])
    expect(keys).toHaveLength(5)
    for (const key of keys) expect(await env.FILES.head(key)).toBeNull()
    w.rpc.emitTurnFile = async () => true
    expect(done(await makeImages(run(), ask(), w.d)).made.map(m => [m.name, m.again])).toEqual([[`${name}.png`, true]])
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
