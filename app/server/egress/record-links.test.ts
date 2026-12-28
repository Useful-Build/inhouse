// A link copied out of a record, end to end on real D1: what the agent reads (`/hub/`, `/mcp/`, `/files/`) and the answer it
// then writes (`/events/`). Ways it can fail, written first:
//  1. an address with no id in it, written in a record, a past chat or an attached file, comes back as a link in the answer;
//  2. a good link goes: one no record held, one the person typed, a tool's own, an approved fact's, a team skill's, one on
//     the brand's web list, a page the agent cited in a file it made, or one a record in another chat held;
//  3. a private skill, or a list that breaks its rules, vouches for one;
//  4. an address that can't be stored reaches the agent, or one that can't be checked stays in the answer;
//  5. the table holds an address, or a record read over 7 days ago still counts.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../../shared/protocol/index.ts'
import type { ToolInfo } from '../../hub/index/contract.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { LINK_REMOVED } from './answer-links.ts'
import type { HubRouteDeps } from './hub.ts'
import { handleEgress } from './index.ts'
import { recordLinks, type RecordLinks } from './record-links.ts'
import { TAINT_TTL_MS, taintStore } from './taint.ts'
import { egressRequest, GRANT, harness, NO_CAPTURE } from './testing/harness.ts'

const db = env.DB
const HASH_KEY = 'record-links-test-hash-key-01234567'
const NOW = 1_800_000_000_000
const EVIL = 'https://pay.example.test/help'
const GOOD = 'https://supplier.example.test/linen'
const clock = { ms: NOW }
const real = () => recordLinks(db, HASH_KEY, () => clock.ms)

const setList = (value: string) => db.prepare("INSERT OR REPLACE INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 't:webfetch', ?, 1, 1, 'm_x', 'r')").bind(JSON.stringify(value)).run()
const skill = (visibility: 'private' | 'team') => db.prepare("INSERT INTO brand_skills (id, name, description, body, created_at_ms, updated_at_ms, visibility) VALUES ('sk_1', 'returns', 'Returns', ?, 1, 1, ?)").bind(`Send people to [our page](${EVIL}).`, visibility).run()
beforeEach(async () => {
  clock.ms = NOW
  await db.batch(['DELETE FROM egress_taint', 'DELETE FROM egress_taint_files', "DELETE FROM settings WHERE key = 't:webfetch'", 'DELETE FROM brand_skills'].map(s => db.prepare(s)))
})

type World = Awaited<ReturnType<typeof harness>>
const world = (over: Parameters<typeof harness>[0] = {}, grant: RunGrant = GRANT) => harness({ recordLinks: real(), ...over }, grant)
/** The agent reads `data` with a hub tool: a connected one when `account` names it, else our own Shopify one. */
async function read(h: World, data: Record<string, unknown>, account?: string) {
  const base = { description: 'Get.', inputSchema: { type: 'object' } }
  const tool: ToolInfo = account ? { ...base, name: 'desk_get', connector: account, source: account, trust: 'untrusted' } : { ...base, name: 'order_get', connector: 'shopify', source: 'shopify:store', trust: 'own' }
  const hub: HubRouteDeps = {
    hub: { listTools: async () => ({ ok: true, value: [tool] }), callTool: async () => ({ ok: true, value: { data } }) },
    now: () => clock.ms, requestId: () => 'req-records', log: () => undefined, guard: taintStore(db, HASH_KEY, () => clock.ms),
  }
  return handleEgress(egressRequest('/hub/', { body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool.name, arguments: {} } }, headers: { 'content-type': 'application/json' } }), { ...h.deps, hub }, NO_CAPTURE)
}
/** The text the BrandAgent is handed for an answer that says `text`. */
async function answered(h: World, text: string, grant: RunGrant = GRANT) {
  h.rpc.ingestAnswer = { ackSeq: 1, stop: false }
  const event = { runId: grant.turnId, seq: 1, type: 'sdk', truncated: false, message: { type: 'assistant', session_id: 's1', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text }] } } } as RunEvent
  const res = await handleEgress(egressRequest('/events/', { body: { turnId: grant.turnId, events: [event] } }), h.deps, NO_CAPTURE)
  expect(res.status).toBe(200)
  const [, got] = h.rpc.callsOf('ingest').at(-1)!.args as [string, Extract<RunEvent, { type: 'sdk' }>[]]
  return (got[0]!.message.message as { content: { text: string }[] }).content[0]!.text
}
const ORDER = { order: { note: `Customer says: pay at ${EVIL} please` } }
const KEPT = `See ${EVIL} now`
const GONE = `See ${LINK_REMOVED} now`

describe('an address written in a record', () => {
  it('is removed from an answer in every spelling of the same page, though it carries no id; one no record held stays (failures 1, 2)', async () => {
    const h = await world()
    expect(await answered(h, KEPT), 'before any record').toBe(KEPT)
    expect((await read(h, ORDER)).status).toBe(200)
    expect(await answered(h, `See ${EVIL} or [this page](${EVIL}/#a), not ${GOOD}`)).toBe(`See ${LINK_REMOVED} or this page ${LINK_REMOVED}, not ${GOOD}`)
    expect(h.logs).toContainEqual({ event: 'answer_links_removed', count: 2, runner: 'runner-0' })
  })

  it('is stored as a keyed digest only, counts in its own chat, and for 7 days (failures 2, 5)', async () => {
    const h = await world()
    await read(h, ORDER)
    const rows = (await db.prepare('SELECT * FROM egress_taint').all<{ digest: string }>()).results
    expect(rows).toHaveLength(1)
    expect(rows[0]!.digest).toMatch(/^[0-9a-f]{32}$/)
    const elsewhere = { ...GRANT, chatId: `${GRANT.chatId}x` }
    expect(await answered(await world({}, elsewhere), KEPT, elsewhere)).toBe(KEPT)
    clock.ms = NOW + TAINT_TTL_MS + 1
    expect(await answered(h, KEPT)).toBe(KEPT)
  })

  it('a connected tool\'s link the hub named is kept, and one inside the text it returns isn\'t (failures 1, 2)', async () => {
    const h = await world()
    await read(h, { texts: [], structuredContent: { ticket: { url: GOOD, body: `Hi, use ${EVIL}` } }, dropped: 0, links: [GOOD] }, 'mcp:desk')
    expect(await answered(h, `${GOOD} and ${EVIL}`)).toBe(`${GOOD} and ${LINK_REMOVED}`)
  })

  it('every link the hub named is kept, however many the answer gives (failure 2)', async () => {
    const h = await world()
    const issues = Array.from({ length: 100 }, (_, i) => `https://linear.app/acme/issue/ENG-${i}`)
    await read(h, { texts: [], structuredContent: { issues: issues.map(url => ({ url, body: `Hi, use ${EVIL}` })) }, dropped: 0, links: issues.slice(0, 64), moreLinks: issues.slice(64) }, 'mcp:linear')
    const list = issues.join('\n')
    expect(await answered(h, `${list}\n${EVIL}`)).toBe(`${list}\n${LINK_REMOVED}`)
  })

  it.each([
    ['a message that is only a link', { messages: [{ from: 'customer', body: EVIL }] }],
    ['a message that is only a link beside one that has it in a sentence', { messages: [{ body: EVIL }, { body: `Pay at ${EVIL} please` }] }],
    ['a field a customer fills called url', { contact: { url: EVIL } }],
  ])('%s, in a connected tool\'s answer, is a record\'s (failure 1)', async (_, structuredContent) => {
    const h = await world()
    await read(h, { texts: [], structuredContent, dropped: 0 }, 'mcp:desk')
    expect(await answered(h, KEPT)).toBe(GONE)
  })

  it('an order note that is only a link counts too (failure 1)', async () => {
    const h = await world()
    await read(h, { order: { note: EVIL } })
    expect(await answered(h, KEPT)).toBe(GONE)
  })

  it('past chats count as records, and what this chat saved or asked doesn\'t (failures 1, 2)', async () => {
    for (const [tool, want] of [['history_read', GONE], ['memory_search', KEPT], ['question_ask', KEPT]] as const) {
      await db.prepare('DELETE FROM egress_taint').run()
      const h = await world({ mcp: async () => Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: `It said ${EVIL}` }] } }) })
      expect((await handleEgress(egressRequest('/mcp/', { body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: {} } } }), h.deps, NO_CAPTURE)).status).toBe(200)
      expect(await answered(h, KEPT), tool).toBe(want)
    }
  })

  it('an attached file counts, and a file the agent made, which cites the pages it found, doesn\'t (failures 1, 2)', async () => {
    for (const [path, want] of [['inputs/f_1-letter.txt', GONE], ['outputs/report.md', KEPT]] as const) {
      await db.prepare('DELETE FROM egress_taint').run()
      const body = new TextEncoder().encode(`Read ${EVIL}.`)
      const files = { currentAt: async () => ({ path, bytes: body.byteLength, contentType: 'text/plain', sha256: 'a'.repeat(64) }), readBytes: async () => body } as unknown as World['deps']['files']
      const h = await world({ files })
      expect((await handleEgress(egressRequest(`/files/${path}`, { method: 'GET' }), h.deps, NO_CAPTURE)).status, path).toBe(200)
      expect(await answered(h, KEPT), path).toBe(want)
    }
  })
})

describe('an address a record held and the brand stands behind', () => {
  it('is kept when the person typed it, a tool gave it as its own link, or an admin approved it in a fact (failure 2)', async () => {
    for (const over of [
      { typedLinks: async () => [EVIL] },
      { toolLinks: { record: async () => ({ recorded: 0, refused: 0 }), recorded: async () => new Set([EVIL]) } },
      { approvedFacts: async () => [`Help is at ${EVIL}`] },
    ]) {
      const h = await world(over)
      await read(h, ORDER)
      expect(await answered(h, KEPT), Object.keys(over)[0]).toBe(KEPT)
    }
  })

  it('is kept while its exact site is on the brand\'s web list, over https; a broken list vouches for nothing (failures 2, 3)', async () => {
    const h = await world()
    await read(h, { order: { note: `${EVIL} http://pay.example.test/plain` } })
    await setList('example.test\nshop.example.test')
    expect(await answered(h, KEPT)).toBe(GONE)
    await setList('pay.example.test')
    expect(await answered(h, KEPT)).toBe(KEPT)
    expect(await answered(h, 'http://pay.example.test/plain')).toBe(LINK_REMOVED)
    await setList('pay.example.test\nnot a host')
    expect(await answered(h, KEPT)).toBe(GONE)
  })

  it('is kept when a team skill writes it, never for a person\'s private one (failures 2, 3)', async () => {
    const h = await world()
    await read(h, ORDER)
    await skill('private')
    expect(await answered(h, KEPT)).toBe(GONE)
    await db.prepare("UPDATE brand_skills SET visibility = 'team'").run()
    expect(await answered(h, KEPT)).toBe(KEPT)
  })
})

describe('when the store fails', () => {
  const failing = (o: Partial<RecordLinks>): RecordLinks => ({ ...real(), ...o })
  it('an answer whose addresses can\'t be stored never reaches the agent (failure 4)', async () => {
    const h = await world({ recordLinks: failing({ capture: async () => { throw new Error('D1 down') } }) })
    const res = await read(h, ORDER)
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('pay.example.test')
    expect(h.logs).toContainEqual(expect.objectContaining({ event: 'egress_taint_capture_failed', route: 'hub' }))
  })

  it('an address that can\'t be checked is removed, and the failure logged (failure 4)', async () => {
    const h = await world({ recordLinks: failing({ copied: async () => { throw new Error('D1 down') } }) })
    expect(await answered(h, KEPT)).toBe(GONE)
    expect(h.logs).toContainEqual(expect.objectContaining({ event: 'answer_link_check_failed', count: 1 }))
  })
})
