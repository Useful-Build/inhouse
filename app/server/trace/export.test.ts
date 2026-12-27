// The export's one door. Ways it can go wrong: it sends with no key; a hung Langfuse holds the caller past 5 s or
// throws into it; a failure logs a body or the key, or logs more than once; a huge turn makes a request Langfuse refuses;
// a Worker secret (or a part of one) is not in the scrubber's list.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LANGFUSE_TRACES_URL, MAX_REQUEST_BYTES, ROOT_KEY } from './langfuse.ts'
import type { TraceSpan } from './langfuse.ts'
import { EXPORT_DEADLINE_MS, exportConfig, exportSpans, knownSecrets, spanSink } from './export.ts'

const PUB = 'pk-lf-0000aaaa'
const SEC = 'sk-lf-1111bbbb2222cccc'
const KEY = btoa(`${PUB}:${SEC}`)
const root: TraceSpan = {
  turnId: 't_x', key: ROOT_KEY, name: 'turn', type: 'agent', startMs: 1_000, endMs: 2_000, status: 'ok', attributes: {},
  input: 'hello', output: 'hi', chatId: 'c_x', memberId: 'm_x',
}
const config = { authHeader: `Basic ${KEY}`, known: knownSecrets({ TRACE_EXPORT_KEY: KEY }) }

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('the key', () => {
  it('no key (unset, empty or blank) means no config and no sink: nothing is built or sent', () => {
    const waitUntil = vi.fn()
    for (const TRACE_EXPORT_KEY of [undefined, '', '   ']) {
      expect(exportConfig({ TRACE_EXPORT_KEY })).toBeNull()
      expect(spanSink({ TRACE_EXPORT_KEY }, waitUntil)).toBeUndefined()
    }
    expect(waitUntil).not.toHaveBeenCalled()
  })

  it('the auth header is Basic over the key as stored', () => {
    expect(exportConfig({ TRACE_EXPORT_KEY: ` ${KEY}\n` })?.authHeader).toBe(`Basic ${KEY}`)
  })

  it('knows every Worker secret, each Shopify secret alone, and the Langfuse key decoded and its secret half', () => {
    const known = knownSecrets({
      AUDIT_HASH_KEY: 'audit-hash-key-value', AI_GATEWAY_TOKEN: 'gw-token-value', SHOPIFY_WEBHOOK_SECRETS: '["shpss_one111", "shpss_two222"]', TRACE_EXPORT_KEY: KEY,
    })
    for (const v of ['audit-hash-key-value', 'gw-token-value', '["shpss_one111", "shpss_two222"]', 'shpss_one111', 'shpss_two222', KEY, `${PUB}:${SEC}`, SEC]) {
      expect(known).toContain(v)
    }
  })
})

describe('the send never slows or breaks its caller', () => {
  it('a fetch that never settles: the export ends failed at 5 s, with one timeout line and no throw', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const never = vi.fn(() => new Promise<Response>(() => {}))
    let done: string | undefined
    const p = exportSpans([root], config, never).then(r => (done = r))
    await vi.advanceTimersByTimeAsync(EXPORT_DEADLINE_MS - 1)
    expect(done).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await p
    expect(done).toBe('failed')
    expect(never).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls).toEqual([[{ event: 'trace_export_failed', status: 'timeout' }]])
  })

  it('a body that never ends is bounded the same way', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const hung = async () => new Response(new ReadableStream({ start() {} }), { status: 200 })
    const p = exportSpans([root], config, hung)
    await vi.advanceTimersByTimeAsync(EXPORT_DEADLINE_MS)
    expect(await p).toBe('failed')
    expect(warn.mock.calls).toEqual([[{ event: 'trace_export_failed', status: 'timeout' }]])
  })

  it('a fetch that throws, a 401 and a 503 each end failed with one line naming only the status', async () => {
    for (const [fetcher, status] of [
      [async () => { throw new TypeError('connection reset') }, 'network'],
      [async () => new Response(`{"message":"bad key ${SEC}"}`, { status: 401 }), 401],
      [async () => new Response('down', { status: 503 }), 503],
    ] as const) {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      expect(await exportSpans([root], config, fetcher)).toBe('failed')
      expect(warn.mock.calls).toEqual([[{ event: 'trace_export_failed', status }]])
      vi.restoreAllMocks()
    }
  })

  it('a 200 whose partial result cannot be read ends failed with one line, and never throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const odd = async () => new Response('{"partialSuccess":{"rejectedSpans":{"toString":null}}}', { status: 200 })
    expect(await exportSpans([root], config, odd)).toBe('failed')
    expect(warn.mock.calls).toEqual([[{ event: 'trace_export_failed', status: 'threw' }]])
  })

  it('an accepted send is one POST to the Langfuse US endpoint with the key, and logs nothing', async () => {
    const warn = vi.spyOn(console, 'warn')
    const seen: { url: string; init: RequestInit }[] = []
    const ok = async (url: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(url), init: init! })
      return new Response('{}', { status: 200 })
    }
    expect(await exportSpans([root], config, ok)).toBe('sent')
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe(LANGFUSE_TRACES_URL)
    expect(LANGFUSE_TRACES_URL).toBe('https://us.cloud.langfuse.com/api/public/otel/v1/traces')
    expect(new Headers(seen[0]!.init.headers).get('authorization')).toBe(`Basic ${KEY}`)
    expect(warn).not.toHaveBeenCalled()
  })

  it('an empty 204 or 205 answer is a send that landed, not a network failure', async () => {
    const warn = vi.spyOn(console, 'warn')
    for (const status of [204, 205]) expect(await exportSpans([root], config, async () => new Response(null, { status }))).toBe('sent')
    expect(warn).not.toHaveBeenCalled()
  })

  it('no spans: no request', async () => {
    const f = vi.fn()
    expect(await exportSpans([], config, f)).toBe('empty')
    expect(f).not.toHaveBeenCalled()
  })
})

describe('the sink', () => {
  it('runs the send under waitUntil; a build that rejects is one line, never a throw', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const kept: Promise<unknown>[] = []
    const f = vi.fn(async () => new Response('{}'))
    const sink = spanSink({ TRACE_EXPORT_KEY: KEY }, p => void kept.push(p), f)!
    sink([root])
    sink(Promise.resolve(null))
    sink(Promise.reject(new RangeError('bad row')))
    expect(await Promise.all(kept)).toEqual(['sent', 'empty', 'failed'])
    expect(f).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls).toEqual([[{ event: 'trace_export_failed', status: 'build', error: 'RangeError' }]])
  })

  it('a waitUntil that throws is caught', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const sink = spanSink({ TRACE_EXPORT_KEY: KEY }, () => { throw new Error('no context') }, async () => new Response('{}'))!
    expect(() => sink([root])).not.toThrow()
  })
})

describe('size', () => {
  it('a 3 MB tool result exports without a 413: cut at 1 MB with a marker, every request under 4 MB', async () => {
    const bodies: string[] = []
    const keep = async (_: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init!.body))
      return new Response('{}')
    }
    const big = 'x'.repeat(3 * 1024 * 1024)
    const spans: TraceSpan[] = [root, ...[1, 2, 3, 4, 5].map((n): TraceSpan => ({ ...root, key: `tool:${n}`, type: 'tool', name: 'Read', output: { result: big } }))]
    expect(await exportSpans(spans, config, keep)).toBe('sent')
    expect(bodies.length).toBeGreaterThan(1)
    for (const b of bodies) expect(new TextEncoder().encode(b).length).toBeLessThan(MAX_REQUEST_BYTES)
    expect(bodies.join('')).toContain('[cut: ')
  })
})
