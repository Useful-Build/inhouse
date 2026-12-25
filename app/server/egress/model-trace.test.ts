// A model call's Langfuse generation, sent by the egress at the call's close. Ways it can go wrong: no sink still costs
// a collector; the generation misses the request, the answer (text, thinking, a tool call's input), the usage or the
// cost the ledger books; a cut or refused call reads as a whole answer; the sink sees the run token.
import { describe, expect, it } from 'vitest'
import type { TraceSpan } from '../trace/langfuse.ts'
import { createOutputCollector, MAX_OUTPUT_CHARS } from '../trace/generation.ts'
import { handleEgress } from './index.ts'
import { egressRequest, GRANT, harness, sseFeed, TOKEN, NO_CAPTURE } from './testing/harness.ts'
import type { Harness } from './testing/harness.ts'
import { SEARCH_INPUT_ALLOWANCE } from '../model/request.ts'

const MSG = '/model/v1/messages'
const body = { model: 'claude-sonnet-5-6', max_tokens: 1000, system: 'You are Inhouse.', messages: [{ role: 'user', content: 'How many orders?' }], tools: [{ name: 'orders', input_schema: { type: 'object' } }] }
const call = (h: Harness, b: unknown = body, signal?: AbortSignal) => handleEgress(egressRequest(MSG, { body: b, ...(signal ? { signal } : {}) }), h.deps, NO_CAPTURE)
const settle = (h: Harness) => Promise.all(h.waits)

async function traced(): Promise<{ h: Harness; sunk: TraceSpan[] }> {
  const sunk: TraceSpan[] = []
  const h = await harness({ traceSink: spans => void (async () => sunk.push(...((await spans) ?? [])))() }, { ...GRANT, requestId: 'req-g' })
  return { h, sunk }
}

describe('the generation of a whole answer', () => {
  it('carries the request, the answer, the usage and the booked cost, in the turn and keyed by the call', async () => {
    const { h, sunk } = await traced()
    h.answer = async () => Response.json({ type: 'message', content: [{ type: 'text', text: 'Twelve.' }], usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 200, cache_creation_input_tokens: 100 } })
    expect((await call(h)).status).toBe(200)
    await settle(h)
    expect(sunk).toHaveLength(1)
    const g = sunk[0]!
    const released = h.rpc.callsOf('releaseModelCall')[0]!.args as [string, string, { usage: { micro: number } }]
    expect(g).toMatchObject({
      turnId: GRANT.turnId, key: `gen:${released[1]}`, type: 'generation', name: 'claude-sonnet-5-6', model: 'claude-sonnet-5-6', status: 'ok',
      chatId: GRANT.chatId, memberId: GRANT.memberId,
      input: { system: 'You are Inhouse.', messages: body.messages, tools: body.tools },
      output: { role: 'assistant', content: [{ type: 'text', text: 'Twelve.' }] },
      usage: { input: 1000, output: 500, cacheRead: 200, cacheWrite: 100 },
      attributes: { 'inhouse.turn_id': GRANT.turnId, 'inhouse.request_id': 'req-g', 'inhouse.close': 'tally', 'http.response.status_code': 200, 'gen_ai.request.max_tokens': 1000 },
    })
    expect(g.type === 'generation' && g.costUsd).toBe(released[2].usage.micro / 1_000_000)
    expect(g.type === 'generation' && g.costUsd).toBeGreaterThan(0)
    expect(JSON.stringify(sunk)).not.toContain(TOKEN)
  })

  it("the model service's own error is a failed generation at zero cost", async () => {
    const { h, sunk } = await traced()
    h.answer = async () => Response.json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, { status: 529 })
    await call(h)
    await settle(h)
    expect(sunk[0]).toMatchObject({ status: 'error', statusMessage: 'refused', costUsd: 0, attributes: { 'inhouse.close': 'refused' } })
  })

  it("a rate limit in the gateway's own body is a refused generation at zero cost; its 524 is a cut one at the worst case", async () => {
    for (const [status, close] of [[429, 'refused'], [524, 'cut']] as const) {
      const { h, sunk } = await traced()
      h.answer = async () => Response.json({ success: false, error: [{ code: 2003, message: 'Rate limited' }] }, { status })
      await call(h)
      await settle(h)
      expect(sunk[0]).toMatchObject({ status: 'error', statusMessage: close, attributes: { 'inhouse.close': close, 'http.response.status_code': status } })
      const { costUsd } = sunk[0] as { costUsd: number }
      if (close === 'refused') expect(costUsd).toBe(0)
      else expect(costUsd).toBeGreaterThan(0)
    }
  })

  it('no sink: nothing is built, and the answer is the same', async () => {
    const h = await harness()
    h.answer = async () => Response.json({ type: 'message', content: [{ type: 'text', text: 'Twelve.' }], usage: { input_tokens: 1, output_tokens: 1 } })
    const res = await call(h)
    await settle(h)
    expect(await res.json()).toMatchObject({ content: [{ type: 'text', text: 'Twelve.' }] })
    expect(h.deps.traceSink).toBeUndefined()
  })
})

describe('the generation of a call that searched', () => {
  const searching = (maxTokens: number) => ({ ...body, max_tokens: maxTokens, tools: [...body.tools, { type: 'web_search_20250305', name: 'web_search', max_uses: 2 }] })
  const searched = async () => Response.json({ type: 'message', content: [{ type: 'text', text: 'Twelve.' }], usage: { input_tokens: 9_000, output_tokens: 20, server_tool_use: { web_search_requests: 2 } } })
  // A small ask is held on its byte bound; a large one is counted first (its worst case is over the start hold).
  it.each([['bytes', 1000], ['counted', 32_000]] as const)('carries its searches, the input its hold covered and its %s bound, as admitted', async (bound, maxTokens) => {
    const { h, sunk } = await traced()
    h.settings['t:websearch'] = true
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 5_000 }) : searched())
    expect((await call(h, searching(maxTokens))).status).toBe(200)
    await settle(h)
    expect(h.upstreamCalls.some(c => c.path === '/v1/messages/count_tokens')).toBe(bound === 'counted')
    const admitted = h.rpc.callsOf('admitModelCall')[0]!.args[2] as { inputTokens: number }
    expect(admitted.inputTokens).toBeGreaterThanOrEqual(SEARCH_INPUT_ALLOWANCE)
    expect(sunk[0]?.attributes).toMatchObject({ 'inhouse.web_searches': 2, 'inhouse.held_input_tokens': admitted.inputTokens, 'inhouse.held_bound': bound })
  })

  // Never on the bytes bound there: a call that may search is counted first, so it can't ride unheld (model.ts).
  it.each(['counted'] as const)('on the one-call route too, with the %s bound its lease holds', async bound => {
    const sunk: TraceSpan[] = []
    const h = await harness({ admitOneCall: true, traceSink: spans => void (async () => sunk.push(...((await spans) ?? [])))() }, { ...GRANT, requestId: 'req-g' })
    h.settings['t:websearch'] = true
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 5_000 }) : searched())
    // The gate counts a call whose worst case is over a quarter of the turn's room: answered here, as that rule's own tests do.
    const grant = h.rpc.grants.values().next().value!
    if (bound === 'counted') h.rpc.admitModelAnswer = async ask => (ask.call.kind === 'counted' ? { granted: true, grant, worst: ask.call.worst } : { count: true, grant })
    expect((await call(h, searching(1000))).status).toBe(200)
    await settle(h)
    expect(h.upstreamCalls.some(c => c.path === '/v1/messages/count_tokens')).toBe(bound === 'counted')
    const held = (h.rpc.callsOf('admitModel').at(-1)!.args[0] as { call: { kind: string; worst: { inputTokens: number } } }).call
    expect(held.kind).toBe(bound)
    expect(held.worst.inputTokens).toBeGreaterThanOrEqual(SEARCH_INPUT_ALLOWANCE)
    expect(sunk[0]?.attributes).toMatchObject({ 'inhouse.web_searches': 2, 'inhouse.held_input_tokens': held.worst.inputTokens, 'inhouse.held_bound': bound })
  })
})

describe('the generation of a stream', () => {
  it('rebuilds thinking, text and a tool call from the events the caller got unchanged', async () => {
    const { h, sunk } = await traced()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, { headers: { 'content-type': 'text/event-stream' } })
    const res = await call(h, { ...body, stream: true })
    const reading = res.text()
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 50, output_tokens: 1 } } })
    feed.send({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })
    feed.send({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Count the ' } })
    feed.send({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'orders.' } })
    feed.send({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } })
    feed.send({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Let me ' } })
    feed.send({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'check.' } })
    feed.send({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu_1', name: 'orders', input: {} } })
    feed.send({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"day":' } })
    feed.send({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"today"}' } })
    feed.send({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 40 } })
    feed.send({ type: 'message_stop' })
    feed.end()
    const text = await reading
    await settle(h)
    expect(text).toContain('"thinking_delta"')
    expect(sunk).toHaveLength(1)
    expect(sunk[0]).toMatchObject({
      status: 'ok', usage: { input: 50, output: 40 },
      output: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Count the orders.' }, { type: 'text', text: 'Let me check.' }, { type: 'tool_use', id: 'tu_1', name: 'orders', input: { day: 'today' } }] },
    })
  })

  it('a stream the caller left is a cut generation with what came so far', async () => {
    const { h, sunk } = await traced()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, { headers: { 'content-type': 'text/event-stream' } })
    const ac = new AbortController()
    const res = await call(h, { ...body, stream: true }, ac.signal)
    const reader = res.body!.getReader()
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
    feed.send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Half' } })
    await reader.read()
    await reader.read()
    ac.abort()
    await settle(h)
    expect(sunk[0]).toMatchObject({ status: 'error', statusMessage: 'cut', attributes: { 'inhouse.close': 'cut' }, output: { content: [{ type: 'text', text: 'Half' }] } })
  })
})

describe('the output collector', () => {
  const enc = new TextEncoder()
  const ev = (e: object) => enc.encode(`event: x\ndata: ${JSON.stringify(e)}\n\n`)

  it('takes events split anywhere across chunks, and keeps a broken tool input as the text that came', () => {
    const c = createOutputCollector()
    const all = new Uint8Array([
      ...ev({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: 'n', input: {} } }),
      ...ev({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"a":' } }),
      ...enc.encode('data: not json\n\n'),
    ])
    for (let i = 0; i < all.length; i += 7) c.push(all.slice(i, i + 7))
    expect(c.output()).toEqual({ role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'n', input: '{"a":' }] })
  })

  it('stops keeping past its cap and says so', () => {
    const c = createOutputCollector()
    c.push(ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
    const piece = 'x'.repeat(100_000)
    for (let i = 0; i < 12; i++) c.push(ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } }))
    const out = c.output()
    expect(out.cut).toBe(true)
    expect((out.content[0] as { text: string }).text.length).toBeLessThanOrEqual(MAX_OUTPUT_CHARS)
  })
})
