// A model call as a generation. Ways it can go wrong: a long conversation's input is cut at its end, so the reader loses
// the messages the call answered and gets broken JSON; a message is cut part way; a short one is touched at all; the
// time to first token is lost.
import { describe, expect, it } from 'vitest'
import { MAX_ATTRIBUTE_BYTES, escapedBytes, toOtlpJson } from './langfuse.ts'
import { generationSpan, inputOfRequest } from './generation.ts'
import type { GenerationFacts } from './generation.ts'

const msg = (i: number, size: number) => ({ role: i % 2 === 0 ? 'user' : 'assistant', content: `#${i} ${'m'.repeat(size)}` })

describe('a generation input', () => {
  it('is left alone while it fits', () => {
    const body = { model: 'x', max_tokens: 10, system: 'be brief', messages: [msg(0, 10), msg(1, 10)], tools: [{ name: 't' }] }
    expect(inputOfRequest(body)).toEqual({ system: 'be brief', messages: body.messages, tools: body.tools })
  })

  it('over the cap, keeps the newest whole messages behind one marker, as valid JSON under the cap', () => {
    const messages = Array.from({ length: 40 }, (_, i) => msg(i, 100_000))
    const input = inputOfRequest({ system: 's', messages })
    const kept = input.messages as unknown[]
    const marker = kept[0] as { cut: string }
    const n = Number(/^(\d+) earlier messages left out$/.exec(marker.cut)![1])
    expect(n).toBeGreaterThan(0)
    // The newest messages, whole and in order, the last one included.
    expect(kept.slice(1)).toEqual(messages.slice(n))
    const text = JSON.stringify(input)
    expect(escapedBytes(text)).toBeLessThanOrEqual(MAX_ATTRIBUTE_BYTES)
    // The fewest dropped: one more message back would not fit.
    expect(escapedBytes(JSON.stringify({ system: 's', messages: [marker, ...messages.slice(n - 1)] }))).toBeGreaterThan(MAX_ATTRIBUTE_BYTES - 64 * 1024)
  })

  it('exports whole after the exporter scrubs it: no cut marker, parses back to the fitted input', async () => {
    const messages = Array.from({ length: 30 }, (_, i) => msg(i, 100_000))
    const input = inputOfRequest({ messages })
    const span = generationSpan({ ...facts, input })
    const [s] = (await toOtlpJson([span], {}, [])).resourceSpans[0].scopeSpans[0].spans
    const value = s!.attributes.find(a => a.key === 'langfuse.observation.input')!.value as { stringValue: string }
    expect(value.stringValue).not.toMatch(/\[cut: \d+ bytes\]$/)
    expect(JSON.parse(value.stringValue)).toEqual(input)
  })

  it('one last message too big on its own is kept, for the exporter to cut', () => {
    const messages = [msg(0, 10), msg(1, MAX_ATTRIBUTE_BYTES * 2)]
    expect(inputOfRequest({ messages }).messages).toEqual([{ cut: '1 earlier messages left out' }, messages[1]])
  })
})

const facts: GenerationFacts = {
  turnId: 't_g', callId: 'call_1', chatId: 'c_g', memberId: 'm_g', model: 'claude-sonnet-5-5', startMs: 1_800_000_000_000, endMs: 1_800_000_002_000,
  close: 'tally', status: 200, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, webSearches: 0 },
  micro: 10, input: {}, output: {},
}

describe('web searches', () => {
  it('a call that searched carries its searches and the input its hold covered; one that did not, neither', () => {
    const searched = generationSpan({ ...facts, held: { inputTokens: 25_000, bound: 'counted' }, usage: { ...facts.usage, inputTokens: 21_400, webSearches: 2 } })
    expect(searched.attributes).toMatchObject({ 'inhouse.web_searches': 2, 'inhouse.held_input_tokens': 25_000, 'inhouse.held_bound': 'counted' })
    const plain = generationSpan({ ...facts, held: { inputTokens: 5_000, bound: 'counted' } })
    expect(plain.attributes).not.toHaveProperty('inhouse.web_searches')
    expect(plain.attributes).not.toHaveProperty('inhouse.held_input_tokens')
    expect(plain.attributes).not.toHaveProperty('inhouse.held_bound')
  })
})

describe('time to first token', () => {
  it('is the send time plus the first byte, as Langfuse reads it; absent when no byte came', async () => {
    const span = generationSpan({ ...facts, firstByteMs: 450 })
    expect(span).toMatchObject({ completionStartMs: facts.startMs + 450 })
    const [s] = (await toOtlpJson([span], {}, [])).resourceSpans[0].scopeSpans[0].spans
    expect(s!.attributes).toContainEqual({ key: 'langfuse.observation.completion_start_time', value: { stringValue: new Date(facts.startMs + 450).toISOString() } })
    expect(generationSpan(facts)).not.toHaveProperty('completionStartMs')
  })
})
