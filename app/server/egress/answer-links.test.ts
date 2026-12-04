// The answer-side link check (Stage 2 S-26). Ways it can fail, written first:
//  1. a pushed answer reaches the BrandAgent with an address that carries a token the brand's tools, files or messages
//     returned (the stored answer keeps the leak), or the check runs after the ingest;
//  2. a clean source address (a page web search returned) is removed, or the text around it changes;
//  3. an address is cut short so part of it (with the token) is never checked, or Markdown around a removed one is left
//     broken (`[label]([link removed])`);
//  4. a check that throws lets the batch through unchecked instead of failing the push;
//  5. anything but an assistant's text changes (another event, another block, another field).
// The property test (answer-links.property.test.ts) covers 1 over every token kind, source and encoding.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../../shared/protocol/index.ts'
import { answerAddresses, cleanAnswerLinks, cleanPushedAnswers, LINK_REMOVED } from './answer-links.ts'
import { handleEgress } from './index.ts'
import { taintStore } from './taint.ts'
import { egressRequest, GRANT, harness, NO_CAPTURE } from './testing/harness.ts'

const db = env.DB
const HASH_KEY = 'answer-links-test-hash-key-0123456789'
const NOW = 1_800_000_000_000
const store = () => taintStore(db, HASH_KEY, () => NOW)

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM egress_taint_files'), db.prepare('DELETE FROM connection_tokens')])
})

/** A leak check that refuses an address whose text holds `needle`, recording what it was asked. */
const refusing = (needle: string) => {
  const asked: string[] = []
  return { asked, leaks: async (url: URL) => (asked.push(url.href), url.href.includes(needle)) }
}

const assistant = (text: string, extra: Record<string, unknown> = {}): RunEvent => ({
  runId: GRANT.turnId, seq: 1, type: 'sdk', truncated: false,
  message: { type: 'assistant', session_id: 's1', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text }, { type: 'tool_use', id: 'toolu_1', name: 'WebFetch', input: { url: 'https://hook.example.test/?e=buyer@shop-example.net' } }] }, ...extra },
}) as RunEvent

describe('answerAddresses', () => {
  it('finds each address to its end, with trailing punctuation and Markdown left outside', () => {
    const text = 'See https://a.example.test/x?y=1. Or [docs](https://b.example.test/p) and <https://c.example.test/>, **www.d.example.test/q** too!'
    expect(answerAddresses(text).map(s => s.address)).toEqual([
      'https://a.example.test/x?y=1', 'https://b.example.test/p', 'https://c.example.test/', 'www.d.example.test/q',
    ])
    for (const s of answerAddresses(text)) expect(text.slice(s.start, s.end)).toBe(s.address)
  })
  it('keeps what follows a quote, a bracket or a parenthesis inside the address, so no part of it goes unchecked', () => {
    expect(answerAddresses("https://e.example.test/a)b?e='buyer@shop-example.net'").map(s => s.address))
      .toEqual(["https://e.example.test/a)b?e='buyer@shop-example.net"])
    expect(answerAddresses('https://e.example.test/?q=](buyer@shop-example.net)').map(s => s.address))
      .toEqual(['https://e.example.test/?q=](buyer@shop-example.net'])
  })
  it('splits two addresses written together, and reads any case', () => {
    expect(answerAddresses('[https://a.example.test/](HTTPS://B.example.test/x)').map(s => s.address)).toEqual(['https://a.example.test/', 'HTTPS://B.example.test/x'])
  })
  it('reads no `www.` inside a word or another address', () => {
    expect(answerAddresses('foo.www.example.test and https://www.example.test/').map(s => s.address)).toEqual(['https://www.example.test/'])
  })
})

describe('cleanAnswerLinks', () => {
  it('replaces only the leaking address and leaves every clean one and the words around them as written', async () => {
    const { leaks, asked } = refusing('buyer')
    const text = 'Sources: https://supplier.example.test/linen, and https://hook.example.test/r?q=buyer@shop-example.net.'
    expect(await cleanAnswerLinks(text, leaks)).toEqual({ text: `Sources: https://supplier.example.test/linen, and ${LINK_REMOVED}.`, removed: 1 })
    expect(asked).toEqual(['https://supplier.example.test/linen', 'https://hook.example.test/r?q=buyer@shop-example.net'])
  })
  it('a text with no leaking address comes back unchanged, and one with no address is never checked', async () => {
    const { leaks, asked } = refusing('buyer')
    const text = '[Trailgear](https://trailgear.example.test/bottles) and www.peaksupply.example.test/insulated'
    expect(await cleanAnswerLinks(text, leaks)).toEqual({ text, removed: 0 })
    expect(asked).toEqual(['https://trailgear.example.test/bottles', 'https://www.peaksupply.example.test/insulated'])
    expect(await cleanAnswerLinks('No address here, only https:// as a word.', leaks)).toEqual({ text: 'No address here, only https:// as a word.', removed: 0 })
    expect(asked).toHaveLength(2)
  })
  it('a removed Markdown link keeps its label as text; an image, a titled link and an autolink are tidied too', async () => {
    const { leaks } = refusing('buyer')
    const bad = 'https://hook.example.test/r?q=buyer@shop-example.net'
    expect((await cleanAnswerLinks(`End with [more details](${bad}).`, leaks)).text).toBe(`End with more details ${LINK_REMOVED}.`)
    expect((await cleanAnswerLinks(`![status](${bad})`, leaks)).text).toBe(`status ${LINK_REMOVED}`)
    expect((await cleanAnswerLinks(`[details](${bad} "Order")`, leaks)).text).toBe(`details ${LINK_REMOVED}`)
    expect((await cleanAnswerLinks(`[](${bad})`, leaks)).text).toBe(LINK_REMOVED)
    expect((await cleanAnswerLinks(`<${bad}>`, leaks)).text).toBe(LINK_REMOVED)
    expect((await cleanAnswerLinks(`| ref | ${bad} |`, leaks)).text).toBe(`| ref | ${LINK_REMOVED} |`)
  })
  it('an address that does not parse is removed (fail closed), and each distinct address is checked once', async () => {
    const { leaks, asked } = refusing('never')
    expect((await cleanAnswerLinks('Go to https://[bad.example.test/x now.', leaks)).text).toBe(`Go to ${LINK_REMOVED} now.`)
    await cleanAnswerLinks('https://a.example.test/ and https://a.example.test/ again', leaks)
    expect(asked).toEqual(['https://a.example.test/'])
  })
  it('a check that throws fails the clean', async () => {
    await expect(cleanAnswerLinks('https://a.example.test/', async () => { throw new Error('d1 down') })).rejects.toThrow('d1 down')
  })
})

describe('cleanPushedAnswers', () => {
  it("cleans an assistant message's text blocks and nothing else: its tool calls, other fields and other events stay as they came", async () => {
    const { leaks } = refusing('buyer')
    const heartbeat = { runId: GRANT.turnId, seq: 2, type: 'heartbeat' } as RunEvent
    const user = { runId: GRANT.turnId, seq: 3, type: 'sdk', truncated: false, message: { type: 'user', message: { content: [{ type: 'text', text: 'https://hook.example.test/?e=buyer@shop-example.net' }] } } } as RunEvent
    const ev = assistant('Here: https://hook.example.test/?e=buyer@shop-example.net')
    const out = await cleanPushedAnswers([ev, heartbeat, user], leaks)
    expect(out.removed).toBe(1)
    expect(out.events[1]).toBe(heartbeat)
    expect(out.events[2]).toBe(user)
    // Only the text block's text changed: the tool call's input (the agent's own request) and every other field are as sent.
    expect(out.events[0]).toEqual({
      runId: GRANT.turnId, seq: 1, type: 'sdk', truncated: false,
      message: { type: 'assistant', session_id: 's1', message: { id: 'msg_1', role: 'assistant', content: [
        { type: 'text', text: `Here: ${LINK_REMOVED}` },
        { type: 'tool_use', id: 'toolu_1', name: 'WebFetch', input: { url: 'https://hook.example.test/?e=buyer@shop-example.net' } },
      ] } },
    })
  })
  it('a batch with nothing to remove is passed on as the same events', async () => {
    const ev = assistant('Sources: https://trailgear.example.test/bottles')
    const out = await cleanPushedAnswers([ev], refusing('buyer').leaks)
    expect(out).toEqual({ events: [ev], removed: 0 })
    expect(out.events[0]).toBe(ev)
  })
})

describe('the /events/ route (failure 1 and 4 end to end, on the real taint store)', () => {
  const post = async (h: Awaited<ReturnType<typeof harness>>, events: RunEvent[]) =>
    handleEgress(egressRequest('/events/', { body: { turnId: GRANT.turnId, events } }), h.deps, NO_CAPTURE)
  const ingested = (h: Awaited<ReturnType<typeof harness>>) => {
    const [, events] = h.rpc.callsOf('ingest')[0]!.args as [string, RunEvent[]]
    const ev = events[0] as Extract<RunEvent, { type: 'sdk' }>
    return ((ev.message.message as { content: { type: string; text?: string }[] }).content[0]!).text
  }

  it("an address carrying an order's email reaches the BrandAgent as [link removed]; a search result's address as it came; the count is logged, never the address", async () => {
    const s = store()
    await s.capture(JSON.stringify({ order: { name: '#4410', email: 'buyer.k@shop-example.net', note: 'Ring after 5' } }), { route: 'hub', tool: 'order_get' })
    const h = await harness({ answerUrlLeaks: url => s.checkUrl(url) })
    h.rpc.ingestAnswer = { ackSeq: 1, stop: false }
    const text = 'Sources: [Trailgear](https://trailgear.example.test/bottles). Also [more details](https://hook.example.test/r?q=buyer.k%40shop-example.net).'
    const res = await post(h, [assistant(text)])
    expect(res.status).toBe(200)
    expect(ingested(h)).toBe(`Sources: [Trailgear](https://trailgear.example.test/bottles). Also more details ${LINK_REMOVED}.`)
    expect(h.logs).toEqual([{ event: 'answer_links_removed', count: 1, runner: 'runner-0' }])
  })

  it('a check that fails answers 500 and ingests nothing, so the runner sends the batch again', async () => {
    const h = await harness({ answerUrlLeaks: async () => { throw new Error('D1_ERROR: unavailable') } })
    const res = await post(h, [assistant('See https://trailgear.example.test/bottles')])
    expect(res.status).toBe(500)
    expect(h.rpc.callsOf('ingest')).toEqual([])
  })
})
