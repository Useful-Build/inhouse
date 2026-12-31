// `makeImages` over the migrated test D1 and R2, with a fake gate and a fake image service. Amounts and texts are literals
// from the price list and the brief, never read back from the code. Ways it can fail, written first:
//  1. money: a picture is made without the gate's word, at another worst case or under another name; what is booked isn't
//     what was spent (a refused request charged, one that went out and never answered not, one never sent charged), or the
//     ledger is called some other way; the call is never closed;
//  2. the day's limit lets a 201st picture through, two calls at once pass it together, yesterday counts, or a picture
//     that failed keeps its place; the turn's own file limits are passed;
//  3. one picture's failure loses the others, or a failure isn't named; a refused prompt is sent again;
//  4. a Stop leaves requests running, a file in the Library, or a row or an object with nothing pointing to it;
//  5. a file isn't saved as the turn's own (bytes, type, hash, the model that made it), isn't there when the agent asks
//     for it, or something that isn't a picture is kept;
//  6. a reference is another person's file, goes out in another order, or is silently left out;
//  7. a picture is fetched from an address inside, over plain http, or with no record of it;
//  8. a refusal of the account isn't kept, is kept for one bad prompt or a short outage, outlives a picture that worked, or
//     carries the provider's own words.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AdmitAnswer } from '../do/brand-agent/ports.ts'
import type { ImageNotMade } from '../../shared/contract/images.ts'
import { FakeEgressRpc, until } from '../egress/testing/harness.ts'
import type { ImageUpstream } from '../egress/gateway.ts'
import { newFileId } from '../files-io/bytes.ts'
import { fileStore } from '../files-io/store.ts'
import { concat, JPEG, png, pngChunk, tEXt, webp, zlib } from '../files-io/testing/images.ts'
import { libraryStore } from '../files/store.ts'
import { IMAGE_MODELS } from '../model/image-models.ts'
import { NO_IMAGE_CHOICES } from '../../shared/image-models.ts'
import { dayFrom } from './day.ts'
import { INHOUSE_CALL_MS } from '../../runner/src/session/call-ms.ts'
import { ADMIT_MS, DOWNLOAD_MS, IMAGE_HOLD_BYTES, makeImages, pictureName, removeBackgrounds, WORK_MS, type ImageDeps, type ImagesAsk } from './make.ts'

const db = env.DB
const files = fileStore({ db, bucket: env.FILES })
const MUSE = IMAGE_MODELS['meta/muse-image-2.0']
const FLUX = IMAGE_MODELS['black-forest-labs/flux-3.1-image']
const GPT = IMAGE_MODELS['openai/gpt-image-2.6-flare']
const SUNBURST = IMAGE_MODELS['openai/gpt-image-2.6-sunburst']
const NANO = IMAGE_MODELS['google/nano-banana-3']
const NOW = Date.UTC(2026, 11, 29, 12)
const TURN = 't_AAAAAAAAAAAAAAAAAAAAAA'
const ONE_IP = { Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] }

let n = 0
let chatId = ''
beforeEach(async () => {
  await db.exec('DELETE FROM chat_files')
  chatId = `chat-img-${++n}`
  await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_img', 'person', 'member', 'active', 'Mia Lund', 'mia@example.com', 1)").run()
  await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_img', 'Pictures', 1, 1)").bind(chatId).run()
})

const dataUrl = (b: Uint8Array) => `data:image/png;base64,${btoa(String.fromCharCode(...b))}`
/** A picture of its own: each has other bytes. */
const picture = () => png([tEXt('n', String(++n))])

interface World {
  d: ImageDeps
  rpc: FakeEgressRpc
  sent: { body: Record<string, unknown>; signal: AbortSignal; meta: unknown; route: string; timeoutMs: number }[]
  fetched: string[]
  recorded: string[]
  renew: (() => void)[]
  logs: Record<string, unknown>[]
  refusals: (string | null)[]
  timers: { ms: number; fire: () => void }[]
}
function world(upstream: (body: Record<string, unknown>, signal: AbortSignal, i: number) => Promise<Response>, over: Partial<ImageDeps> = {}): World {
  const rpc = new FakeEgressRpc()
  const w: World = { rpc, sent: [], fetched: [], recorded: [], renew: [], logs: [], refusals: [], timers: [], d: undefined as unknown as ImageDeps }
  const call: ImageUpstream = (body, init) => {
    w.sent.push({ body, ...init })
    return upstream(body, init.signal, w.sent.length - 1)
  }
  w.d = {
    files, library: libraryStore({ db, bucket: env.FILES }), rpc, upstream: call, directReady: true,
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.startsWith('https://cloudflare-dns.com/')) return Response.json(ONE_IP)
      w.fetched.push(url)
      return new Response(await picture())
    }) as typeof fetch,
    ownHosts: () => ['app.brand.example'], record: async r => void w.recorded.push(`${r.verdict} ${r.host}`),
    timeout: ms => {
      const c = new AbortController()
      w.timers.push({ ms, fire: () => c.abort(new DOMException('late', 'TimeoutError')) })
      return c.signal
    },
    newFileId, now: () => NOW, log: e => void w.logs.push(e), newCallId: () => 'i_1', noteRefusal: async r => void w.refusals.push(r), choices: NO_IMAGE_CHOICES,
    setInterval: fn => w.renew.push(fn) as unknown as ReturnType<typeof setInterval>, clearInterval: () => undefined, ...over,
  }
  return w
}
/** An answer of the Images API with these pictures inline, and what it billed when it says so. */
const answered = (pictures: Uint8Array[], cost?: number) =>
  Response.json({ created: 1, data: pictures.map(p => ({ b64_json: btoa(String.fromCharCode(...p)), media_type: 'image/png' })), ...(cost === undefined ? {} : { usage: { prompt_tokens: 0, completion_tokens: 4175, total_tokens: 4175, cost } }) })
const muse = async (body: Record<string, unknown>) => answered(await Promise.all(Array.from({ length: body.n as number }, picture)))
const flux = async () => answered([await picture()])
/** An error of OpenRouter's own. */
const orError = (code: number, message: string, metadata?: Record<string, unknown>, status = code) => async () => Response.json({ error: { code, message, ...(metadata === undefined ? {} : { metadata }) } }, { status })
const refusedPrompt = orError(403, 'Provider returned error', { error_type: 'content_policy_violation' })
const refsOf = (body: Record<string, unknown>) => (body.input_references as { type: string; image_url: { url: string } }[]).map(r => r.image_url.url)
const ask = (over: Partial<ImagesAsk> = {}): ImagesAsk => ({ model: MUSE, prompt: 'A steel bottle on wet slate', count: 1, references: [], ...over })
const run = (signal?: AbortSignal) => ({ chatId, turnId: TURN, requestId: 'req-1', ...(signal ? { signal } : {}) })
const rows = async () => (await db.prepare('SELECT id, name, path, state, bytes, sha256, content_type, ai_model, turn_id, r2_key FROM chat_files WHERE chat_id = ? ORDER BY path').bind(chatId).all<Record<string, string | number>>()).results
const booked = (w: World) => w.rpc.callsOf('releaseModelCall').map(c => (c.args[2] as { usage: { micro: number }; cut: boolean })).map(e => [e.usage.micro, e.cut])
const hang = (signal: AbortSignal) => new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error)))
const madeOf = (r: Awaited<ReturnType<typeof makeImages>>) => {
  if ('refused' in r) throw new Error(`refused: ${r.refused}`)
  return { made: r.made, failed: r.failed.map(f => f.why) }
}

describe('a call that works (failures 1 and 5)', () => {
  it('is admitted at its whole price under the model\'s id, saves each picture as the turn\'s own file, and books what it spent', async () => {
    const sent: string[] = []
    const w = world(async body => {
      const res = await muse(body)
      sent.push(...((await res.clone().json()) as { data: { b64_json: string }[] }).data.map(p => `data:image/png;base64,${p.b64_json}`))
      return res
    })
    const r = madeOf(await makeImages(run(), ask({ count: 3 }), w.d))
    expect(r.failed).toEqual([])
    expect(w.sent.map(s => [s.body.model, s.body.n, s.meta])).toEqual([['meta/muse-image-2', 3, { turnId: TURN, requestId: 'req-1' }]])
    expect(w.rpc.callsOf('admitModelCall').map(c => c.args)).toEqual([[TURN, 'i_1', { model: 'meta/muse-image-2.0', inputTokens: 0, maxTokens: 0, modifiers: {}, micro: 30_000, tool: true }]])
    expect(booked(w)).toEqual([[30_000, false]])
    // Of the money's, the gate's calls only, in order.
    expect(w.rpc.calls.map(c => c.method)).toEqual(['admitModelCall', 'renewModelCall', 'imagesNoted', 'emitTurnFile', 'emitTurnFile', 'emitTurnFile', 'releaseModelCall'])
    const saved = await rows()
    expect(saved.map(x => [x.state, x.ai_model, x.content_type, x.turn_id])).toEqual(Array.from({ length: 3 }, () => ['saved', 'meta/muse-image-2.0', 'image/png', TURN]))
    expect(r.made.map(m => m.name)).toEqual(saved.map(x => x.name))
    for (const x of saved) {
      expect(x.path).toBe(`outputs/${x.name}`)
      expect(x.name).toMatch(/^a-steel-bottle-on-wet-[0-9a-f]{6}-[123]\.png$/)
      const kept = await env.FILES.get(x.r2_key as string)
      // Byte for byte what the model sent: its own AI mark (C2PA, IPTC) is in there.
      expect(sent).toContain(dataUrl(new Uint8Array(await kept!.arrayBuffer())))
      expect(await files.savedById(x.id as string)).toMatchObject({ image: { call: 'i_1', n: r.made.findIndex(m => m.fileId === x.id) + 1, model: 'Muse Image 2.0', width: 1, height: 1 } })
      expect(w.rpc.callsOf('emitTurnFile').some(c => c.args[1] === x.path && c.args[2] === x.sha256)).toBe(true)
      // What the runner's copy is asked by.
      expect((await files.currentAt(chatId, x.path as string))?.id).toBe(x.id)
    }
  })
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
  it('a large picture sent inline is kept byte for byte', async () => {
    const small = await picture()
    const large = new Uint8Array(3_000_001)
    large.set(small)
    for (let i = small.length; i < large.length; i++) large[i] = (i * 31) & 255
    let text = ''
    for (let i = 0; i < large.length; i += 0x8000) text += String.fromCharCode(...large.subarray(i, i + 0x8000))
    const w = world(async () => Response.json({ data: [{ b64_json: btoa(text) }] }))
    expect(madeOf(await makeImages(run(), ask(), w.d)).made).toHaveLength(1)
    const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', large))].map(x => x.toString(16).padStart(2, '0')).join('')
    expect((await rows()).map(x => [x.bytes, x.sha256])).toEqual([[3_000_001, sha256]])
  })
  it('a model that makes one at a time gets one request each, at most five out at once', async () => {
    let out = 0
    let most = 0
    const w = world(async () => {
      most = Math.max(most, ++out)
      await new Promise(r => setTimeout(r, 1))
      out--
      return flux()
    })
    const r = madeOf(await makeImages(run(), ask({ model: FLUX, count: 10 }), w.d))
    expect(r.made).toHaveLength(10)
    expect([w.sent.length, most]).toEqual([10, 5])
    // Held once, for all ten.
    expect(w.rpc.callsOf('admitModelCall').map(c => c.args[2])).toEqual([expect.objectContaining({ model: 'black-forest-labs/flux-3.1-image', micro: 150_000 })])
    expect(booked(w)).toEqual([[150_000, false]])
  })
  it('a model paid by the token is held at its worst and booked at the usage its answer gives', async () => {
    const w = world(async () => answered([await picture()], 0.0212))
    madeOf(await makeImages(run(), ask({ model: GPT, count: 2, quality: 'high', prompt: 'mug' }), w.d))
    expect(w.rpc.callsOf('admitModelCall')[0]!.args[2]).toMatchObject({ model: 'openai/gpt-image-2.6-flare', micro: 2 * 52_695 })
    expect(booked(w)).toEqual([[2 * 21_200, false]])
  })
  it('a Max picture is held at the most OpenAI charges for one, and has the minutes it needs, here and at the gateway', async () => {
    const w = world(async () => answered([await picture()], 0.210735))
    madeOf(await makeImages(run(), ask({ model: SUNBURST, count: 5, quality: 'max', prompt: 'mug' }), w.d))
    expect(w.rpc.callsOf('admitModelCall')[0]!.args[2]).toMatchObject({ model: 'openai/gpt-image-2.6-sunburst', micro: 5 * 210_735 })
    expect(booked(w)).toEqual([[5 * 210_735, false]])
    expect(w.sent.map(s => s.timeoutMs)).toEqual(Array(5).fill(240_000))
    expect(w.timers.filter(t => t.ms === 240_000)).toHaveLength(5)
  })
  it('more slow pictures than one call has time for are refused before any is paid for, and the same number at a quick quality is made', async () => {
    const w = world(flux)
    expect(await makeImages(run(), ask({ model: SUNBURST, count: 6, quality: 'max' }), w.d)).toEqual({ refused: 'too_slow', most: 5 })
    expect([w.sent, w.rpc.calls, await rows()]).toEqual([[], [], []])
    expect(madeOf(await makeImages(run(), ask({ model: SUNBURST, count: 6, quality: 'medium' }), w.d)).made).toHaveLength(6)
    // Ten need two rounds, each with its save in between, and both fit.
    expect(madeOf(await makeImages(run(), ask({ model: SUNBURST, count: 10, quality: 'medium' }), w.d)).made).toHaveLength(10)
    expect(w.sent.at(-1)!.timeoutMs).toBe(120_000)
    expect(ADMIT_MS + WORK_MS + DOWNLOAD_MS).toBeLessThan(INHOUSE_CALL_MS)
  })
  it('one whose answer gives no usage is booked at what was held for it, never less', async () => {
    const w = world(flux)
    madeOf(await makeImages(run(), ask({ model: NANO, prompt: 'mugs' }), w.d))
    expect(booked(w)).toEqual([[41_106, false]])
  })
  it('one request for several pictures is booked once, at what the answer says it billed', async () => {
    const w = world(async () => answered(await Promise.all([picture(), picture(), picture()]), 0.027))
    expect(madeOf(await makeImages(run(), ask({ count: 3 }), w.d)).made).toHaveLength(3)
    expect(w.rpc.callsOf('admitModelCall')[0]!.args[2]).toMatchObject({ micro: 30_000 })
    expect(booked(w)).toEqual([[27_000, false]])
  })
  it('large pictures are made three at a time and held at 16 MiB each', async () => {
    let out = 0
    let most = 0
    const w = world(async () => {
      most = Math.max(most, ++out)
      await new Promise(r => setTimeout(r, 1))
      out--
      return flux()
    })
    // The answer's 200 MiB hold 12 of them.
    const first = makeImages(run(), ask({ model: NANO, count: 10, resolution: '4K' }), w.d)
    await until(() => w.sent.length === 3)
    expect(await makeImages(run(), ask({ model: NANO, count: 3, resolution: '4K' }), w.d)).toEqual({ refused: 'answer_full' })
    expect(madeOf(await first).made).toHaveLength(10)
    expect(most).toBe(3)
  })
  it('the lease is renewed with what is spent so far', async () => {
    let go!: () => void
    const wait = new Promise<void>(r => (go = r))
    const w = world(async body => (await wait, muse(body)))
    const p = makeImages(run(), ask({ count: 2 }), w.d)
    await until(() => w.sent.length === 1)
    w.renew[0]!()
    expect(w.rpc.callsOf('renewModelCall').map(c => (c.args[2] as { micro: number }).micro)).toEqual([0, 20_000])
    go()
    await p
  })
})

describe('the gate says no (failure 1)', () => {
  it.each([
    [{ refused: 'cap_reached' }, 'spending_limit'], [{ refused: 'turn_budget' }, 'answer_limit'], [{ refused: 'job_budget' }, 'job_limit'], [{ refused: 'budget_busy' }, 'money_held'], [{ busy: true }, 'busy'],
  ] as [AdmitAnswer, string][])('%j: nothing is asked of the model, and no place is kept', async (answer, refused) => {
    const w = world(muse)
    w.rpc.admitAnswer = answer
    expect(await makeImages(run(), ask({ count: 2 }), w.d)).toEqual({ refused })
    expect(w.sent).toEqual([])
    expect(await rows()).toEqual([])
    expect(w.rpc.callsOf('releaseModelCall')).toEqual([])
  })
  it('a grant that never comes is given up on, and one that is gone at once is not used', async () => {
    const never = world(muse)
    never.rpc.admitAnswer = () => new Promise<AdmitAnswer>(() => undefined)
    const p = makeImages(run(), ask(), never.d)
    await until(() => never.timers.length === 1)
    expect(never.timers[0]!.ms).toBe(20_000)
    never.timers[0]!.fire()
    expect(await p).toEqual({ refused: 'busy' })
    // The gate is told, so the call isn't left at the head of the turn's queue.
    expect(never.rpc.callsOf('giveUpModelCall').map(c => c.args)).toEqual([[TURN, 'i_1']])
    const gone = world(muse)
    gone.rpc.renewAnswer = { gone: true }
    expect(await makeImages(run(), ask(), gone.d)).toEqual({ refused: 'busy' })
    expect([...never.sent, ...gone.sent]).toEqual([])
    expect(await rows()).toEqual([])
  })
})

describe('failures (failures 1 and 3)', () => {
  it('keeps the pictures that came, names what failed, and is not charged for one the service refused or left out', async () => {
    const w = world(async (_b, _s, i) => (i === 1 ? new Response('down', { status: 503 }) : flux()))
    const r = madeOf(await makeImages(run(), ask({ model: FLUX, count: 3 }), w.d))
    expect([r.made.length, r.failed]).toEqual([2, ['service']])
    expect(booked(w)).toEqual([[30_000, false]])
    expect((await rows()).length).toBe(2)
    const short = world(flux)
    expect(madeOf(await makeImages(run(), ask({ count: 3 }), short.d)).failed).toEqual(['service', 'service'])
    expect(booked(short)).toEqual([[10_000, false]])
  })
  it('a prompt the policy refuses is asked once per request already out and never again, free, with no file', async () => {
    const w = world(refusedPrompt)
    const r = madeOf(await makeImages(run(), ask({ model: FLUX, count: 10 }), w.d))
    expect(r).toEqual({ made: [], failed: Array(10).fill('policy') })
    expect(w.sent.length).toBe(5)
    expect(booked(w)).toEqual([[0, false]])
    expect(await rows()).toEqual([])
  })
  it.each([[402, 'setup'], [403, 'setup'], [429, 'busy'], [413, 'rejected'], [500, 'service']])('a %i answer reads as %s and is free', async (status, why) => {
    const w = world(async () => new Response('{}', { status }))
    expect(madeOf(await makeImages(run(), ask(), w.d)).failed).toEqual([why])
    expect(booked(w)).toEqual([[0, false]])
  })
  it.each([
    [402, 2052, 'Insufficient unified billing balance for this request. Your available balance is $0.00.'],
    [402, 2021, 'Insufficient balance; add money to your gateway or use BYOK'],
    [403, 2049, 'Unified billing is not enabled for this gateway.'],
    [400, 2044, 'Customer-provided provider credentials are required for this request.'],
    [429, 'insufficient_quota', 'You exceeded your current quota, please check your plan and billing details.'],
  ])('an account that can\'t pay (%i, code %s) reads as not set up: free, no place in the day, and the rest isn\'t sent', async (status, code, message) => {
    const w = world(async () => Response.json({ success: false, errors: [{ code, message }] }, { status }))
    const count = 10
    const r = madeOf(await makeImages(run(), ask({ model: IMAGE_MODELS['black-forest-labs/flux-3.1-image'], count }), w.d))
    expect(r).toEqual({ made: [], failed: Array(count).fill('setup') })
    expect(w.sent.length).toBeLessThan(count)
    expect(booked(w)).toEqual([[0, false]])
    expect(await rows()).toEqual([])
    expect(await w.d.files.imagesMadeSince(0)).toBe(0)
  })
  it.each([
    [429, 2018, 'Unified billing rate limit exceeded for this gateway.', 'busy'],
    [429, 7003, 'You exceeded your current quota, please check your plan and billing details.', 'busy'],
    [429, 7003, 'Quota exceeded for quota metric: requests per minute', 'busy'],
    [503, 7005, 'Unified billing is temporarily unavailable for this provider; retry.', 'service'],
  ])('a gateway that is only full or down for a moment (%i, code %i) can be tried again', async (status, code, message, why) => {
    const w = world(async () => Response.json({ success: false, errors: [{ code, message }] }, { status }))
    expect(madeOf(await makeImages(run(), ask(), w.d)).failed).toEqual([why])
    expect(booked(w)).toEqual([[0, false]])
  })
  it.each([[408, 7003, 'late'], [504, 7005, 'late'], [400, 2005, 'service']])('a request the provider never answered (%i, code %i) is counted whole, as one that timed out here is', async (status, code, why) => {
    const w = world(async () => Response.json({ errors: [{ code, message: 'Failed to get response from provider.' }] }, { status }))
    expect(madeOf(await makeImages(run(), ask({ count: 2 }), w.d)).failed).toEqual([why, why])
    expect(booked(w)).toEqual([[20_000, false]])
    expect(await rows()).toEqual([])
  })
  it('a request over its 60 seconds is closed and counted whole: it may have been billed', async () => {
    const w = world((_b, signal) => hang(signal))
    const p = makeImages(run(), ask({ count: 2 }), w.d)
    await until(() => w.sent.length === 1)
    w.timers.find(t => t.ms === 60_000)!.fire()
    expect(madeOf(await p)).toEqual({ made: [], failed: ['late', 'late'] })
    expect(booked(w)).toEqual([[20_000, false]])
    expect(await rows()).toEqual([])
  })
  it('an answer that is not a picture is not kept, though it was paid for', async () => {
    const w = world(async () => answered([new TextEncoder().encode('<html>no</html>')]))
    expect(madeOf(await makeImages(run(), ask(), w.d))).toEqual({ made: [], failed: ['unsaved'] })
    expect(booked(w)).toEqual([[10_000, false]])
    expect(await rows()).toEqual([])
  })
})

// OpenRouter's documented errors (its errors and limits pages). Ways these can fail: one bad prompt reads as image making that
// isn't set up, words quoted from the prompt are taken for the reason, a limit that passes reads as no credits, or a key with
// no credits is only noticed when the default model is asked.
describe("what OpenRouter's own errors mean (failures 1, 3 and 8)", () => {
  const LIMIT = (limit_source: string) => ({ limit_source, remedy_hint: 'x' })
  it.each<[string, () => Promise<Response>, ImageNotMade, string[]]>([
    ['a key it does not know', orError(401, 'User not found.'), 'setup', ['login']],
    ['no credits left', orError(402, 'Insufficient credits. Add more using https://openrouter.ai/credits'), 'setup', ['credits']],
    ['a request dearer than the balance', orError(402, 'Too much', LIMIT('openrouter_credits')), 'setup', ['credits']],
    ["the key's own cap", orError(403, 'Key limit exceeded', LIMIT('openrouter_key_limit')), 'setup', ['credits']],
    ["the account's budget", orError(403, 'Budget limit exceeded (weekly limit).', LIMIT('openrouter_guardrail_budget')), 'setup', ['credits']],
    ['too many requests out for the balance', orError(402, 'This request would exceed your available credits given your current in-flight requests.', LIMIT('openrouter_in_flight_budget')), 'busy', []],
    ['a rate limit', orError(429, 'Rate limit exceeded', { error_type: 'rate_limit_exceeded' }), 'busy', []],
    ['a limit on how often', orError(429, 'Slow down', LIMIT('openrouter_guardrail_rate_limit')), 'busy', []],
    ['a full provider', orError(529, 'Provider returned error'), 'busy', []],
    ["one provider's own key trouble, passed on", orError(401, 'Provider returned error', { provider_name: 'Black Forest Labs', provider_code: 'invalid_api_key' }), 'setup', []],
    ["one provider's own account out of quota, passed on", orError(429, 'You exceeded your current quota.', { provider_code: 'insufficient_quota' }), 'setup', []],
    ['a prompt the filter flagged', orError(403, 'Provider returned error', { error_type: 'content_policy_violation' }), 'policy', []],
    ['a prompt the model declined', orError(403, 'No', { error_type: 'refusal' }), 'policy', []],
    ['a flagged prompt whose own words are of money', orError(403, 'Input flagged', { reasons: ['violence'], flagged_input: 'insufficient funds', provider_name: 'OpenAI' }), 'policy', []],
    ['a prompt a guardrail blocked', orError(403, 'Request blocked: prompt injection patterns detected', { patterns: ['x'] }), 'policy', []],
    ["a provider's safety check, in its own words", orError(400, 'Your request was rejected by the safety system.'), 'policy', []],
    ['a model not served here', orError(403, 'This model is not available in your region.'), 'service', []],
    ['a request it can not read', orError(400, 'Invalid request parameters', { error_type: 'invalid_request' }), 'rejected', []],
    ['a provider that is down', orError(502, 'Provider returned error', { error_type: 'provider_unavailable' }), 'service', []],
  ])('%s: the reason in the chat, what Settings keeps from a model that is not the default, and nothing is charged', async (_what, upstream, why, kept) => {
    const w = world(upstream)
    // On the gateway and not the default: Muse's answers say nothing of the key the others share.
    expect(madeOf(await makeImages(run(), ask({ model: NANO }), w.d)).failed).toEqual([why])
    expect(w.refusals).toEqual(kept)
    expect(booked(w)).toEqual([[0, false]])
  })
  it("a refusal that can be one model's alone is kept from the brand's own default, and no longer from Muse", async () => {
    // Not FLUX: that's also the default of a brand that chose none, so it wouldn't show the choice is followed.
    const choices = { ...NO_IMAGE_CHOICES, default: 'gpt' as const }
    const ownKey = orError(401, 'Provider returned error', { provider_name: 'x', provider_code: 'invalid_api_key' })
    const [fromDefault, fromMuse] = [world(ownKey, { choices }), world(ownKey, { choices })]
    await makeImages(run(), ask({ model: GPT }), fromDefault.d)
    await makeImages(run(), ask(), fromMuse.d)
    expect([fromDefault.refusals, fromMuse.refusals]).toEqual([['login'], []])
  })
  it('an error under a 200 reads by its own code and is free; one with no number is a failure of the service', async () => {
    for (const [upstream, why] of [
      [orError(429, 'Rate limit exceeded', undefined, 200), 'busy'], [orError(403, 'x', { error_type: 'content_policy_violation' }, 200), 'policy'],
      [async () => Response.json({ error: { code: 'server_error', message: 'Generation failed' } }), 'service'],
    ] as const) {
      const w = world(upstream)
      expect(madeOf(await makeImages(run(), ask(), w.d)).failed).toEqual([why])
      expect(booked(w)).toEqual([[0, false]])
    }
  })
  it('one that timed out on the way is late and counted whole', async () => {
    const w = world(orError(524, 'Request timed out. Please try again later.'))
    expect(madeOf(await makeImages(run(), ask(), w.d)).failed).toEqual(['late'])
    expect(booked(w)).toEqual([[10_000, false]])
  })
})

describe('Stop (failure 4)', () => {
  it('ends the requests that are out, counts them and not the ones never sent, and leaves no file', async () => {
    const stop = new AbortController()
    const w = world((_b, signal) => hang(signal))
    const p = makeImages(run(stop.signal), ask({ model: FLUX, count: 8 }), w.d)
    await until(() => w.sent.length === 5)
    stop.abort()
    expect(madeOf(await p)).toEqual({ made: [], failed: Array(8).fill('stopped') })
    expect(w.sent.length).toBe(5)
    expect(booked(w)).toEqual([[75_000, false]])
    expect(await rows()).toEqual([])
  })
  it('a picture that lands after its turn is over goes, its object too', async () => {
    const w = world(muse)
    const keys: string[] = []
    w.rpc.emitTurnFile = async () => {
      keys.push(...(await rows()).map(r => r.r2_key as string))
      return false
    }
    expect(madeOf(await makeImages(run(), ask(), w.d)).failed).toEqual(['stopped'])
    expect(await rows()).toEqual([])
    expect(keys).toHaveLength(1)
    expect(await env.FILES.head(keys[0]!)).toBeNull()
  })
  it('a lease the gate already closed ends the work', async () => {
    const w = world((_b, signal) => hang(signal))
    const p = makeImages(run(), ask(), w.d)
    await until(() => w.sent.length === 1)
    w.rpc.renewAnswer = { gone: true }
    w.renew[0]!()
    expect(madeOf(await p).failed).toEqual(['stopped'])
  })
})

describe('the limits (failure 2)', () => {
  const seed = (count: number, atMs: number, turn = 't_old') => files.reserveImages(
    Array.from({ length: count }, () => ({ id: newFileId(), chatId, turnId: turn, path: `outputs/s${++n}.jpg`, name: `s${n}.jpg`, r2Key: `files/x/${n}`, nowMs: atMs })),
    { model: 'meta/muse-image-2.0', call: 'i_old' }, { perTurn: 1000, answerBytes: 1e12, perDay: 1000, dayFrom: 0 })

  it('200 a day in Berlin: the 200th is made, a 201st is refused before anything is paid, and yesterday does not count', async () => {
    // 23:00 UTC on the 28th is midnight on the 29th in Berlin.
    expect(dayFrom(NOW)).toBe(Date.UTC(2026, 11, 28, 23))
    await seed(50, dayFrom(NOW) - 1)
    await seed(198, dayFrom(NOW))
    const w = world(muse)
    expect(await makeImages(run(), ask({ count: 3 }), w.d)).toEqual({ refused: 'day_limit', perDay: 200, left: 2 })
    expect(w.rpc.calls).toEqual([])
    expect(madeOf(await makeImages(run(), ask({ count: 2 }), w.d)).made).toHaveLength(2)
    expect(await makeImages(run(), ask(), w.d)).toEqual({ refused: 'day_limit', perDay: 200, left: 0 })
  })
  it("an Admin's lower limit counts from the next call, cut-outs included, and what was made above it stays", async () => {
    await seed(60, NOW)
    const w = world(muse, { choices: { ...NO_IMAGE_CHOICES, perDay: 50 } })
    expect(await makeImages(run(), ask(), w.d)).toEqual({ refused: 'day_limit', perDay: 50, left: 0 })
    expect(w.rpc.calls).toEqual([])
    expect(await files.imagesMadeSince(dayFrom(NOW))).toBe(60)
    expect(madeOf(await makeImages(run(), ask(), world(muse, { choices: { ...NO_IMAGE_CHOICES, perDay: 100 } }).d)).made).toHaveLength(1)
  })
  it('two calls at once share what is left: one of them is refused', async () => {
    await seed(195, NOW)
    const w = world(muse)
    const both = await Promise.all([makeImages(run(), ask({ count: 4 }), w.d), makeImages(run(), ask({ count: 4 }), w.d)])
    expect(both.filter(r => 'refused' in r)).toEqual([{ refused: 'day_limit', perDay: 200, left: 1 }])
  })
  it('a picture that failed gives its place back', async () => {
    await seed(199, NOW)
    expect(madeOf(await makeImages(run(), ask(), world(refusedPrompt).d)).failed).toEqual(['policy'])
    expect(madeOf(await makeImages(run(), ask(), world(muse).d)).made).toHaveLength(1)
  })
  it("an answer's 50 files hold here too, and each picture is held at 4 MiB until its size is known", async () => {
    await seed(45, NOW, TURN)
    const w = world(muse)
    expect(await makeImages(run(), ask({ count: 6 }), w.d)).toEqual({ refused: 'answer_full' })
    expect(w.sent).toEqual([])
    expect(IMAGE_HOLD_BYTES).toBe(4_194_304)
  })
})

describe('references (failure 6)', () => {
  const input = async (chat: string, body: Uint8Array<ArrayBuffer>, name = 'mug.png') => {
    const saved = await files.saveInput({ chatId: chat, name, request: new Request('https://brand.example.test/x', { method: 'POST', headers: { 'Content-Length': String(body.length) }, body }), createdBy: 'm_img', nowMs: 1 })
    if ('refused' in saved) throw new Error(saved.refused)
    return saved.id
  }
  it("this chat's attachment and a Library file go out in the order given, as they are", async () => {
    const [a, b] = [await picture(), await picture()]
    const mine = await input(chatId, a)
    const upload = await libraryStore({ db, bucket: env.FILES }).upload({ name: 'team.png', request: new Request('https://brand.example.test/u', { method: 'POST', headers: { 'Content-Length': String(b.length) }, body: b }), sha256: undefined, at: { actorId: 'm_img', requestId: `req-${++n}`, nowMs: 10 } })
    if (!('ok' in upload)) throw new Error('upload')
    const w = world(muse)
    madeOf(await makeImages(run(), ask({ references: [upload.ok.id, mine] }), w.d))
    expect(refsOf(w.sent[0]!.body)).toEqual([dataUrl(b), dataUrl(a)])
  })
  it("another chat's attachment, an unknown id and a file that isn't a picture are named, and nothing is made", async () => {
    await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_img', 'Other', 1, 1)").bind(`${chatId}-b`).run()
    const other = await input(`${chatId}-b`, await picture())
    const text = await input(chatId, new TextEncoder().encode('sku,qty\n1,2\n'), 'stock.csv')
    const unknown = newFileId()
    const w = world(muse)
    expect(await makeImages(run(), ask({ references: [other, unknown] }), w.d)).toEqual({ refused: 'reference_not_found', fileIds: [other, unknown] })
    expect(await makeImages(run(), ask({ references: [text] }), w.d)).toEqual({ refused: 'reference_type', fileIds: [text] })
    expect(w.rpc.calls).toEqual([])
  })
})

describe('a picture given by address (failure 7)', () => {
  it('is fetched at once over https from the public host the model named, and the request is recorded', async () => {
    const w = world(async () => Response.json({ data: [{ url: 'https://pics.provider.example/a.jpg?sig=1', media_type: 'image/jpeg' }] }))
    expect(madeOf(await makeImages(run(), ask(), w.d)).made).toHaveLength(1)
    expect(w.fetched).toEqual(['https://pics.provider.example/a.jpg?sig=1'])
    expect(w.recorded).toEqual(['allowed pics.provider.example'])
  })
  it.each(['http://pics.provider.example/a.jpg', 'https://app.brand.example/a.jpg', 'https://127.0.0.1/a.jpg', 'https://pics.provider.example:8443/a.jpg', 'not an address'])('%s is not fetched', async address => {
    const w = world(async () => Response.json({ data: [{ url: address }] }))
    expect(madeOf(await makeImages(run(), ask(), w.d)).failed).toEqual(['unsaved'])
    expect(w.fetched).toEqual([])
  })
  /** A world whose picture address hands the download on to `to`. */
  const handedOn = (to: string) => {
    const w = world(async () => Response.json({ data: [{ url: 'https://pics.provider.example/a.jpg?sig=1' }] }))
    const fetchPicture = w.d.fetch
    w.d.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => String(input).startsWith('https://pics.provider.example/')
      ? (w.fetched.push(String(input)), new Response(null, { status: 302, headers: { location: to } }))
      : fetchPicture(input, init)) as typeof fetch
    return w
  }
  it('is followed to the store it hands the download on to, and each hop is recorded', async () => {
    const w = handedOn('https://store.provider.example/v1/a.jpg?sig=2')
    expect(madeOf(await makeImages(run(), ask(), w.d)).made).toHaveLength(1)
    expect(w.fetched).toEqual(['https://pics.provider.example/a.jpg?sig=1', 'https://store.provider.example/v1/a.jpg?sig=2'])
    expect(w.recorded).toEqual(['allowed pics.provider.example', 'allowed store.provider.example'])
  })
  it.each(['http://store.provider.example/a.jpg', 'https://app.brand.example/a.jpg', 'https://10.0.0.8/a.jpg'])('is not followed to %s', async to => {
    const w = handedOn(to)
    expect(madeOf(await makeImages(run(), ask(), w.d)).failed).toEqual(['unsaved'])
    expect(w.fetched).toEqual(['https://pics.provider.example/a.jpg?sig=1'])
    expect(w.logs).toContainEqual({ event: 'image_download_refused', why: 'redirect' })
  })
})

it('a name is the prompt\'s first words in plain letters, never a path', () => {
  expect(pictureName('../../Crème brûlée: a "SPRING" hero, wide', 'abc123', 2)).toBe('cre-me-bru-le-e-abc123-2')
  expect(pictureName('日本の茶碗', 'abc123', 1)).toBe('abc123-1')
  expect(pictureName('x'.repeat(300), 'abc123', 1)).toBe(`${'x'.repeat(40)}-abc123-1`)
})

/** A grey PNG of this size. */
const sized = async (width: number, height: number) => {
  const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]
  return concat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], pngChunk('IHDR', [...u32(width), ...u32(height), 8, 0, 0, 0, 0]), tEXt('n', String(++n)), pngChunk('IDAT', await zlib(new Uint8Array((width + 1) * height))), pngChunk('IEND', []))
}
/** A phone's photo stored on its side: a JPEG's EXIF note to turn it, and a frame of 9 by 9. */
const sideways = concat([0xff, 0xd8, 0xff, 0xe1, 0, 30], new TextEncoder().encode('Exif'), [0, 0, 0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0xff, 0xc0, 0, 17, 8, 0, 9, 0, 9, 1, 1, 1])
/** A file the runner sent for a call: its bytes in, never confirmed (egress/files.ts PUT). */
async function lent(path: string, body: Uint8Array<ArrayBuffer>, turnId = TURN): Promise<string> {
  const id = newFileId()
  await files.reserveOutput({ id, chatId, turnId, path, name: path.split('/').at(-1)!, r2Key: `files/${chatId}/${id}`, nowMs: NOW + ++n }, 50)
  await files.putBytes(`files/${chatId}/${id}`, body, undefined, 'image/png')
  await files.completeOutput(id, { contentType: 'image/png', bytes: body.length, sha256: 'a'.repeat(64) })
  return id
}

// Ways these can fail, written first: a file the agent wrote in another turn, or its older copy, is used; it turns into one
// of the answer's files; a mask of another size or type goes out and is paid for; a masked edit is held at the 1K price.
describe("the agent's own files and a mask", () => {
  it("an outputs/ path is this turn's newest copy, and stays no file of the answer", async () => {
    await lent('outputs/crop.png', await picture())
    const newest = await picture()
    const id = await lent('outputs/crop.png', newest)
    const w = world(muse)
    madeOf(await makeImages(run(), ask({ references: ['outputs/crop.png'] }), w.d))
    expect(refsOf(w.sent[0]!.body)).toEqual([dataUrl(newest)])
    expect(await files.outputState(id)).toBe('pending')
    await lent('outputs/old.png', await picture(), 't_other')
    expect(await makeImages(run(), ask({ references: ['outputs/old.png'] }), w.d)).toEqual({ refused: 'reference_not_found', fileIds: ['outputs/old.png'] })
  })
  it('with over 4 MB to work from fewer go out at once, so one call has time for fewer slow pictures', async () => {
    const id = await lent('outputs/photo.png', await picture())
    await db.prepare('UPDATE chat_files SET bytes = 5000000 WHERE id = ?').bind(id).run()
    const w = world(flux)
    const call = (quality: 'max' | 'high', count: number) => makeImages(run(), ask({ model: SUNBURST, references: ['outputs/photo.png'], quality, count }), w.d)
    expect([await call('max', 4), await call('high', 7)]).toEqual([{ refused: 'too_slow', most: 3 }, { refused: 'too_slow', most: 6 }])
    expect(w.rpc.calls).toEqual([])
  })
  it('a mask goes beside the references, and the edit is held and booked at the price of its size', async () => {
    const [photo, mask] = [await sized(2000, 1000), await sized(2000, 1000)]
    await lent('outputs/photo.png', photo)
    await lent('outputs/mask.png', mask)
    const w = world(flux)
    madeOf(await makeImages(run(), ask({ model: FLUX, references: ['outputs/photo.png'], mask: 'outputs/mask.png' }), w.d))
    expect(refsOf(w.sent[0]!.body)).toEqual([dataUrl(photo)])
    expect(w.sent[0]!.body).toMatchObject({ provider: { options: { 'black-forest-labs': { mask: dataUrl(mask) } } }, resolution: '1.5K', output_format: 'png' })
    expect(booked(w)).toEqual([[24_000, false]])
    expect(w.rpc.callsOf('imagesNoted')[0]!.args[1]).toEqual({ call: 'i_1', count: 1, width: 2000, height: 1000, notMade: [] })
  })
  it("an edit without a mask asks for the shape nearest to the first reference's, at the 1K price whatever the photo's size", async () => {
    await lent('outputs/photo.png', await sized(1300, 1000))
    await lent('outputs/wide.png', await sized(2000, 500))
    const w = world(flux)
    madeOf(await makeImages(run(), ask({ model: FLUX, references: ['outputs/photo.png', 'outputs/wide.png'] }), w.d))
    madeOf(await makeImages(run(), ask({ model: FLUX, references: ['outputs/photo.png'], aspect: '9:16' }), w.d))
    madeOf(await makeImages(run(), ask({ model: GPT, references: ['outputs/photo.png'] }), w.d))
    expect(w.sent.map(s => s.body.aspect_ratio)).toEqual(['4:3', '9:16', '1:1'])
    expect(booked(w)[0]).toEqual([15_000, false])
  })
  it('a reference larger or smaller than FLUX lists is refused by name before anything is paid, at any place, and goes to a model with no such limit', async () => {
    // Only the header says the size: 4096 by 4096 is the most.
    const header = (width: number, height: number) => concat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], pngChunk('IHDR', [width >> 8, height >> 8].flatMap((v, i) => [0, 0, v, (i === 0 ? width : height) & 255]).concat(8, 0, 0, 0, 0)))
    const files = { most: [4096, 4096], large: [4097, 4096], least: [256, 256], small: [1000, 255] } as const
    for (const [name, [width, height]] of Object.entries(files)) await lent(`outputs/${name}.png`, header(width, height))
    const w = world(flux)
    const call = (model: typeof FLUX, ...names: string[]) => makeImages(run(), ask({ model, references: names.map(x => `outputs/${x}.png`), aspect: '1:1' }), w.d)
    expect(await call(FLUX, 'most', 'large', 'small')).toEqual({ refused: 'reference_size', fileIds: ['outputs/large.png', 'outputs/small.png'], takes: { minEdge: 256, maxPixels: 16_777_216 } })
    expect([w.sent, w.rpc.calls]).toEqual([[], []])
    expect(madeOf(await call(FLUX, 'most', 'least')).made).toHaveLength(1)
    expect(madeOf(await call(GPT, 'large', 'small')).made).toHaveLength(1)
  })
  it('a mask of another size, or not a PNG, is refused before anything is paid', async () => {
    await lent('outputs/photo.png', await sized(200, 100))
    await lent('outputs/mask.png', await sized(100, 200))
    const w = world(flux)
    const call = (mask: string) => makeImages(run(), ask({ model: FLUX, references: ['outputs/photo.png'], mask }), w.d)
    expect(await call('outputs/mask.png')).toEqual({ refused: 'mask_size', mask: { width: 100, height: 200 }, picture: { width: 200, height: 100 } })
    await db.prepare("UPDATE chat_files SET content_type = 'image/jpeg' WHERE path = 'outputs/mask.png'").run()
    expect(await call('outputs/mask.png')).toEqual({ refused: 'mask_type' })
    expect(w.rpc.calls).toEqual([])
  })
})

// Ways these can fail, written first: two pictures go in one request; one the model refuses stops the others; a cut-out
// skips the day's limit or the gate; a picture too large for the model fails the call halfway through.
describe('cutting out', () => {
  it('asks once per picture, books each at its price, and saves each as a made picture', async () => {
    const [a, b] = [await picture(), await picture()]
    await lent('outputs/a.png', a)
    await lent('outputs/b.png', b)
    const w = world(flux)
    const r = madeOf(await removeBackgrounds(run(), ['outputs/a.png', 'outputs/b.png'], w.d))
    expect(w.sent.map(s => s.body)).toEqual([a, b].map(x => ({ model: 'recraft/remove-background', response_format: 'url', provider: { data_collection: 'deny' }, input_references: [{ type: 'image_url', image_url: { url: dataUrl(x) } }] })))
    expect(r.made.map(m => m.name)).toEqual([expect.stringMatching(/^cut-out-[0-9a-f]{6}-1\.png$/), expect.stringMatching(/-2\.png$/)])
    expect(booked(w)).toEqual([[20_000, false]])
    expect((await db.prepare("SELECT COUNT(*) AS n FROM chat_files WHERE ai_model = 'recraft/remove-background' AND state = 'saved'").first<{ n: number }>())!.n).toBe(2)
  })
  it('one that is refused costs the others nothing', async () => {
    for (const x of ['a', 'b', 'c']) await lent(`outputs/${x}.png`, await picture())
    const w = world(async (_b, _s, i) => (i === 0 ? refusedPrompt() : flux()))
    const r = madeOf(await removeBackgrounds(run(), ['outputs/a.png', 'outputs/b.png', 'outputs/c.png'], w.d))
    expect([r.made.length, r.failed]).toEqual([2, ['policy']])
    expect(booked(w)).toEqual([[20_000, false]])
  })
  it('a photo stored sideways is refused before it is paid for, by name, and so is one a mask is for', async () => {
    await lent('outputs/a.png', await picture())
    await lent('outputs/phone.jpg', sideways)
    await lent('outputs/mask.png', await sized(9, 9))
    const w = world(flux)
    expect(await removeBackgrounds(run(), ['outputs/a.png', 'outputs/phone.jpg'], w.d)).toEqual({ refused: 'reference_turned', fileIds: ['outputs/phone.jpg'] })
    expect(await makeImages(run(), ask({ model: FLUX, references: ['outputs/phone.jpg'], mask: 'outputs/mask.png' }), w.d)).toEqual({ refused: 'reference_turned', fileIds: ['outputs/phone.jpg'] })
    expect([w.sent, w.rpc.calls]).toEqual([[], []])
  })
  it("an edit of a photo stored sideways that would take the photo's shape is refused before it is paid for, and goes ahead with a shape of its own", async () => {
    await lent('outputs/phone.jpg', sideways)
    const w = world(muse)
    expect(await makeImages(run(), ask({ references: ['outputs/phone.jpg'] }), w.d)).toEqual({ refused: 'reference_turned', fileIds: ['outputs/phone.jpg'] })
    expect([w.sent, w.rpc.calls]).toEqual([[], []])
    expect(madeOf(await makeImages(run(), ask({ references: ['outputs/phone.jpg'], aspect: '4:5' }), w.d)).made).toHaveLength(1)
    expect(madeOf(await makeImages(run(), ask({ model: GPT, references: ['outputs/phone.jpg'] }), world(flux).d)).made).toHaveLength(1)
  })
  it('counts toward the same 200 a day', async () => {
    await files.reserveImages(Array.from({ length: 199 }, (_, i) => ({ id: newFileId(), chatId, turnId: 't_old', path: `outputs/d${i}.jpg`, name: `d${i}.jpg`, r2Key: `files/y/${chatId}/${i}`, nowMs: NOW })), { model: 'meta/muse-image-2.0', call: 'i_old' }, { perTurn: 1000, answerBytes: 1e12, perDay: 1000, dayFrom: 0 })
    for (const x of ['a', 'b']) await lent(`outputs/${x}.png`, await picture())
    expect(await removeBackgrounds(run(), ['outputs/a.png', 'outputs/b.png'], world(flux).d)).toEqual({ refused: 'day_limit', perDay: 200, left: 1 })
  })
  it('a picture over 12 MB is named before anything is made', async () => {
    const id = await lent('outputs/huge.png', await picture())
    await db.prepare('UPDATE chat_files SET bytes = 13000000 WHERE id = ?').bind(id).run()
    const w = world(flux)
    expect(await removeBackgrounds(run(), ['outputs/huge.png'], w.d)).toEqual({ refused: 'references_too_large', fileIds: ['outputs/huge.png'] })
    expect(w.rpc.calls).toEqual([])
  })
})

// Ways it can fail, written first: a picture comes before its place does; one that failed is told late, twice or at
// another place; the chat's word failing fails the pictures.
describe('what the chat is told', () => {
  it('the places and their shape before any picture, then each failure at its place', async () => {
    const w = world(async (_b, _s, i) => (i === 1 ? new Response('down', { status: 503 }) : flux()))
    await makeImages(run(), ask({ model: FLUX, count: 3, aspect: '4:5' }), w.d)
    const order = w.rpc.calls.map(c => c.method)
    expect(order.indexOf('imagesNoted')).toBeLessThan(order.indexOf('emitTurnFile'))
    expect(w.rpc.callsOf('imagesNoted').map(c => c.args[1])).toEqual([
      { call: 'i_1', count: 3, width: 4, height: 5, notMade: [] }, { call: 'i_1', count: 3, width: 4, height: 5, notMade: [{ n: 2, name: expect.stringMatching(/-[0-9a-f]{6}-2$/) as string, why: 'service' }] },
    ])
  })
  it('pictures made for a file of the answer say so in every word of their call, and no other call does', async () => {
    const forFile = world(async (_b, _s, i) => (i === 1 ? new Response('down', { status: 503 }) : flux()))
    await makeImages({ ...run(), forFile: true }, ask({ model: FLUX, count: 2 }), forFile.d)
    expect(forFile.rpc.callsOf('imagesNoted').map(c => c.args[1])).toEqual([expect.objectContaining({ count: 2, notMade: [], forFile: true }), expect.objectContaining({ notMade: [expect.objectContaining({ n: 2 })], forFile: true })])
    await lent('outputs/a.png', await picture())
    const cut = world(async () => flux())
    await removeBackgrounds({ ...run(), forFile: true }, ['outputs/a.png'], cut.d)
    expect(cut.rpc.callsOf('imagesNoted').map(c => c.args[1])).toEqual([expect.objectContaining({ forFile: true })])
    const own = world(async () => flux())
    await makeImages(run(), ask({ model: FLUX }), own.d)
    for (const c of own.rpc.callsOf('imagesNoted')) expect(c.args[1]).not.toHaveProperty('forFile')
  })
  it('two calls of one answer: a failure has its place in its own call, the input it was of, and one name for the agent and the chat', async () => {
    for (const x of ['a', 'b', 'c']) await lent(`outputs/${x}.png`, await picture())
    const first = world(async (_b, _s, i) => (i === 0 ? refusedPrompt() : flux()))
    const second = world(async (_b, _s, i) => (i === 0 ? refusedPrompt() : flux()))
    const one = await makeImages(run(), ask({ model: FLUX, count: 3 }), first.d)
    const two = await removeBackgrounds(run(), ['outputs/b.png', 'outputs/c.png'], second.d)
    if ('refused' in one || 'refused' in two) throw new Error('refused')
    expect(one.failed[0]).toEqual({ n: 1, name: expect.stringMatching(/^a-steel-bottle-on-wet-[0-9a-f]{6}-1$/) as string, why: 'policy' })
    expect(two.failed).toEqual([{ n: 1, name: expect.stringMatching(/^cut-out-[0-9a-f]{6}-1$/) as string, why: 'policy', input: 'outputs/b.png' }])
    for (const [w, r] of [[first, one], [second, two]] as const) {
      const told = w.rpc.callsOf('imagesNoted').at(-1)!.args[1] as { notMade: { n: number; name: string }[] }
      expect(told.notMade.map(m => [m.n, m.name])).toEqual(r.failed.map(f => [f.n, f.name]))
    }
  })
  it('a refused call tells nothing, and a word that fails is only logged', async () => {
    const no = world(muse)
    no.rpc.admitAnswer = { refused: 'cap_reached' }
    await makeImages(run(), ask(), no.d)
    expect(no.rpc.callsOf('imagesNoted')).toEqual([])
    const w = world(muse)
    w.rpc.imagesNoted = async () => { throw new Error('gone') }
    expect(madeOf(await makeImages(run(), ask(), w.d)).made).toHaveLength(1)
    expect(w.logs.some(l => l.event === 'image_note_failed')).toBe(true)
  })
})

describe('what is kept of a refusal (failure 8)', () => {
  const answers = (status: number, code: number | string, message: string) => async () => Response.json({ errors: [{ code, message }] }, { status })
  it.each([
    [402, 2052, 'Insufficient unified billing balance for this request.', 'credits'],
    [402, 2021, 'Insufficient balance; add money to your gateway or use BYOK', 'credits'],
    [403, 2049, 'Insufficient balance; add money to your gateway or use BYOK', 'credits'],
    [400, 2044, 'Customer-provided provider credentials are required for this request.', 'login'],
    [403, 2049, 'Unified billing is not enabled for this gateway.', 'access'],
    [403, 2042, 'AI Gateway is not enabled for this account', 'access'],
    [403, 2036, 'This feature is not enabled for this gateway', 'access'],
  ])('%i, code %s, "%s" holds for every model: kept as %s whichever was asked, once for the whole call', async (status, code, message, kind) => {
    for (const model of [NANO, FLUX]) {
      const w = world(answers(status, code, message))
      await makeImages(run(), ask({ model, count: 3 }), w.d)
      expect(w.refusals, model.id).toEqual([kind])
    }
  })
  it.each([
    [402, 2021, 'Payment error from model using BYOK: insufficient balance', 'credits'],
    [429, 'insufficient_quota', 'You exceeded your current quota.', 'credits'],
    [402, 0, 'Pay first', 'credits'],
    [401, 2009, 'Credential error: your credential is invalid or was rejected by the provider', 'login'],
    [401, 0, 'Who are you', 'login'],
    [403, 2054, 'Permission denied by the provider', 'access'],
    [403, 0, 'Model access denied', 'access'],
  ])('%i, code %s, "%s" can be one model\'s alone: kept as %s from the default model, and not from another or a cut-out', async (status, code, message, kind) => {
    const usual = world(answers(status, code, message))
    await makeImages(run(), ask({ model: FLUX }), usual.d)
    expect(usual.refusals).toEqual([kind])
    const other = world(answers(status, code, message))
    // The chat still says why its own picture isn't there.
    expect(madeOf(await makeImages(run(), ask({ model: NANO }), other.d)).failed).toEqual(['setup'])
    expect(other.refusals).toEqual([])
    await lent('outputs/a.png', await picture())
    const cut = world(answers(status, code, message))
    await removeBackgrounds(run(), ['outputs/a.png'], cut.d)
    expect(cut.refusals).toEqual([])
  })
  it('one bad prompt, a full or failing service, and a Stop say nothing of the account', async () => {
    for (const upstream of [refusedPrompt, answers(403, 7003, 'content_policy_violation'), answers(400, 7003, 'Bad shape'), answers(429, 2018, 'Rate limit'), answers(503, 7005, 'Unavailable'), async () => { throw new Error('reset') }]) {
      const w = world(upstream)
      await makeImages(run(), ask(), w.d)
      expect(w.refusals).toEqual([])
    }
    const w = world((_b, signal) => hang(signal))
    const stop = new AbortController()
    const going = makeImages(run(stop.signal), ask(), w.d)
    await until(() => w.sent.length === 1)
    stop.abort()
    await going
    expect(w.refusals).toEqual([])
  })
  it('a picture that came takes it back, a cut-out too, though another of the call had a bad prompt', async () => {
    const w = world(async (_b, _s, i) => (i === 1 ? refusedPrompt() : flux()))
    await makeImages(run(), ask({ model: FLUX, count: 2 }), w.d)
    expect(w.refusals).toEqual([null])
    await lent('outputs/a.png', await picture())
    const cut = world(flux)
    await removeBackgrounds(run(), ['outputs/a.png'], cut.d)
    expect(cut.refusals).toEqual([null])
  })
  it('credits that ran out halfway through a call stand, whichever answer came last', async () => {
    const w = world(async (_b, _s, i) => (i === 0 ? answers(402, 2052, 'Insufficient balance')() : flux()))
    expect(madeOf(await makeImages(run(), ask({ model: FLUX, count: 3 }), w.d)).made).toHaveLength(2)
    expect(w.refusals).toEqual(['credits'])
  })
  it('one that can\'t be kept is only logged: the pictures stay', async () => {
    const w = world(flux, { noteRefusal: async () => { throw new Error('down') } })
    expect(madeOf(await makeImages(run(), ask({ model: FLUX }), w.d)).made).toHaveLength(1)
    expect(w.logs.some(l => l.event === 'image_refusal_note_failed')).toBe(true)
  })
})
