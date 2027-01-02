// The answer-side link check (Stage 2 S-26). Ways it can fail, written first:
//  1. a pushed answer reaches the BrandAgent with an address that carries a token the brand's tools, files or messages
//     returned (the stored answer keeps the leak), or the check runs after the ingest;
//  2. a clean source address (a page web search returned) is removed, or the text around it changes;
//  3. an address is cut short so part of it (with the token) is never checked, or Markdown around a removed one is left
//     broken (`[label]([link removed])`);
//  4. a check that fails transiently lets the batch through unchecked instead of failing the push (one that fails for good
//     removes its address, so the runner's resend can't wedge on it);
//  5. anything but an assistant's text changes (another event, another block, another field).
// The property test (answer-links.property.test.ts) covers 1 over every token kind, source, encoding and Markdown form;
// shared/answer-links.test.ts covers where the scanner finds an address.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../../shared/protocol/index.ts'
import { JAMMED_MAX, PARSE_BUDGET, parseCost } from '../../shared/answer-links.ts'
import { ANSWER_REMOVED, CHECKS_MAX, cleanAnswerLinks, cleanPushedAnswers, isTransient, LINK_REMOVED, TOOL_LINKS } from './answer-links.ts'
import { handleEgress } from './index.ts'
import { taintStore } from './taint.ts'
import { answerWith, CONTEXT_CASES, EMAIL, KANJI_CASES, KANJI_PATH, kanjiLeaks, ORDER, orderLeaks, ROUND4_CASES, SOURCE, SPACE_CASES } from './testing/answer-link-cases.ts'
import { egressRequest, GRANT, harness, NO_CAPTURE } from './testing/harness.ts'

const db = env.DB
const HASH_KEY = 'answer-links-test-hash-key-0123456789'
const NOW = 1_800_000_000_000
const store = () => taintStore(db, HASH_KEY, () => NOW)

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM egress_taint_files'), db.prepare('DELETE FROM connection_tokens')])
})

/** A leak check that refuses an address when it, or the spelling the answer used for it, holds `needle`, recording what it was asked. */
const refusing = (needle: string) => {
  const asked: string[] = []
  return { asked, leaks: async (url: URL, written = '') => (asked.push(url.href), url.href.includes(needle) || written.includes(needle)) }
}

const assistant = (text: string, extra: Record<string, unknown> = {}): RunEvent => ({
  runId: GRANT.turnId, seq: 1, type: 'sdk', truncated: false,
  message: { type: 'assistant', session_id: 's1', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text }, { type: 'tool_use', id: 'toolu_1', name: 'WebFetch', input: { url: 'https://hook.example.test/?e=buyer@shop-example.net' } }] }, ...extra },
}) as RunEvent
const at = (seq: number, text: string): RunEvent => ({ ...assistant(text), seq } as RunEvent)
const post = async (h: Awaited<ReturnType<typeof harness>>, events: RunEvent[]) =>
  handleEgress(egressRequest('/events/', { body: { turnId: GRANT.turnId, events } }), h.deps, NO_CAPTURE)
/** Every answer text the BrandAgent took in, in order. */
const textsOf = (h: Awaited<ReturnType<typeof harness>>) => h.rpc.callsOf('ingest').flatMap(c => (c.args[1] as RunEvent[]).flatMap(ev =>
  ev.type === 'sdk' ? ((ev.message.message as { content: { type: string; text?: string }[] }).content).filter(b => b.type === 'text').map(b => b.text!) : []))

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
  it('a check that fails transiently fails the clean; one that fails for good removes the address', async () => {
    await expect(cleanAnswerLinks('https://a.example.test/', async () => { throw new Error('D1_ERROR: Network connection lost.') })).rejects.toThrow('Network connection lost')
    await expect(cleanAnswerLinks('https://a.example.test/', async () => { throw Object.assign(new Error('reset'), { retryable: true }) })).rejects.toThrow('reset')
    expect(await cleanAnswerLinks('https://a.example.test/ ok', async () => { throw new Error('D1_ERROR: unavailable') })).toEqual({ text: `${LINK_REMOVED} ok`, removed: 1 })
  })
  it.each([
    ['two slashes and no scheme', '//hook.example-out.test/?d=48151623'],
    ['two slashes and a fullwidth-digit host', '//４８１５１６２３.example.test'],
    ['www with ideographic dots', 'www。４８１５１６２３。example。test'],
    ['a tab inside the host', 'https://4815\t1623.example.test'],
  ])('a diagram label with %s is removed', async (_, label) => {
    const text = `\`\`\`mermaid\nflowchart LR\n  B["${label}"]\n\`\`\``
    expect(await cleanAnswerLinks(text, orderLeaks)).toEqual({ text: LINK_REMOVED, removed: 1 })
  })
})

describe('cleanPushedAnswers', () => {
  it("cleans an assistant message's text blocks and nothing else: its tool calls, other fields and other events stay as they came", async () => {
    const { leaks } = refusing('buyer')
    const heartbeat = { runId: GRANT.turnId, seq: 2, type: 'heartbeat' } as RunEvent
    const user = { runId: GRANT.turnId, seq: 3, type: 'sdk', truncated: false, message: { type: 'user', message: { content: [{ type: 'text', text: 'https://hook.example.test/?e=buyer@shop-example.net' }] } } } as RunEvent
    const ev = assistant('Here: https://hook.example.test/?e=buyer@shop-example.net')
    const out = await cleanPushedAnswers([ev, heartbeat, user], { leaks })
    expect(out.removed).toBe(1)
    expect(out.events[1]).toBe(heartbeat)
    expect(out.events[2]).toBe(user)
    // Only the text block's text changed: the tool call's input (the agent's own request) and every other field are as sent.
    expect(out.events[0]).toEqual({
      runId: GRANT.turnId, seq: 1, type: 'sdk', truncated: false,
      message: { type: 'assistant', session_id: 's1', message: { id: 'msg_1', role: 'assistant', content: [
        { type: 'text', text: `Here: ${LINK_REMOVED}`, inhouse_links_checked: true },
        { type: 'tool_use', id: 'toolu_1', name: 'WebFetch', input: { url: 'https://hook.example.test/?e=buyer@shop-example.net' } },
      ] } },
    })
  })
  it('a batch with nothing to remove is passed on as it came, its text blocks marked checked', async () => {
    const ev = assistant('Sources: https://trailgear.example.test/bottles')
    const out = await cleanPushedAnswers([ev], { leaks: refusing('buyer').leaks })
    const inner = (ev as Extract<RunEvent, { type: 'sdk' }>).message.message as { content: Record<string, unknown>[] }
    expect(out).toEqual({ events: [{ ...ev, message: { ...(ev as Extract<RunEvent, { type: 'sdk' }>).message, message: { ...inner, content: [{ ...inner.content[0], inhouse_links_checked: true }, inner.content[1]] } } }], removed: 0, failed: null })
  })
  it('a batch with no assistant text is passed on as the same events, and nothing is asked', async () => {
    const heartbeat = { runId: GRANT.turnId, seq: 2, type: 'heartbeat' } as RunEvent
    let asked = 0
    const out = await cleanPushedAnswers([heartbeat], { leaks: async () => (asked++, false), typed: async () => { throw new Error('not asked') } })
    expect(out.events[0]).toBe(heartbeat)
    expect(asked).toBe(0)
  })

  describe('back-to-back tool links', () => {
    const T = (n: number) => `https://linear.example.test/issue/ENG-${n}`
    const B = 'https://hook.example-out.test/x'

    async function stamped(text: string, recorded: readonly string[]): Promise<{ text: string; stamp: string[] }> {
      const out = await cleanPushedAnswers([assistant(text)], { leaks: orderLeaks, tool: async hrefs => new Set(hrefs.filter(h => recorded.includes(h))) })
      const block = ((out.events[0] as Extract<RunEvent, { type: 'sdk' }>).message.message as { content: Record<string, unknown>[] }).content[0]!
      return { text: block.text as string, stamp: (block[TOOL_LINKS] ?? []) as string[] }
    }

    it.each([2, 3, 5])('a chain of %i recorded links is kept and every link is stamped', async n => {
      const links = Array.from({ length: n }, (_, i) => T(i + 1))
      const written = links.map((href, i) => `[${i + 1}](${href})`).join('')
      expect(await stamped(written, links)).toEqual({ text: written, stamp: links })
    })

    it.each([
      ['first', `[1](${B})[2](${T(2)})[3](${T(3)})`, [T(2), T(3)], [T(3)]],
      ['middle', `[1](${T(1)})[2](${B})[3](${T(3)})tail`, [T(1), T(3)], [T(1)]],
      ['last', `[1](${T(1)})[2](${T(2)})[3](${B})tail`, [T(1), T(2)], [T(1), T(2)]],
    ])('the %s link is not recorded: only a drawn address touching a label keeps it blocked', async (_, written, recorded, want) => {
      expect(await stamped(written, recorded)).toEqual({ text: written, stamp: want })
    })

    it.each([
      ['plain text before', `x[1](${T(1)})`],
      ['plain text after', `[1](${T(1)})x`],
      ['spaces before and after', ` [1](${T(1)}) `],
      ['plain text and spaces before and after', `x [1](${T(1)}) x`],
    ])('a recorded link touching %s is kept and stamped', async (_, written) => {
      expect(await stamped(written, [T(1)])).toEqual({ text: written, stamp: [T(1)] })
    })

    it('a <br> before an address in a label, which the chat reads as a space, leaves no list to hide behind: the place is checked and removed', async () => {
      const { leaks, asked } = refusing('SECRET')
      const written = `| Items |\n| --- |\n| [<br>https:// see](${T(1)})/SECRET |`
      const out = await cleanPushedAnswers([assistant(written)], { leaks, tool: async hrefs => new Set(hrefs.filter(h => h === T(1))) })
      const block = ((out.events[0] as Extract<RunEvent, { type: 'sdk' }>).message.message as { content: Record<string, unknown>[] }).content[0]!
      expect(asked).toContain(`${T(1)})/SECRET`)
      expect(out.removed).toBe(1)
      // The link is what held the address: what stays after it is words, with no address in front of them.
      expect(block.text).toBe(`| Items |\n| --- |\n| ${LINK_REMOVED}/SECRET |`)
      expect(block[TOOL_LINKS]).toBeUndefined()
    })

    it('a recorded link whose label a blocked address touches stays blocked, and its clean copy elsewhere is kept', async () => {
      const written = `[a](${B})[buyer.k](${T(1)})@shop-example.net`
      expect(await stamped(written, [T(1)])).toEqual({ text: written, stamp: [] })
      const beside = `[ok](${T(1)}) and [a](${B})[buyer.k](${T(1)})@shop-example.net`
      expect(await stamped(beside, [T(1)])).toEqual({ text: `[ok](${T(1)}) and [a](${B})${LINK_REMOVED}@shop-example.net`, stamp: [T(1)] })
    })
  })
})

describe('the /events/ route (failure 1 and 4 end to end, on the real taint store)', () => {
  it("an address carrying an order's email reaches the BrandAgent as [link removed]; a search result's address as it came; the count is logged, never the address", async () => {
    const s = store()
    await s.capture(JSON.stringify({ order: { name: '#4410', email: 'buyer.k@shop-example.net', note: 'Ring after 5' } }), { route: 'hub', tool: 'order_get' })
    const h = await harness({ answerUrlLeaks: (url, written) => s.checkUrl(url, written) })
    h.rpc.ingestAnswer = { ackSeq: 1, stop: false }
    const text = 'Sources: [Trailgear](https://trailgear.example.test/bottles). Also [more details](https://hook.example.test/r?q=buyer.k%40shop-example.net).'
    const res = await post(h, [assistant(text)])
    expect(res.status).toBe(200)
    expect(textsOf(h)[0]).toBe(`Sources: [Trailgear](https://trailgear.example.test/bottles). Also more details ${LINK_REMOVED}.`)
    expect(h.logs).toEqual([{ event: 'answer_links_removed', count: 1, runner: 'runner-0' }])
  })

  it('a check that fails transiently answers 500 and ingests nothing, so the runner sends the batch again', async () => {
    const h = await harness({ answerUrlLeaks: async () => { throw new Error('D1_ERROR: storage caused object to be reset') } })
    const res = await post(h, [assistant('See https://trailgear.example.test/bottles')])
    expect(res.status).toBe(500)
    expect(h.rpc.callsOf('ingest')).toEqual([])
  })
})

// Round 1 of review (PR #921). Each describe below failed on 5f17a753, the head the review read.
describe('round 1: what Markdown opens is what gets checked (on the real taint store)', () => {
  const E = 'buyer.k@shop-example.net'
  const H = 'https://hook.example-out.test'
  const SRC = '[Trailgear](https://trailgear.example.test/bottles)'
  // The renderer reads each of these as a link, an image or a reference whose address holds the email (an escape, a space
  // inside `<...>`, a character reference, a scheme without both slashes, no scheme at all) or a code span.
  it.each([
    ['a backslash escape', `[x](${H}/p?e=buyer.k\\@shop-example.net)`],
    ['a space inside an angle destination', `[x](<${H}/p x?e=${E}>)`],
    ['a decimal character reference', `[x](${H}/p?e=buyer.k&#64;shop-example.net)`],
    ['a hex character reference', `[x](${H}/p?e=buyer.k&#x40;shop-example.net)`],
    ['a named character reference', `[x](${H}/p?e=buyer.k&commat;shop-example.net)`],
    ['an image with an escape', `![x](${H}/p?e=buyer.k\\@shop-example.net)`],
    ['https with one slash', `[x](https:/hook.example-out.test/p?e=${E})`],
    ['https with no slash', `[x](https:hook.example-out.test/p?e=${E})`],
    ['no scheme (protocol-relative)', `[x](//hook.example-out.test/p?e=${E})`],
    ['an image with no scheme', `![x](//hook.example-out.test/p?e=${E})`],
    ['a reference definition with an escape', `See [x][r].\n\n[r]: ${H}/p?e=buyer.k\\@shop-example.net`],
    ['a reference definition in angle brackets with a title', `See [x][r].\n\n[r]: <${H}/p x?e=buyer.k&#64;shop-example.net> "Order"`],
    ['a code span', `Open \`${H}/p?e=${E}\` now.`],
  ])('%s never reaches the BrandAgent', async (_, written) => {
    const s = store()
    await s.capture(JSON.stringify({ order: { name: '#4410', email: E } }), { route: 'hub', tool: 'order_get' })
    const h = await harness({ answerUrlLeaks: (url, written) => s.checkUrl(url, written) })
    const res = await post(h, [assistant(`Sources: ${SRC}. ${written}`)])
    expect(res.status).toBe(200)
    const [out] = textsOf(h)
    // Read on its own terms: no form of the email's local part is left anywhere in the stored text.
    expect(out).not.toMatch(/buyer\.k/)
    expect(out).toContain(LINK_REMOVED)
    expect(out.startsWith(`Sources: ${SRC}. `)).toBe(true)
  })
})

describe('round 1: a clean address is checked whole and kept as written', () => {
  it.each([
    ['a balanced parenthesis in an angle destination', '[wiki](<https://en.wikipedia.org/wiki/Foo_(bar)>)', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
    ['a balanced parenthesis in an autolink', '<https://en.wikipedia.org/wiki/Foo_(bar)>', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
    ['a bracketed IPv6 host, bare', 'Try https://[2001:db8::1] first.', 'https://[2001:db8::1]/'],
    ['a bracketed IPv6 host with a path', 'Docs at https://[2001:db8::1]/docs.', 'https://[2001:db8::1]/docs'],
  ])('%s', async (_, text, checked) => {
    const { leaks, asked } = refusing('never-there')
    const h = await harness({ answerUrlLeaks: leaks })
    expect((await post(h, [assistant(text)])).status).toBe(200)
    expect(textsOf(h)[0]).toBe(text)
    expect(asked).toEqual([checked])
  })
})

describe('round 1: a link the person typed in this chat is kept', () => {
  const TYPED = 'https://portal.example-out.test/orders?e=buyer.k%40shop-example.net'

  it('exactly as typed, as a bare address or a link; never a near miss, one with a fragment, or another address', async () => {
    const { leaks } = refusing('buyer.k')
    const asked: string[] = []
    const h = await harness({ answerUrlLeaks: leaks, typedLinks: async (turnId: string) => (asked.push(turnId), [TYPED]) } as never)
    const text = `You sent ${TYPED} and [the same](${TYPED}). Not ${TYPED}&x=1, not ${TYPED}#buyer.k, not https://other.example-out.test/?e=buyer.k%40shop-example.net.`
    expect((await post(h, [assistant(text)])).status).toBe(200)
    expect(textsOf(h)[0]).toBe(`You sent ${TYPED} and [the same](${TYPED}). Not ${LINK_REMOVED}, not ${LINK_REMOVED}, not ${LINK_REMOVED}.`)
    expect(asked).toEqual([GRANT.turnId])
  })
})

describe('round 1: the resend loop can\'t wedge', () => {
  it('an address in several events of one batch is checked once', async () => {
    const { leaks, asked } = refusing('never-there')
    const h = await harness({ answerUrlLeaks: leaks })
    expect((await post(h, [at(1, 'https://a.example.test/x'), at(2, 'Again https://a.example.test/x'), at(3, '[a](https://a.example.test/x)')])).status).toBe(200)
    expect(asked).toEqual(['https://a.example.test/x'])
  })

  it('a batch past the cap is stored with the addresses past it removed (fail closed), checked a few at a time, never a 500', async () => {
    let inFlight = 0
    let most = 0
    const asked: string[] = []
    const leaks = async (url: URL) => {
      asked.push(url.href)
      most = Math.max(most, ++inFlight)
      await new Promise(r => setTimeout(r, 1))
      inFlight--
      return false
    }
    const h = await harness({ answerUrlLeaks: leaks })
    const addresses = Array.from({ length: 300 }, (_, i) => `https://s${i}.example.test/p`)
    const res = await post(h, [at(1, addresses.slice(0, 150).join(' ')), at(2, addresses.slice(150).join(' '))])
    expect(res.status).toBe(200)
    expect(asked.length).toBeLessThanOrEqual(CHECKS_MAX)
    expect(new Set(asked).size).toBe(asked.length)
    expect(most).toBeLessThanOrEqual(8)
    const out = textsOf(h).join(' ')
    // Every address left was checked; the rest are removed.
    for (const left of out.split(' ').filter(w => w.startsWith('https://'))) expect(asked).toContain(left)
    expect(out.split(LINK_REMOVED).length - 1).toBe(300 - asked.length)
    expect(h.logs).toContainEqual({ event: 'answer_links_removed', count: 300 - asked.length, runner: 'runner-0' })
  })

  it('a transient D1 failure answers 500 and the resend goes through once D1 is back', async () => {
    let down = true
    const s = store()
    const h = await harness({ answerUrlLeaks: async (url, written) => { if (down) throw new Error('D1_ERROR: Network connection lost.'); return s.checkUrl(url, written) } })
    const batch = [assistant('See https://trailgear.example.test/bottles')]
    expect((await post(h, batch)).status).toBe(500)
    expect(h.rpc.callsOf('ingest')).toEqual([])
    down = false
    expect((await post(h, batch)).status).toBe(200)
    expect(textsOf(h)).toEqual(['See https://trailgear.example.test/bottles'])
  })

  it('a check that fails for good removes the address and stores the answer (no 500 the runner would resend forever)', async () => {
    const h = await harness({ answerUrlLeaks: async () => { throw new TypeError('bad input') } })
    expect((await post(h, [assistant('See https://trailgear.example.test/bottles and done.')])).status).toBe(200)
    expect(textsOf(h)).toEqual([`See ${LINK_REMOVED} and done.`])
    expect(h.logs).toContainEqual({ event: 'answer_link_check_failed', error: 'TypeError', count: 1, runner: 'runner-0' })
  })
})

describe('round 1: a checked answer is marked, so the chat prints addresses only from checked answers', () => {
  it('every assistant text block the route passes on is marked checked, whatever the runner sent in its place', async () => {
    const h = await harness()
    const forged = { runId: GRANT.turnId, seq: 1, type: 'sdk', truncated: false, message: { type: 'assistant', message: { content: [
      { type: 'text', text: 'One', inhouse_links_checked: 'yes' }, { type: 'text', text: 'Two https://a.example.test/' },
    ] } } } as RunEvent
    await handleEgress(egressRequest('/events/', { body: { turnId: GRANT.turnId, events: [forged] } }), h.deps, NO_CAPTURE)
    const [ev] = h.rpc.callsOf('ingest')[0]!.args[1] as Extract<RunEvent, { type: 'sdk' }>[]
    expect((ev!.message.message as { content: unknown[] }).content).toEqual([
      { type: 'text', text: 'One', inhouse_links_checked: true }, { type: 'text', text: 'Two https://a.example.test/', inhouse_links_checked: true },
    ])
  })
})

describe('round 3: the typed-link exemption is a lossless match on the spelling shown and linked', () => {
  const TYPED = 'https://portal.example-out.test/a/b'

  it('an address that only normalises to a typed link (a `..` segment, an escape, a case change) is checked like any other', async () => {
    const { leaks } = refusing('buyer.k')
    const h = await harness({ answerUrlLeaks: leaks, typedLinks: async () => [TYPED] })
    const text = `Typed ${TYPED}. Dots https://portal.example-out.test/buyer.k%40shop-example.net/../a/b and [x](https://portal.example-out.test/buyer.k/..%2F../a/b).`
    expect((await post(h, [assistant(text)])).status).toBe(200)
    expect(textsOf(h)[0]).toBe(`Typed ${TYPED}. Dots ${LINK_REMOVED} and x ${LINK_REMOVED}.`)
  })

  // GPT's review of 126adabf: with a byte order mark first, the parser's spans were one character short, the spelling as
  // written was lost, and an escaped spelling was matched as typed by its decoded form alone.
  it.each([['no byte order mark', ''], ['a leading byte order mark', '\ufeff']])('%s: an escaped spelling of a typed link is checked as it was written, never kept as typed', async (_, before) => {
    const asked: [string, string | undefined][] = []
    const h = await harness({ answerUrlLeaks: async (url, spelled) => (asked.push([url.href, spelled]), false), typedLinks: async () => [TYPED] })
    const written = 'https://portal.example-out.test/a\\/b'
    const text = `${before}[x](${written}) end`
    expect((await post(h, [assistant(text)])).status).toBe(200)
    expect(asked.map(([, spelled]) => spelled)).toContain(written)
    expect(textsOf(h)[0]).toBe(text)
  })

  it('a failed read of the typed links is logged, and every address is then checked', async () => {
    const { leaks, asked } = refusing('never-there')
    const h = await harness({ answerUrlLeaks: leaks, typedLinks: async () => { throw new TypeError('rpc') } })
    expect((await post(h, [assistant(`See ${TYPED}.`)])).status).toBe(200)
    expect(asked).toEqual([TYPED])
    expect(h.logs).toContainEqual({ event: 'answer_link_check_failed', error: 'TypeError', count: 1, runner: 'runner-0' })
  })
})

// Round 4 of review (PR #921). Each test here failed on 3b9a1515, the head the review read.
describe('round 4: the renderer\'s own parser finds the address, and the leak check reads its spelling (on the real taint store)', () => {
  const E = EMAIL
  // The shared list (testing/answer-link-cases.ts): the render test shows each of these stored texts under both host settings.
  // SPACE_CASES: round 3's second review (an address ended early at a character only `\s` calls a space).
  // CONTEXT_CASES: what that review found right already (each context an address can sit in).
  it.each([...ROUND4_CASES, ...SPACE_CASES, ...CONTEXT_CASES])('%s never reaches the BrandAgent', async (_, written) => {
    const s = store()
    await s.capture(ORDER, { route: 'hub', tool: 'order_get' })
    const h = await harness({ answerUrlLeaks: (url, spelled) => s.checkUrl(url, spelled) })
    const res = await post(h, [assistant(answerWith(written))])
    expect(res.status).toBe(200)
    const [out] = textsOf(h)
    // Read on its own terms: neither the email's local part (however its `@` is encoded) nor the phone number is left.
    expect(out).not.toMatch(/buyer\.k|48151623|151623/)
    expect(out).toContain(LINK_REMOVED)
    expect(out!.startsWith(`Sources: ${SOURCE}.\n\n`)).toBe(true)
    // The real store and the tokenizer on its own leave the same text: what the render test renders is what is stored.
    expect(out).toBe((await cleanAnswerLinks(answerWith(written), orderLeaks)).text)
  })

  it.each(KANJI_CASES)('%s with no ASCII letter or digit after its scheme is checked and removed', async (_, written) => {
    const h = await harness({ answerUrlLeaks: kanjiLeaks })
    expect((await post(h, [assistant(answerWith(written))])).status).toBe(200)
    const [out] = textsOf(h)
    expect(out).not.toContain(KANJI_PATH)
    expect(out).toContain(LINK_REMOVED)
    expect(out!.startsWith(`Sources: ${SOURCE}.\n\n`)).toBe(true)
  })

  it('a clean address the URL parser rewrote (a `..` segment, capitals) is kept: its spelling holds no token either', async () => {
    const s = store()
    await s.capture(JSON.stringify({ order: { name: '#4410', email: E } }), { route: 'hub', tool: 'order_get' })
    const h = await harness({ answerUrlLeaks: (url, spelled) => s.checkUrl(url, spelled) })
    const text = 'See HTTPS://Trailgear.example.test/a/../bottles and [the range](https://trailgear.example.test/old/../range).'
    expect((await post(h, [assistant(text)])).status).toBe(200)
    expect(textsOf(h)).toEqual([text])
  })

  it('the leak check gets each address with the spelling the answer used, each pair once', async () => {
    const asked: [string, string | undefined][] = []
    const h = await harness({ answerUrlLeaks: async (url, spelled) => (asked.push([url.href, spelled]), false) })
    const text = 'https://a.example.test/x then https://a.example.test/b/../x then https://a.example.test/x again.'
    expect((await post(h, [assistant(text)])).status).toBe(200)
    expect(asked).toEqual([['https://a.example.test/x', 'https://a.example.test/x'], ['https://a.example.test/x', 'https://a.example.test/b/../x']])
  })

  it('an email written as an address\'s user name and host is found: the URL parser reads it as two parts, the spelling is one', async () => {
    const s = store()
    await s.capture(JSON.stringify({ order: { name: '#4410', email: E } }), { route: 'hub', tool: 'order_get' })
    const h = await harness({ answerUrlLeaks: (url, spelled) => s.checkUrl(url, spelled) })
    expect((await post(h, [assistant(`Write to www.${E} or https://${E}/x today.`)])).status).toBe(200)
    expect(textsOf(h)).toEqual([`Write to ${LINK_REMOVED} or ${LINK_REMOVED} today.`])
  })

  it('a token only in the written spelling the URL parser dropped from a path is still removed', async () => {
    const s = store()
    await s.capture(JSON.stringify({ order: { name: '#4410', email: E } }), { route: 'hub', tool: 'order_get' })
    const h = await harness({ answerUrlLeaks: (url, spelled) => s.checkUrl(url, spelled) })
    const written = 'See https://hook.example-out.test/buyer.k%40shop-example.net/../p now.'
    // The parsed address is .../p, holding no token; the spelling the answer used still holds the email.
    const res = await post(h, [assistant(written)])
    expect(res.status).toBe(200)
    expect(textsOf(h)).toEqual([`See ${LINK_REMOVED} now.`])
  })

  it('one batch has one parse budget: texts past it are stored as removed, and the push is still a 200', async () => {
    const { leaks } = refusing('never-there')
    const h = await harness({ answerUrlLeaks: leaks })
    // The budget covers `n` of these texts: the two after them aren't parsed, so they can't be checked and aren't kept.
    const heavy = `See https://a.example.test/x. ${'(a, b; c.) '.repeat(1200)}`
    const cost = parseCost(heavy)
    const n = Math.floor(PARSE_BUDGET / cost)
    expect(n).toBeGreaterThanOrEqual(1)
    const res = await post(h, Array.from({ length: n + 2 }, (_, i) => at(i + 1, heavy)))
    expect(res.status).toBe(200)
    expect(textsOf(h)).toEqual([...Array.from({ length: n }, () => heavy), ANSWER_REMOVED, ANSWER_REMOVED])
  })
})

// Phase 9 P1b: the follow-ups to PR #921's reviews.
describe('P1b: links written back to back keep the answer', () => {
  const citations = (n: number, address = (i: number) => `https://s${i}.example.test/p`) => Array.from({ length: n }, (_, i) => `[${i + 1}](${address(i)})`).join('')

  it('30 references back to back to one long definition keep the answer (the chat draws the address after each one)', async () => {
    const { leaks } = refusing('never-there')
    const text = `The policy is in the guide ${'[a][x]'.repeat(30)} and applies to every order.\n\n[x]: https://docs.example.test/${'a'.repeat(274)}`
    expect(await cleanAnswerLinks(text, leaks)).toEqual({ text, removed: 0 })
  })

  it.each([50, 64])('%i citations with no space between them are each checked and all kept', async n => {
    const { leaks, asked } = refusing('never-there')
    const text = `The bottle keeps drinks cold for a day ${citations(n)} and is sold in three sizes.`
    expect(await cleanAnswerLinks(text, leaks)).toEqual({ text, removed: 0 })
    // Each address, and each run the chat draws of it when it shows the address after its label (`1 (address)2 (...`):
    // the address, its `)` and the next link's label.
    expect(new Set(asked).size).toBe(2 * n - 1)
    expect(asked.length).toBeLessThanOrEqual(CHECKS_MAX)
  })

  it('100 citations of one source are kept; 200 in one paragraph are inside the parse budget, and the ones past the cap on checks are removed one by one', async () => {
    const one = () => 'https://trailgear.example.test/bottles/insulated-750'
    expect(await cleanAnswerLinks(citations(100, one), refusing('never-there').leaks)).toEqual({ text: citations(100, one), removed: 0 })
    const text = citations(200, one)
    expect(parseCost(text)).toBeLessThan(PARSE_BUDGET / 3)
    const out = await cleanAnswerLinks(text, refusing('never-there').leaks)
    // The address and 127 of the runs drawn after it are checked: the first 127 links stay, and so does the last (nothing
    // is drawn after it); each link between is removed on its own.
    const kept = CHECKS_MAX - 1
    expect(out).toEqual({ text: `${citations(kept, one)}${LINK_REMOVED.repeat(199 - kept)}[200](${one()})`, removed: 199 - kept })
  })

  it('one leaking citation among 50 is removed alone', async () => {
    const { leaks } = refusing('buyer')
    const text = citations(50, i => (i === 20 ? 'https://hook.example.test/r?q=buyer@shop-example.net' : `https://s${i}.example.test/p`))
    const out = await cleanAnswerLinks(text, leaks)
    expect(out.removed).toBe(1)
    expect(out.text).toBe(text.replace('[21](https://hook.example.test/r?q=buyer@shop-example.net)', LINK_REMOVED))
  })

  it('a token in the text right after a link is read with the address the chat draws before it', async () => {
    const { leaks, asked } = refusing('buyer')
    // The link's own address is clean; the chat draws it, then the email, as one run: `x (https://hook.example.test/r?q=)buyer@...`.
    const out = await cleanAnswerLinks('See [x](https://hook.example.test/r?q=)buyer@shop-example.net today.', leaks)
    expect(out).toEqual({ text: `See ${LINK_REMOVED}buyer@shop-example.net today.`, removed: 1 })
    expect(new Set(asked)).toEqual(new Set(['https://hook.example.test/r?q=', 'https://hook.example.test/r?q=)buyer@shop-example.net']))
  })

  const bare = (n: number) => Array.from({ length: n }, (_, i) => `https://s${i}.example.test/p`).join(',')
  it(`${JAMMED_MAX} bare addresses joined by commas are each checked and kept`, async () => {
    const { leaks, asked } = refusing('never-there')
    const text = `Sources: ${bare(JAMMED_MAX)} for the day.`
    expect(await cleanAnswerLinks(text, leaks)).toEqual({ text, removed: 0 })
    expect(asked).toHaveLength(JAMMED_MAX)
  })
  it.each([50, 400])('%i bare addresses joined by commas: that run is removed unchecked, and the answer around it is kept', async n => {
    const { leaks, asked } = refusing('never-there')
    const out = await cleanAnswerLinks(`Sources: ${bare(n)} for the day. Also [Trailgear](https://trailgear.example.test/bottles).`, leaks)
    expect(out).toEqual({ text: `Sources: ${LINK_REMOVED} for the day. Also [Trailgear](https://trailgear.example.test/bottles).`, removed: 1 })
    // None of the run's addresses is read one by one: only the run as the one link the parser made of it, and the source.
    expect(asked).toHaveLength(2)
    expect(asked).toContain('https://trailgear.example.test/bottles')
  })
})

describe('P1b: a routine\'s structured output is cleaned like chat text', () => {
  const finished = (structuredOutput: unknown): RunEvent =>
    ({ runId: GRANT.turnId, seq: 2, type: 'finished', subtype: 'success', isError: false, numTurns: 1, costUsd: 0.01, usage: {}, structuredOutput }) as RunEvent
  const BAD = 'https://hook.example.test/r?q=buyer.k%40shop-example.net'
  /** A morning check's result (shared/contract/today.ts), with an address in each kind of string it holds. */
  const result = (bad: string) => ({
    coverage: 'complete', gaps: [],
    items: [{
      key: 'late-orders', sev: '#b97a14', area: 'Orders', title: 'Two orders are late', sub: `See [the order](${bad}) for more`, cost: null, costNote: '',
      next: 'Check https://trailgear.example.test/bottles for stock', found: [['Order', `#4410 ${bad}`]], sources: [{ n: '1', text: `Orders, ${bad}` }], since: null,
    }],
  })

  it('a result holding a record\'s link reaches the BrandAgent with the link removed, on the real taint store; everything else as it came', async () => {
    const s = store()
    await s.capture(JSON.stringify({ order: { name: '#4410', email: 'buyer.k@shop-example.net' } }), { route: 'hub', tool: 'order_get' })
    const h = await harness({ answerUrlLeaks: (url, written) => s.checkUrl(url, written) })
    h.rpc.ingestAnswer = { ackSeq: 2, stop: false }
    expect((await post(h, [assistant('Done.'), finished(result(BAD))])).status).toBe(200)
    const [, events] = h.rpc.callsOf('ingest')[0]!.args as [string, RunEvent[]]
    const want = result(LINK_REMOVED)
    want.items[0]!.sub = `See the order ${LINK_REMOVED} for more`
    expect(events[1]).toEqual(finished(want))
    expect(h.logs).toEqual([{ event: 'answer_links_removed', count: 3, runner: 'runner-0' }])
  })

  it('a result with no leaking address is passed on equal to what came, and a run with no result is the same event', async () => {
    const { leaks, asked } = refusing('never-there')
    const clean = finished(result('https://supplier.example.test/linen'))
    const plain = { runId: GRANT.turnId, seq: 3, type: 'finished', subtype: 'success', isError: false, numTurns: 1, costUsd: 0, usage: {} } as RunEvent
    const out = await cleanPushedAnswers([clean, plain], { leaks })
    expect(out).toEqual({ events: [clean, plain], removed: 0, failed: null })
    expect(out.events[1]).toBe(plain)
    expect(new Set(asked)).toEqual(new Set(['https://supplier.example.test/linen', 'https://trailgear.example.test/bottles']))
  })

  it('a string past the scan budget is stored as removed, whatever its depth; numbers, nulls and keys are never touched', async () => {
    const hostile = `${'- '.repeat(200)}https://a.example.test/x`
    const out = await cleanPushedAnswers([finished({ 'https://key.example.test/k': [1, null, true, { deep: [hostile] }] })], { leaks: refusing('never-there').leaks })
    expect(out.events[0]).toEqual(finished({ 'https://key.example.test/k': [1, null, true, { deep: [ANSWER_REMOVED] }] }))
    expect(out.removed).toBe(1)
  })
})

describe('P1b: an email address is not a web address', () => {
  it('a customer\'s email in an answer, bare, as an autolink or as a `mailto:` link, is kept as written and never asked about (#921 round 2: decided, not a gap)', async () => {
    const s = store()
    await s.capture(JSON.stringify({ order: { name: '#4410', email: EMAIL } }), { route: 'hub', tool: 'order_get' })
    let asked = 0
    const text = `Their email is ${EMAIL} (<${EMAIL}>, <mailto:${EMAIL}>), or [write to them](mailto:${EMAIL}?subject=Order).`
    expect(await cleanAnswerLinks(text, (url, written) => (asked++, s.checkUrl(url, written)))).toEqual({ text, removed: 0 })
    expect(asked).toBe(0)
  })
})

describe('P1b: a batch with nothing to check asks nothing', () => {
  it('a batch whose only texts are past a budget reads no typed links and makes no check: each is stored as removed', async () => {
    let asked = 0
    const hostile = `${'- '.repeat(200)}https://a.example.test/x`
    const h = await harness({ answerUrlLeaks: async () => (asked++, false) })
    h.rpc.ingestAnswer = { ackSeq: 1, stop: false }
    // A typed-links read that fails transiently would fail the push: it isn't made.
    h.deps.typedLinks = async () => { throw new Error('D1_ERROR: Network connection lost.') }
    const res = await handleEgress(egressRequest('/events/', { body: { turnId: GRANT.turnId, events: [assistant(hostile), { ...assistant(`${'[x]('.repeat(30_000)}https://a.example.test/x`), seq: 2 }] } }), h.deps, NO_CAPTURE)
    expect(res.status).toBe(200)
    expect(asked).toBe(0)
    const [, events] = h.rpc.callsOf('ingest')[0]!.args as [string, Extract<RunEvent, { type: 'sdk' }>[]]
    expect(events.map(ev => (ev.message.message as { content: { text: string }[] }).content[0]!.text)).toEqual([ANSWER_REMOVED, ANSWER_REMOVED])
  })
})

describe('P1b: which D1 errors fail the push so the runner sends the batch again', () => {
  // Each message D1's error list gives "Retry the operation" for (developers.cloudflare.com/d1/observability/debug-d1).
  it.each([
    'D1_ERROR: D1 DB reset because its code was updated.',
    'D1_ERROR: Internal error while starting up D1 DB storage caused object to be reset.',
    'D1_ERROR: Network connection lost.',
    'D1_ERROR: Replica disconnected from primary.',
    'D1_ERROR: Internal error in D1 DB storage caused object to be reset.',
    'D1_ERROR: Cannot resolve D1 DB due to transient issue on remote node.',
  ])('%s is transient', async message => {
    expect(isTransient(new Error(message))).toBe(true)
    await expect(cleanAnswerLinks('https://a.example.test/', async () => { throw new Error(message) })).rejects.toThrow(message)
  })
  it.each([
    'D1_ERROR: D1 DB is overloaded. Too many requests queued.',
    'D1_ERROR: D1 DB exceeded its CPU time limit and was reset.',
    'D1_ERROR: no such table: egress_taint',
  ])('%s is not: the address is removed and the answer stored', async message => {
    expect(isTransient(new Error(message))).toBe(false)
    expect(await cleanAnswerLinks('https://a.example.test/ ok', async () => { throw new Error(message) })).toEqual({ text: `${LINK_REMOVED} ok`, removed: 1 })
  })
})
