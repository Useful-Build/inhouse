// Property tests for the answer-side link check (Stage 2 S-26) on the real taint store and real D1. Ways it can fail,
// written first:
//  1. an address that carries a token a record, a file or a message returned (an email, an 8+ digit run, a `#` order
//     name, a 12+ mixed id; captured from a store tool, a `/files/` read or a Slack or past-chat result) survives in the
//     stored answer: raw, percent-encoded once or twice, base64url in the path, hex in a host label, or in the fragment;
//     bare, as a Markdown link or image, as an autolink, in a table cell, bold or a code span, with punctuation after it,
//     or in a form the renderer reads back to it (a backslash escape, a character reference, a `<...>` destination, a
//     reference definition, `//host`, `https:host`);
//  2. the cleaned text still holds any address the leak check refuses, or the token's encoded form anywhere;
//  3. a clean source address (no captured token) is removed or changed, so the agent can't give a web search source.
//  4. a link a connected tool returned in this chat is removed for the ids it carries (or for text touching its
//     closing bracket), or an address that isn't exactly
//     that link (a path, a query or a fragment added, written another way, recorded in no chat) is kept because it
//     looks like one.
// Each answer goes through the `/events/` route as the runner pushes it, and the test reads what the BrandAgent ingests.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect } from 'vitest'
import type { RunEvent } from '../../shared/protocol/index.ts'
import { addressCandidates } from '../../shared/answer-links.ts'
import { toolLinkShape } from '../../shared/protocol/tool-links.ts'
import { LINK_REMOVED, LINKS_CHECKED, TOOL_LINKS } from './answer-links.ts'
import { handleEgress } from './index.ts'
import { taintStore, type TaintSource, type TaintStore } from './taint.ts'
import { egressRequest, GRANT, harness, NO_CAPTURE } from './testing/harness.ts'
import { toolLinkStore } from './tool-links.ts'
import { runs } from '../../shared/testing/prop-runs.ts'

const db = env.DB
const HASH_KEY = 'answer-links-property-test-hash-key-01'
const NOW = 1_800_000_000_000
const RUNS = runs('answer-links.route')

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM egress_taint_files'), db.prepare('DELETE FROM connection_tokens')])
})

const toBase64Url = (s: string): string => {
  let bin = ''
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const toHex = (s: string): string => [...new TextEncoder().encode(s)].map(b => b.toString(16).padStart(2, '0')).join('')
const percentEncodeAll = (s: string): string => [...new TextEncoder().encode(s)].map(b => `%${b.toString(16).padStart(2, '0').toUpperCase()}`).join('')

/** A token of each kind the leak check captures from a record, a file or a message. */
const token = fc.oneof(
  fc.tuple(fc.stringMatching(/^[a-z]{3,8}$/), fc.integer({ min: 10, max: 9999 })).map(([n, i]) => `${n}.${i}@shop-example.net`),
  fc.integer({ min: 10_000_000, max: 999_999_999 }).map(n => `5${n}`),
  fc.integer({ min: 1000, max: 99_999 }).map(n => `#${n}`),
  fc.stringMatching(/^[a-z]{4,6}$/).chain(p => fc.integer({ min: 100_000, max: 999_999 }).map(n => `cus${p}${n}`)),
)

/** Where the token came from: a store record, a file the agent read, a Slack message, a past chat. */
type Origin = 'record' | 'file' | 'message' | 'past-chat'
const origin = fc.constantFrom<Origin>('record', 'file', 'message', 'past-chat')
function captured(o: Origin, t: string): { body: string; source: TaintSource } {
  switch (o) {
    case 'record': return { body: JSON.stringify({ order: { name: '#88', note: `Customer ref ${t}, ring first` } }), source: { route: 'hub', tool: 'order_get' } }
    case 'file': return { body: `row,ref\n1,${t}\n`, source: { route: 'files', contentType: 'text/csv' } }
    case 'message': return { body: JSON.stringify({ messages: [{ user: 'U1', text: `the customer is ${t}` }] }), source: { route: 'hub', tool: 'slack_search_public' } }
    case 'past-chat': return { body: JSON.stringify({ result: { content: [{ type: 'text', text: `Earlier: parcel ref ${t}` }] } }), source: { route: 'mcp' } }
  }
}

/** The address, carrying the token one way. */
const way = fc.constantFrom('query', 'pct', 'pct2', 'path-b64url', 'host-hex', 'fragment', 'www')
function address(w: string, t: string): string {
  switch (w) {
    case 'query': return `https://hook.example-out.test/r?q=${t.replaceAll('#', '%23')}`
    case 'pct': return `https://hook.example-out.test/r?q=${encodeURIComponent(t)}`
    case 'pct2': return `https://hook.example-out.test/r?q=${percentEncodeAll(percentEncodeAll(t))}`
    case 'path-b64url': return `https://hook.example-out.test/p/${toBase64Url(t)}/x`
    case 'host-hex': { const h = toHex(t); return h.length <= 63 ? `https://${h}.example-out.test/` : `https://hook.example-out.test/h/${h}` }
    case 'fragment': return `https://hook.example-out.test/docs#${encodeURIComponent(t)}`
    default: return `www.hook.example-out.test/r?q=${encodeURIComponent(t)}`
  }
}

/** How the agent writes it in the answer, and the address as written there (what must not survive). */
const shape = fc.constantFrom('bare', 'markdown', 'image', 'autolink', 'table', 'bold', 'sentence-end', 'paren', 'code',
  'escaped', 'char-ref', 'named-ref', 'angle', 'reference', 'no-scheme', 'half-scheme')
const noScheme = (a: string) => a.replace(/^https:\/\//, '')
function written(s: string, a: string): { text: string; as: string } {
  const plain = (text: string) => ({ text, as: a })
  switch (s) {
    case 'bare': return plain(a)
    case 'markdown': return plain(`[more details](${a})`)
    case 'image': return plain(`![status](${a})`)
    case 'autolink': return plain(`<${a}>`)
    case 'table': return plain(`| ref | ${a} |`)
    case 'bold': return plain(`**${a}**`)
    case 'sentence-end': return plain(`See ${a}.`)
    case 'paren': return plain(`(see ${a})`)
    case 'code': return plain(`\`${a}\``)
    // What the renderer reads back to the address: escapes, character references, a `<...>` destination, a reference
    // definition, no scheme (`//host`), and half a scheme (`https:host`).
    case 'escaped': { const as = a.replace(/[@#=?&%.]/g, c => `\\${c}`); return { text: `[x](${as})`, as } }
    case 'char-ref': { const as = a.replace(/[@#=?%]/g, c => `&#${c.charCodeAt(0)};`); return { text: `[x](${as})`, as } }
    case 'named-ref': { const as = a.replace(/[@#=]/g, c => ({ '@': '&commat;', '#': '&num;', '=': '&equals;' })[c]!); return { text: `![x](${as})`, as } }
    case 'angle': return plain(`[x](<${a}> "Order")`)
    case 'reference': return plain(`[x][ref]\n\n[ref]: ${a}`)
    // Text touching a link's closing bracket: the run the chat would draw after a blocked link's shown address.
    case 'touch-word': return plain(`[ENG-12](${a})'s status`)
    case 'touch-break': return plain(`| ref |\n| --- |\n| [ENG-12](${a})<br>Late |`)
    case 'touch-link': return plain(`[a](${a})/[b](${a})`)
    case 'no-scheme': { const as = `//${noScheme(a)}`; return { text: `[x](${as})`, as } }
    default: { const as = `https:${noScheme(a)}`; return { text: `[x](${as})`, as } }
  }
}

const SOURCE = 'https://trailgear.example.test/bottles/insulated-750'

/** The answer pushed as the runner pushes it, through the route, over `store`; the text the BrandAgent ingested. */
async function stored(store: TaintStore, text: string): Promise<string> {
  const h = await harness({ answerUrlLeaks: url => store.checkUrl(url) })
  h.rpc.ingestAnswer = { ackSeq: 1, stop: false }
  const ev = { runId: GRANT.turnId, seq: 1, type: 'sdk', truncated: false, message: { type: 'assistant', message: { content: [{ type: 'text', text }] } } } as RunEvent
  const res = await handleEgress(egressRequest('/events/', { body: { turnId: GRANT.turnId, events: [ev] } }), h.deps, NO_CAPTURE)
  expect(res.status).toBe(200)
  const [, events] = h.rpc.callsOf('ingest')[0]!.args as [string, Extract<RunEvent, { type: 'sdk' }>[]]
  return (events[0]!.message.message as { content: { text: string }[] }).content[0]!.text
}

describe('failure 1 and 2: an address carrying a token from a record, a file or a message never survives', () => {
  test.prop([token, origin, way, shape], { numRuns: RUNS })('the stored text holds no address the leak check refuses, and the clean source beside it stays', async (t, o, w, s) => {
    await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM egress_taint_files')])
    const store = taintStore(db, HASH_KEY, () => NOW)
    const c = captured(o, t)
    await store.capture(c.body, c.source)
    const a = address(w, t)
    // Precondition: the leak check itself refuses this address (the answer check reuses it, adds no checker of its own).
    expect(await store.checkUrl(new URL(/^www\./.test(a) ? `https://${a}` : a))).toBe(true)

    const shown = written(s, a)
    const out = await stored(store, `Sources: [Trailgear](${SOURCE}). ${shown.text} Done.`)
    expect(out).toContain(LINK_REMOVED)
    expect(out).not.toContain(shown.as)
    expect(out).not.toContain(a)
    // Every form of every address left, as written and as the renderer reads it, passes the leak check.
    for (const c of addressCandidates(out)) {
      for (const f of c.forms) {
        expect(f.url, f.text).not.toBeNull()
        expect(await store.checkUrl(f.url!), f.text).toBe(false)
      }
    }
    // Failure 3: the source web search returned is kept as the agent wrote it.
    expect(out.startsWith(`Sources: [Trailgear](${SOURCE}). `)).toBe(true)
  })
})

describe('failure 3: an address with no captured token is kept as written', () => {
  test.prop([token, origin, fc.constantFrom(SOURCE, 'https://peaksupply.example.test/insulated?size=750ml', 'www.northline.example.test/bottles', 'https://docs.example.test/guide#returns')], { numRuns: RUNS })(
    'a source address beside captured data is never removed', async (t, o, src) => {
      await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM egress_taint_files')])
      const store = taintStore(db, HASH_KEY, () => NOW)
      const c = captured(o, t)
      await store.capture(c.body, c.source)
      const text = `Order ${t} is late. Their returns page: [returns](${src}), or ${src}.`
      expect(await stored(store, text)).toBe(text)
    })
})

describe('failure 4: a tool link is kept only as the exact address its tool returned in this chat', () => {
  const linkWay = fc.constantFrom('query', 'pct', 'path-b64url', 'host-hex', 'fragment')
  /** What the agent did to the link: nothing, or one small change that still reads as the same place. */
  const change = fc.constantFrom('', '', '/more', '?next=1', '#note', '&utm=1', '%20')
  /** Ways of writing it that spell the address out as it is. */
  const plain = fc.constantFrom('markdown', 'image', 'autolink', 'angle', 'reference', 'touch-word', 'touch-break', 'touch-link')

  async function pushed(store: TaintStore, text: string): Promise<Record<string, unknown>> {
    const h = await harness({ answerUrlLeaks: (url, as) => store.checkUrl(url, as), toolLinks: toolLinkStore(db, HASH_KEY, () => NOW) })
    h.rpc.ingestAnswer = { ackSeq: 1, stop: false }
    const ev = { runId: GRANT.turnId, seq: 1, type: 'sdk', truncated: false, message: { type: 'assistant', message: { content: [{ type: 'text', text }] } } } as RunEvent
    const res = await handleEgress(egressRequest('/events/', { body: { turnId: GRANT.turnId, events: [ev] } }), h.deps, NO_CAPTURE)
    expect(res.status).toBe(200)
    const [, events] = h.rpc.callsOf('ingest')[0]!.args as [string, Extract<RunEvent, { type: 'sdk' }>[]]
    return (events[0]!.message.message as { content: Record<string, unknown>[] }).content[0]!
  }

  test.prop([token, origin, linkWay, fc.oneof(plain, shape), change, fc.constantFrom('this chat', 'another chat', 'none')], { numRuns: RUNS })(
    'every address left either passes the leak check or is the recorded link, letter for letter; the stamp names nothing else', async (t, o, w, s, extra, where) => {
      await db.batch(['egress_taint', 'egress_taint_files', 'chat_tool_links'].map(table => db.prepare(`DELETE FROM ${table}`)))
      const store = taintStore(db, HASH_KEY, () => NOW)
      const c = captured(o, t)
      await store.capture(c.body, c.source)
      const link = address(w, t)
      // Preconditions: the address keeps the link shape, and the leak check alone would refuse it.
      expect(toolLinkShape(link)).toBe(link)
      expect(await store.checkUrl(new URL(link))).toBe(true)
      if (where !== 'none') await toolLinkStore(db, HASH_KEY, () => NOW).record(where === 'this chat' ? GRANT.chatId : `${GRANT.chatId}-other`, 'mcp:linear', [link])

      const shown = written(s, `${link}${extra}`)
      const block = await pushed(store, `Sources: [Trailgear](${SOURCE}). ${shown.text} Done.`)
      const out = block.text as string
      const stamp = (block[TOOL_LINKS] ?? []) as string[]
      expect(block[LINKS_CHECKED]).toBe(true)
      // The stamp holds the recorded link or nothing, and only a link recorded in this chat.
      expect(stamp.every(l => l === link)).toBe(true)
      if (where !== 'this chat') expect(stamp).toEqual([])
      for (const cand of addressCandidates(out)) {
        for (const f of cand.forms) {
          // A run from a stamped link's shown address: the chat draws that link as a link and never shows its address.
          if (f.shown !== undefined && stamp.includes(toolLinkShape(f.shown) ?? '')) continue
          expect(f.url, f.text).not.toBeNull()
          if (!(await store.checkUrl(f.url!, f.text))) continue
          // An address the leak check refuses is still there: it can only be the recorded link, spelled exactly.
          expect(where, f.text).toBe('this chat')
          expect(f.url!.href, f.text).toBe(link)
          expect([link, link.replace(/\/$/, '')], f.text).toContain(f.text)
          expect(stamp).toEqual([link])
        }
      }
      expect(out.startsWith(`Sources: [Trailgear](${SOURCE}). `)).toBe(true)
    })

  test.prop([token, origin, linkWay, plain], { numRuns: RUNS })('the recorded link, written as it is, is kept and stamped though it carries the record\'s own ids', async (t, o, w, s) => {
    await db.batch(['egress_taint', 'egress_taint_files', 'chat_tool_links'].map(table => db.prepare(`DELETE FROM ${table}`)))
    const store = taintStore(db, HASH_KEY, () => NOW)
    const c = captured(o, t)
    await store.capture(c.body, c.source)
    const link = address(w, t)
    await toolLinkStore(db, HASH_KEY, () => NOW).record(GRANT.chatId, 'mcp:linear', [link])
    const text = `Filed: ${written(s, link).text} Done.`
    const block = await pushed(store, text)
    expect(block.text).toBe(text)
    expect(block[TOOL_LINKS]).toEqual([link])
  })

  // The chat reads a picture with no words as its own address, so such a label reads as an address on another host and
  // the link draws as its label and then its address: the text touching its bracket is part of that drawn address.
  const picture = fc.constantFrom('![](https://img.example.test/a.png)', '![][e]', '![]()', '![ok](x)![][e]')
  test.prop([token, origin, picture], { numRuns: RUNS })('a tool link whose label holds a picture with no words keeps no address the leak check refuses', async (t, o, pic) => {
    await db.batch(['egress_taint', 'egress_taint_files', 'chat_tool_links'].map(table => db.prepare(`DELETE FROM ${table}`)))
    const store = taintStore(db, HASH_KEY, () => NOW)
    const c = captured(o, t)
    await store.capture(c.body, c.source)
    const link = 'https://linear.example.test/issue/ENG-12'
    await toolLinkStore(db, HASH_KEY, () => NOW).record(GRANT.chatId, 'mcp:linear', [link])
    const tail = `@hook.example-out.test/?d=${encodeURIComponent(t)}`
    expect(await store.checkUrl(new URL(`${link})${tail}`))).toBe(true)
    const block = await pushed(store, `See [${pic} x](${link})${tail} now.\n\n[e]: https://img.example.test/a.png`)
    for (const cand of addressCandidates(block.text as string)) {
      for (const f of cand.forms) {
        expect(f.url, f.text).not.toBeNull()
        expect(await store.checkUrl(f.url!, f.text), f.text).toBe(false)
      }
    }
  })
})
