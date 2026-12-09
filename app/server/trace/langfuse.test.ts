import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LANGFUSE_TRACES_URL,
  MAX_ATTRIBUTE_BYTES,
  MAX_REQUEST_BYTES,
  cutAttribute,
  sendSpans,
  spanIdOf,
  toOtlpJson,
  traceIdOf,
  type OtlpBody,
  type OtlpSpan,
  type TraceSpan,
} from './langfuse.ts'

const TURN = 'turn_01HZX'
const AUTH = 'Basic cGstbGYtdGVzdDpzay1sZi10ZXN0'
const bytesOf = (text: string) => new TextEncoder().encode(text).length

const span = (over: Partial<TraceSpan> = {}): TraceSpan =>
  ({
    turnId: TURN,
    key: 'step',
    name: 'step',
    type: 'span',
    startMs: 1_765_000_000_000,
    endMs: 1_765_000_000_250,
    status: 'ok',
    attributes: {},
    chatId: 'chat_1',
    memberId: 'mem_1',
    memberName: 'Rosa Field',
    ...over,
  }) as TraceSpan

const generation: TraceSpan = {
  ...span(),
  key: 'gen-1',
  name: 'chat claude-sonnet-5-5',
  type: 'generation',
  model: 'claude-sonnet-5-5',
  usage: { input: 1200, output: 340, cacheRead: 9000, cacheWrite: 450 },
  costUsd: 0.0123,
  input: [{ role: 'user', content: 'How many returns this week?' }],
  output: { role: 'assistant', content: 'Seven.' },
}

const attrs = (s: OtlpSpan): Record<string, unknown> =>
  Object.fromEntries(s.attributes.map(({ key, value }) => [key, Object.values(value)[0]]))
const spansOf = (body: OtlpBody) => body.resourceSpans[0].scopeSpans[0].spans
const build = async (spans: TraceSpan[], known: string[] = []) => spansOf(await toOtlpJson(spans, { 'service.name': 'inhouse' }, known))

type Call = { url: string; init: RequestInit }
function recordingFetch(respond: () => Promise<Response> | Response = () => new Response('{}', { status: 200 })) {
  const calls: Call[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return respond()
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}
const bodiesOf = (calls: Call[]) => calls.map(({ init }) => init.body as string)

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ids', () => {
  it('derives the trace id from SHA-256 of the turn id', async () => {
    // SHA-256("abc") = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
    expect(await traceIdOf('abc')).toBe('ba7816bf8f01cfea414140de5dae2223')
    expect(await traceIdOf(TURN)).toBe(await traceIdOf(TURN))
    expect(await traceIdOf(TURN)).toMatch(/^[0-9a-f]{32}$/)
  })

  it('derives span ids from the turn id and key, kept apart by a separator', async () => {
    expect(await spanIdOf(TURN, 'gen-1')).toBe(await spanIdOf(TURN, 'gen-1'))
    expect(await spanIdOf(TURN, 'gen-1')).toMatch(/^[0-9a-f]{16}$/)
    expect(await spanIdOf(TURN, 'gen-1')).not.toBe(await spanIdOf(TURN, 'gen-2'))
    expect(await spanIdOf('ab', 'c')).not.toBe(await spanIdOf('a', 'bc'))
  })
})

describe('toOtlpJson', () => {
  it('maps a generation to the Langfuse and GenAI attributes', async () => {
    const [s] = await build([generation])
    const a = attrs(s!)
    expect(a['langfuse.observation.type']).toBe('generation')
    expect(a['gen_ai.request.model']).toBe('claude-sonnet-5-5')
    // Inclusive of cache, as Langfuse expects: 1200 + 9000 + 450.
    expect(a['gen_ai.usage.input_tokens']).toBe('10650')
    expect(a['gen_ai.usage.output_tokens']).toBe('340')
    expect(a['gen_ai.usage.cache_read.input_tokens']).toBe('9000')
    expect(a['gen_ai.usage.cache_creation.input_tokens']).toBe('450')
    expect(a['gen_ai.usage.cost']).toBe(0.0123)
    expect(JSON.parse(a['langfuse.observation.input'] as string)).toEqual(generation.input)
    expect(JSON.parse(a['langfuse.observation.output'] as string)).toEqual(generation.output)
    expect(s!.startTimeUnixNano).toBe('1765000000000000000')
    expect(s!.endTimeUnixNano).toBe('1765000000250000000')
    expect(s!.traceId).toBe(await traceIdOf(TURN))
    expect(s!.spanId).toBe(await spanIdOf(TURN, 'gen-1'))
  })

  it('puts the session, user and member name on every span', async () => {
    const spans = await build([
      span({ key: 'turn', name: 'turn', type: 'agent' }),
      generation,
      span({ key: 'tool-1', type: 'tool', parentKey: 'gen-1' }),
      span({ key: 'note', type: 'event' }),
    ])
    for (const s of spans) {
      const a = attrs(s)
      expect(a['langfuse.session.id']).toBe('chat_1')
      expect(a['langfuse.user.id']).toBe('mem_1')
      expect(a['langfuse.trace.metadata.member_name']).toBe('Rosa Field')
    }
    expect(attrs(spans[0]!)['langfuse.trace.name']).toBe('turn')
  })

  it('links each span to its parent, children of the root by default', async () => {
    const [root, gen, tool] = await build([
      span({ key: 'turn', name: 'turn', type: 'agent' }),
      generation,
      span({ key: 'tool-1', type: 'tool', parentKey: 'gen-1' }),
    ])
    expect(root!.parentSpanId).toBeUndefined()
    expect(gen!.parentSpanId).toBe(await spanIdOf(TURN, 'turn'))
    expect(tool!.parentSpanId).toBe(await spanIdOf(TURN, 'gen-1'))
    expect(gen!.spanId).toBe(tool!.parentSpanId)
  })

  it('marks an error span with status and level', async () => {
    const [s] = await build([span({ status: 'error', statusMessage: 'hub answered 502' })])
    expect(s!.status).toEqual({ code: 2, message: 'hub answered 502' })
    expect(attrs(s!)['langfuse.observation.level']).toBe('ERROR')
  })

  it('refuses a caller attribute that would overwrite an exporter field', async () => {
    await expect(build([span({ attributes: { 'langfuse.session.id': 'other' } })])).rejects.toThrow()
    await expect(build([span({ key: 'turn', parentKey: 'x' })])).rejects.toThrow()
  })

  it('scrubs input, output, status messages and string attributes', async () => {
    const key = `sk-ant-api03-${'Q'.repeat(40)}`
    const known = 'brand-webhook-secret-123'
    const spans = await build(
      [
        span({
          input: { messages: [{ role: 'user', content: `my key is ${key}` }] },
          output: [`echo ${known}`],
          statusMessage: `failed with ${key}`,
          attributes: { 'inhouse.note': `uses ${known}`, 'inhouse.count': 3 },
        }),
      ],
      [known],
    )
    const text = JSON.stringify(spans)
    expect(text).not.toContain('sk-ant-')
    expect(text).not.toContain(known)
    expect(attrs(spans[0]!)['inhouse.count']).toBe('3')
  })
})

const escapedBytesOf = (text: string) => bytesOf(JSON.stringify(text)) - 2

describe('cutAttribute', () => {
  it('leaves values up to 1 MB alone', () => {
    const text = 'a'.repeat(MAX_ATTRIBUTE_BYTES)
    expect(cutAttribute(text)).toBe(text)
  })

  it('cuts a larger value to 1 MB of escaped JSON with a marker, on a character boundary', () => {
    // 'é' is 2 bytes; quotes and control characters grow when escaped; an emoji is a surrogate pair.
    const texts = ['x' + 'é'.repeat(MAX_ATTRIBUTE_BYTES), 'b'.repeat(MAX_ATTRIBUTE_BYTES + 1), '"'.repeat(MAX_ATTRIBUTE_BYTES), '\u0001'.repeat(MAX_ATTRIBUTE_BYTES), 'y' + '😀'.repeat(MAX_ATTRIBUTE_BYTES / 2)]
    for (const text of texts) {
      const cut = cutAttribute(text)
      const marker = / \[cut: (\d+) bytes\]$/.exec(cut)
      expect(marker).not.toBeNull()
      expect(escapedBytesOf(cut)).toBeLessThanOrEqual(MAX_ATTRIBUTE_BYTES)
      const kept = cut.slice(0, marker!.index)
      expect(text.startsWith(kept)).toBe(true)
      expect(kept).not.toMatch(/[\uD800-\uDBFF]$/)
      expect(escapedBytesOf(kept) + Number(marker![1])).toBe(escapedBytesOf(text))
    }
  })

  it('keeps the longest prefix that fits, from a value many times the cap', () => {
    const text = 'q'.repeat(MAX_ATTRIBUTE_BYTES * 16)
    const cut = cutAttribute(text)
    const kept = cut.slice(0, / \[cut: \d+ bytes\]$/.exec(cut)!.index)
    const marker = cut.length - kept.length
    expect(escapedBytesOf(kept) + marker).toBeLessThanOrEqual(MAX_ATTRIBUTE_BYTES)
    expect(escapedBytesOf(text.slice(0, kept.length + 1)) + marker).toBeGreaterThan(MAX_ATTRIBUTE_BYTES)
  })

  it('is applied to every span attribute', async () => {
    const [s] = await build([span({ input: 'z'.repeat(MAX_ATTRIBUTE_BYTES * 2) })])
    const input = attrs(s!)['langfuse.observation.input'] as string
    expect(bytesOf(input)).toBeLessThanOrEqual(MAX_ATTRIBUTE_BYTES)
    expect(input).toMatch(/\[cut: \d+ bytes\]$/)
  })
})

describe('sendSpans', () => {
  it('posts to the US endpoint with Basic auth and ingestion version 4', async () => {
    const { calls, fetchImpl } = recordingFetch()
    expect(await sendSpans([generation], { authHeader: AUTH, known: [] }, fetchImpl)).toBe('sent')
    expect(calls).toHaveLength(1)
    const { url, init } = calls[0]!
    expect(url).toBe(LANGFUSE_TRACES_URL)
    expect(url).toBe('https://us.cloud.langfuse.com/api/public/otel/v1/traces')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({
      'Content-Type': 'application/json',
      Authorization: AUTH,
      'x-langfuse-ingestion-version': '4',
    })
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(init.signal!.aborted).toBe(false)
    expect(spansOf(JSON.parse(init.body as string))[0]!.spanId).toBe(await spanIdOf(TURN, 'gen-1'))
  })

  it('never sends a fake Anthropic key from an input', async () => {
    const { calls, fetchImpl } = recordingFetch()
    const key = `sk-ant-api03-${'k'.repeat(60)}`
    await sendSpans([span({ input: { prompt: `use ${key} please` } })], { authHeader: AUTH, known: [] }, fetchImpl)
    expect(bodiesOf(calls).join('')).not.toContain(key)
  })

  it('splits spans into requests under 4 MB, each span sent once', async () => {
    const { calls, fetchImpl } = recordingFetch()
    const spans = Array.from({ length: 12 }, (_, i) =>
      span({ key: `s${i}`, input: 'i'.repeat(700_000), output: 'o'.repeat(700_000) }),
    )
    expect(await sendSpans(spans, { authHeader: AUTH, known: [] }, fetchImpl)).toBe('sent')
    expect(calls.length).toBeGreaterThan(1)
    const sent: string[] = []
    for (const body of bodiesOf(calls)) {
      expect(bytesOf(body)).toBeLessThan(MAX_REQUEST_BYTES)
      sent.push(...spansOf(JSON.parse(body)).map((s) => s.spanId))
    }
    expect(sent.sort()).toEqual((await Promise.all(spans.map((s) => spanIdOf(TURN, s.key)))).sort())
  })

  it('sends nothing for no spans', async () => {
    const { calls, fetchImpl } = recordingFetch()
    expect(await sendSpans([], { authHeader: AUTH, known: [] }, fetchImpl)).toBe('sent')
    expect(calls).toHaveLength(0)
  })

  const failures: [string, () => Promise<Response> | Response, unknown][] = [
    ['a non-2xx answer', () => new Response('bad key sk-lf-zzz', { status: 401 }), 401],
    ['a timeout', () => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError')), 'timeout'],
    ['a network error', () => Promise.reject(new TypeError('fetch failed')), 'network'],
    ['a partial success', () => new Response(JSON.stringify({ partialSuccess: { rejectedSpans: '1' } })), 'rejected'],
  ]
  for (const [what, respond, status] of failures) {
    it(`returns 'failed' on ${what}, logs one line and never throws`, async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { fetchImpl } = recordingFetch(respond)
      const secret = 'brand-known-secret-value'
      const result = await sendSpans([span({ input: secret })], { authHeader: AUTH, known: [secret] }, fetchImpl)
      expect(result).toBe('failed')
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith({ event: 'trace_export_failed', status })
    })
  }

  it("returns 'failed' without sending a span that can't fit in one request", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { calls, fetchImpl } = recordingFetch()
    const big = 'w'.repeat(MAX_ATTRIBUTE_BYTES)
    const huge = span({ key: 'huge', input: big, output: big, attributes: { 'inhouse.a': big, 'inhouse.b': big, 'inhouse.c': big } })
    expect(await sendSpans([huge, span({ key: 'small' })], { authHeader: AUTH, known: [] }, fetchImpl)).toBe('failed')
    expect(warn).toHaveBeenCalledWith({ event: 'trace_export_failed', status: 'too_large' })
    expect(calls).toHaveLength(1)
    expect(spansOf(JSON.parse(calls[0]!.init.body as string)).map((s) => s.spanId)).toEqual([await spanIdOf(TURN, 'small')])
  })

  it("returns 'failed' for a malformed span without throwing", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { calls, fetchImpl } = recordingFetch()
    const result = await sendSpans([span({ attributes: { 'inhouse.n': Number.NaN } })], { authHeader: AUTH, known: [] }, fetchImpl)
    expect(result).toBe('failed')
    expect(warn).toHaveBeenCalledWith({ event: 'trace_export_failed', status: 'invalid' })
    expect(calls).toHaveLength(0)
  })
})
