// Route 173 on the real migrations, with the AI binding mocked. Ways it can fail, written down first:
//  1. a clip over 60 seconds, a body over the byte cap (a lying or missing Content-Length too), or bytes that are not the
//     one WAV format reach the model;
//  2. the model is called with other settings than English, voice activity detection and the plain audio;
//  3. a member past the limit gets through (or one member's use uses up another's);
//  4. audio or text is kept: a row, a log line or an error body holds either;
//  5. the owner check comes after the work; a model failure answers anything but 503, or a failed call still counts as audio;
//  6. the spoken digits in the text come back as words.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DICTATION_READ_CAP_BYTES, DICTATION_SAMPLE_RATE, encodeWav } from '../../shared/dictation/wav.ts'
import { DAILY_AUDIO_MS, DAY_MS, RATE_LIMIT, RATE_WINDOW_MS } from '../dictation/store.ts'
import { openStores } from '../db/stores.ts'
import { person, personPrincipal, reset } from '../db/test-support.ts'
import type { HandlerContext } from '../routes.ts'
import { DICTATION_MODEL } from '../dictation/transcribe.ts'
import { transcribeDictation } from './dictation.ts'

const db = env.DB
const stores = openStores(env)
let me: string
let other: string
let u = 0
const NOW = 1_800_000_000_000

beforeEach(async () => {
  await reset(db)
  await db.exec('DELETE FROM dictation_uses')
  me = await person(stores, { email: `d-${++u}@example.test`, subject: `sd-${u}`, role: 'member' })
  other = await person(stores, { email: `d-${++u}@example.test`, subject: `sd-${u}`, role: 'member' })
})

const clip = (seconds: number) => encodeWav(new Float32Array(Math.round(seconds * DICTATION_SAMPLE_RATE)).fill(0.1))
type Run = (model: string, input: Record<string, unknown>, options?: unknown) => Promise<unknown>

function ctx(body: BodyInit | null, o: { type?: string; who?: string; nowMs?: number; run?: Run; seen?: unknown[]; headers?: Record<string, string> } = {}): HandlerContext {
  const run: Run = o.run ?? (async () => ({ text: 'order four eight two one three', transcription_info: { duration: 2 } }))
  return {
    request: new Request('http://brand.localhost:8787/api/dictation', { method: 'POST', body, headers: { 'Content-Type': o.type ?? 'audio/wav', ...o.headers } }),
    env: { AI: { run } } as unknown as HandlerContext['env'],
    ctx: {} as ExecutionContext,
    principal: personPrincipal(o.who ?? me, 'member'),
    params: {},
    requestId: `r-${++u}`,
    nowMs: o.nowMs ?? NOW,
    stores,
    access: { requireObject: x => { o.seen?.push(x) } },
  }
}
const rows = async (who = me) => (await db.prepare('SELECT * FROM dictation_uses WHERE member_id = ?').bind(who).all<{ audio_ms: number | null; at_ms: number }>()).results
const errorOf = async (res: Response) => ((await res.json()) as { error: { code: string; reason?: string } }).error

describe('the happy path', () => {
  it('sends the clip to Whisper as English with voice detection, cleans the digits and records only seconds', async () => {
    const calls: { model: string; input: Record<string, unknown> }[] = []
    const seen: unknown[] = []
    const res = await transcribeDictation(ctx(clip(2), { seen, run: async (model, input) => { calls.push({ model, input }); return { text: ' order four eight two one three ', transcription_info: { duration: 2.5 } } } }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ text: 'order 48213' })
    expect(seen).toEqual([{ ownerId: me }])
    expect(calls).toHaveLength(1)
    expect(calls[0]!.model).toBe(DICTATION_MODEL)
    expect(calls[0]!.input).toMatchObject({ task: 'transcribe', language: 'en', vad_filter: true })
    expect(typeof calls[0]!.input.audio).toBe('string')
    expect(calls[0]!.input).not.toHaveProperty('initial_prompt')
    // The audio is the clip's own bytes, base64.
    expect(atob(calls[0]!.input.audio as string).length).toBe(clip(2).length)
    // One row: who, when, how long. Nothing of the audio or the words.
    const r = await rows()
    expect(r).toEqual([expect.objectContaining({ audio_ms: 2500, at_ms: NOW })])
    expect(JSON.stringify(await db.prepare('SELECT * FROM dictation_uses').all())).not.toMatch(/order|AAAA/)
  })

  it('answers an empty text when no speech was heard', async () => {
    const res = await transcribeDictation(ctx(clip(1), { run: async () => ({ text: '' }) }))
    expect(await res.json()).toEqual({ text: '' })
    // The model gave no duration: the clip's own length is booked.
    expect((await rows())[0]!.audio_ms).toBeCloseTo(1000, -1)
  })

  it('never logs the audio or the text', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(k => vi.spyOn(console, k).mockImplementation(() => undefined))
    await transcribeDictation(ctx(clip(1), { run: async () => ({ text: 'secret words' }) }))
    await transcribeDictation(ctx(clip(1), { run: async () => { throw new Error('secret words AAAA') } }))
    const logged = JSON.stringify(spies.flatMap(s => s.mock.calls))
    spies.forEach(s => s.mockRestore())
    expect(logged).not.toMatch(/secret|AAAA/)
  })
})

describe('the caps (failure 1)', () => {
  const never: Run = async () => { throw new Error('the model must not be called') }
  it('refuses a clip over 60 seconds, as too_long, before the model', async () => {
    const res = await transcribeDictation(ctx(clip(61), { run: never }))
    expect(res.status).toBe(400)
    expect(await errorOf(res)).toEqual({ code: 'invalid', reason: 'too_long' })
    expect(await rows()).toEqual([])
  })
  it('refuses a body past the byte cap, with a lying Content-Length or a stream', async () => {
    const big = new Uint8Array(DICTATION_READ_CAP_BYTES + 10)
    expect(await errorOf(await transcribeDictation(ctx(big, { run: never })))).toEqual({ code: 'invalid', reason: 'too_large' })
    expect(await errorOf(await transcribeDictation(ctx(big, { run: never, headers: { 'Content-Length': '10' } })))).toEqual({ code: 'invalid', reason: 'too_large' })
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(big.subarray(0, DICTATION_READ_CAP_BYTES)); c.enqueue(big.subarray(DICTATION_READ_CAP_BYTES)); c.close() } })
    const req = ctx(stream, { run: never })
    req.request = new Request(req.request.url, { method: 'POST', body: stream, headers: { 'Content-Type': 'audio/wav' }, duplex: 'half' } as RequestInit)
    expect(await errorOf(await transcribeDictation(req))).toEqual({ code: 'invalid', reason: 'too_large' })
  })
  it('refuses another type, bytes that are not the WAV format and a clip too short', async () => {
    expect(await errorOf(await transcribeDictation(ctx(clip(1), { type: 'audio/webm', run: never })))).toEqual({ code: 'invalid', reason: 'bad_type' })
    expect(await errorOf(await transcribeDictation(ctx(new TextEncoder().encode('RIFF but not audio at all, just words that are long enough'), { run: never })))).toEqual({ code: 'invalid', reason: 'bad_type' })
    expect(await errorOf(await transcribeDictation(ctx(clip(0.05), { run: never })))).toEqual({ code: 'invalid', reason: 'empty' })
    expect(await rows()).toEqual([])
  })
})

describe('the rate limit (failure 3)', () => {
  it('lets a member make the limit in a window, then refuses with Retry-After, and the model is not called again', async () => {
    const run = vi.fn<Run>(async () => ({ text: 'x', transcription_info: { duration: 1 } }))
    for (let i = 0; i < RATE_LIMIT; i++) expect((await transcribeDictation(ctx(clip(1), { run, nowMs: NOW + i }))).status).toBe(200)
    const over = await transcribeDictation(ctx(clip(1), { run, nowMs: NOW + RATE_LIMIT }))
    expect(over.status).toBe(429)
    expect((await errorOf(over)).code).toBe('rate_limited')
    expect(over.headers.get('Retry-After')).not.toBeNull()
    expect(run).toHaveBeenCalledTimes(RATE_LIMIT)
    // Another member is not held back, and the first one is let in once the window has passed.
    expect((await transcribeDictation(ctx(clip(1), { run, who: other, nowMs: NOW + RATE_LIMIT }))).status).toBe(200)
    expect((await transcribeDictation(ctx(clip(1), { run, nowMs: NOW + RATE_WINDOW_MS + RATE_LIMIT }))).status).toBe(200)
  })
  it('holds under requests made at once', async () => {
    const run = vi.fn<Run>(async () => ({ text: 'x' }))
    const answers = await Promise.all(Array.from({ length: RATE_LIMIT + 6 }, () => transcribeDictation(ctx(clip(1), { run }))))
    expect(answers.filter(r => r.status === 200)).toHaveLength(RATE_LIMIT)
    expect(answers.filter(r => r.status === 429)).toHaveLength(6)
    expect(run).toHaveBeenCalledTimes(RATE_LIMIT)
  })
})

describe('the daily audio cap', () => {
  const seed = async (n: number, audioMs: number | null, at: number) => {
    for (let i = 0; i < n; i++) await db.prepare('INSERT INTO dictation_uses (member_id, at_ms, audio_ms) VALUES (?, ?, ?)').bind(me, at - i * 120_000, audioMs).run()
  }
  const hour = DAILY_AUDIO_MS / 60_000
  it('refuses with its own reason once a day holds an hour of audio, and does not call the model', async () => {
    await seed(hour, 60_000, NOW - 120_000)
    const run = vi.fn<Run>()
    const res = await transcribeDictation(ctx(clip(1), { run }))
    expect(res.status).toBe(429)
    expect(await errorOf(res)).toEqual({ code: 'rate_limited', reason: 'daily_limit' })
    expect(run).not.toHaveBeenCalled()
  })
  it('lets in a member just under the hour, counts a pending use as a full minute, and ignores a day-old one', async () => {
    // 58 minutes settled and one pending (counted as a minute) is 59: in. Another pending makes 60: out.
    await seed(hour - 2, 60_000, NOW - 120_000)
    await db.prepare('INSERT INTO dictation_uses (member_id, at_ms) VALUES (?, ?)').bind(me, NOW - 130_000).run()
    expect((await transcribeDictation(ctx(clip(1), { run: async () => ({ text: 'x', transcription_info: { duration: 0.5 } }) }))).status).toBe(200)
    // Two more pending uses take it past the hour.
    await db.prepare('INSERT INTO dictation_uses (member_id, at_ms) VALUES (?, ?)').bind(me, NOW - 140_000).run()
    await db.prepare('INSERT INTO dictation_uses (member_id, at_ms) VALUES (?, ?)').bind(me, NOW - 150_000).run()
    expect((await transcribeDictation(ctx(clip(1), { nowMs: NOW + 1_000 }))).status).toBe(429)
    await db.exec('DELETE FROM dictation_uses')
    await seed(hour, 60_000, NOW - DAY_MS - 1_000)
    expect((await transcribeDictation(ctx(clip(1)))).status).toBe(200)
  })
  it('is per member', async () => {
    await seed(hour, 60_000, NOW - 120_000)
    expect((await transcribeDictation(ctx(clip(1), { who: other }))).status).toBe(200)
  })
})

describe('failures (failure 5)', () => {
  it('answers 503 when the model fails, with no words of the failure, and books the real length of the clip', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const res = await transcribeDictation(ctx(clip(1), { run: async () => { throw new Error('model said: secret') } }))
    vi.restoreAllMocks()
    expect(res.status).toBe(503)
    expect(JSON.stringify(await res.json())).not.toContain('secret')
    expect((await rows())[0]!.audio_ms).toBe(1000)
  })
  it('answers 503 for a model call that timed out, with the clip booked', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const res = await transcribeDictation(ctx(clip(2), { run: async () => { throw new DOMException('timed out', 'TimeoutError') } }))
    vi.restoreAllMocks()
    expect(res.status).toBe(503)
    expect((await rows())[0]!.audio_ms).toBe(2000)
  })
  it('gives the model call a signal that ends it', async () => {
    let signal: AbortSignal | undefined
    await transcribeDictation(ctx(clip(1), { run: async (_m, _i, o?: unknown) => { signal = (o as { signal?: AbortSignal } | undefined)?.signal; return { text: 'x' } } }))
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal!.aborted).toBe(false)
  })
  it('does the owner check before reading anything', async () => {
    const run = vi.fn<Run>()
    const c = ctx(clip(1), { run })
    c.access = { requireObject: () => { throw new Error('refused') } }
    await expect(transcribeDictation(c)).rejects.toThrow('refused')
    expect(run).not.toHaveBeenCalled()
    expect(await rows()).toEqual([])
  })
})
