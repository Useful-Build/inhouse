// Tool links end to end in the egress: the record (tool-links.ts), the capture that fills it (index.ts) and the answer
// check that reads it (answer-links.ts, through `/events/`), on real D1. Ways it can fail, written first:
//  1. an address is at rest (the table holds anything but a keyed digest), or one chat's row counts in another;
//  2. a link is recorded that the answer never gave the agent (a tool's own error, an answer the capture refused), or
//     one that doesn't keep the link shape;
//  3. a row older than 7 days, or one evicted by a newer flood, is still a tool link; a re-read doesn't refresh it;
//  4. a failed record fails the tool call;
//  5. a link the agent changed (a query added, another case, a fragment) is kept because it looks like a recorded one;
//  6. a recorded link is removed from an answer for the ids it carries, or kept without its stamp; a stamp the runner
//     sent is passed on; a run's structured output keeps one.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ToolInfo } from '../../hub/index/contract.ts'
import type { RunEvent } from '../../shared/protocol/index.ts'
import { AuditKeyMissingError } from '../db/audit.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { LINK_REMOVED, LINKS_CHECKED, TOOL_LINKS } from './answer-links.ts'
import type { HubRouteDeps, ReadGatewayLike } from './hub.ts'
import { handleEgress, type EgressOptions } from './index.ts'
import { TAINT_TTL_MS, taintStore } from './taint.ts'
import { egressRequest, GRANT, harness } from './testing/harness.ts'
import { TOOL_LINKS_PER_CHAT, toolLinkStore } from './tool-links.ts'

const db = env.DB
const HASH_KEY = 'tool-links-test-hash-key-0123456789'
const NOW = 1_800_000_000_000
/** A link as a vendor's app gives it: it carries the record's own id, which the leak check tracks. */
const ISSUE = 'https://linear.app/acme/issue/8f14e45f-ceea-467f-a0e6-6b2a4c1d9e11/late-orders'
const OTHER = 'https://linear.app/acme/issue/1c383cd3-0b7e-4d2a-9f0a-77e1a6c5b210/returns'
const LINEAR = 'mcp:linear'
const TABLES = ['chat_tool_links', 'egress_taint', 'egress_taint_files', 'connection_tokens']

const clock = { ms: NOW }
const links = (now: () => number = () => clock.ms, perChat?: number) => toolLinkStore(db, HASH_KEY, now, perChat === undefined ? {} : { perChat })
const rows = async () => (await db.prepare('SELECT chat_id, digest, account_id, seen_at_ms FROM chat_tool_links ORDER BY n').all<{ chat_id: string; digest: string; account_id: string; seen_at_ms: number }>()).results

beforeEach(async () => {
  clock.ms = NOW
  await db.batch(TABLES.map(t => db.prepare(`DELETE FROM ${t}`)))
})

describe('toolLinkStore', () => {
  it('a recorded link is a tool link in its chat, exactly as given, and nowhere else; the table holds a keyed digest, never the address (failure 1)', async () => {
    const s = links()
    expect(await s.record('chat-a', LINEAR, [ISSUE, ISSUE, OTHER])).toEqual({ recorded: 2, refused: 0 })
    expect([...(await s.recorded('chat-a', [ISSUE, OTHER, `${ISSUE}?x=1`, ISSUE.toUpperCase(), 'https://linear.app/']))]).toEqual([ISSUE, OTHER])
    expect((await s.recorded('chat-b', [ISSUE])).size).toBe(0)
    const stored = await rows()
    expect(stored.map(r => [r.chat_id, r.account_id, r.seen_at_ms])).toEqual([['chat-a', LINEAR, NOW], ['chat-a', LINEAR, NOW]])
    for (const r of stored) expect(r.digest).toMatch(/^[0-9a-f]{32}$/)
    expect(JSON.stringify(stored)).not.toContain('linear.app')
    // The digest is over the chat too, and under the key: the same address elsewhere, or under another key, is another row.
    await s.record('chat-b', LINEAR, [ISSUE])
    expect(new Set((await rows()).map(r => r.digest)).size).toBe(3)
    expect((await toolLinkStore(db, `${HASH_KEY}-other`, () => NOW).recorded('chat-a', [ISSUE])).size).toBe(0)
  })

  it('only an address that keeps the link shape as written is recorded; the rest are counted (failure 2)', async () => {
    const bad = ['http://linear.app/x', 'https://Linear.app/x', 'https://linear.app/r?to=https://evil.example.com', 'https://linear.app/oauth/authorize', 'https://linear.app', 'not a link']
    expect(await links().record('chat-a', LINEAR, [ISSUE, ...bad])).toEqual({ recorded: 1, refused: bad.length })
    expect(await rows()).toHaveLength(1)
    expect(await links().record('chat-a', LINEAR, bad)).toEqual({ recorded: 0, refused: bad.length })
    expect((await links().recorded('chat-a', bad)).size).toBe(0)
  })

  it('a link lives 7 days from its last sighting: a re-read refreshes it, and past the window it is no tool link (failure 3)', async () => {
    const s = links()
    await s.record('chat-a', LINEAR, [ISSUE, OTHER])
    clock.ms = NOW + TAINT_TTL_MS - 1
    expect([...(await s.recorded('chat-a', [ISSUE, OTHER]))]).toEqual([ISSUE, OTHER])
    await s.record('chat-a', LINEAR, [ISSUE])
    expect(await rows()).toHaveLength(2)
    clock.ms = NOW + TAINT_TTL_MS
    expect([...(await s.recorded('chat-a', [ISSUE, OTHER]))]).toEqual([ISSUE])
    clock.ms = NOW + 2 * TAINT_TTL_MS - 1
    expect((await s.recorded('chat-a', [ISSUE])).size).toBe(0)
  })

  it('a chat keeps its newest links: a flood evicts that chat\'s oldest and no other chat\'s (failure 3)', async () => {
    expect(TOOL_LINKS_PER_CHAT).toBe(500)
    const s = links(() => clock.ms, 5)
    const link = (i: number) => `https://linear.app/acme/issue/ENG-${i}`
    await s.record('chat-b', LINEAR, [ISSUE])
    await s.record('chat-a', LINEAR, [1, 2, 3, 4, 5].map(link))
    clock.ms = NOW + 1
    await s.record('chat-a', LINEAR, [6, 7, 3].map(link))
    expect([...(await s.recorded('chat-a', [1, 2, 3, 4, 5, 6, 7].map(link)))]).toEqual([3, 4, 5, 6, 7].map(link))
    expect((await rows()).filter(r => r.chat_id === 'chat-a')).toHaveLength(5)
    expect((await s.recorded('chat-b', [ISSUE])).size).toBe(1)
  })

  it('without the hash key nothing is written or read: it throws by name', async () => {
    const s = toolLinkStore(db, '', () => NOW)
    await expect(s.record('chat-a', LINEAR, [ISSUE])).rejects.toBeInstanceOf(AuditKeyMissingError)
    await expect(s.recorded('chat-a', [ISSUE])).rejects.toBeInstanceOf(AuditKeyMissingError)
    expect(await rows()).toEqual([])
  })
})

describe('a connection\'s answer on `/hub/` and the agent\'s answer on `/events/`', () => {
  const taint = () => taintStore(db, HASH_KEY, () => clock.ms)
  const capturing = (): EgressOptions => ({ captureTaint: (body, source) => taint().capture(body, source).then(() => undefined) })
  const tool: ToolInfo = { name: 'linear_get_issue', connector: LINEAR, description: 'Get an issue.', inputSchema: { type: 'object' }, source: LINEAR, trust: 'untrusted' }
  /** The hub answering one read with `data` (a connection's answer as the hub sends it). */
  const hubWith = (data: Record<string, unknown>): HubRouteDeps => {
    const hub: ReadGatewayLike = { listTools: async () => ({ ok: true, value: [tool] }), callTool: async () => ({ ok: true, value: { data } }) }
    return { hub, now: () => clock.ms, requestId: () => 'req-links', log: () => undefined, guard: taint() }
  }
  const answer = (over: Record<string, unknown> = {}) => ({ texts: ['One issue.'], structuredContent: { issue: { url: ISSUE, title: 'Late orders' } }, dropped: 0, links: [ISSUE], ...over })
  const world = (grant: RunGrant = GRANT, over: Parameters<typeof harness>[0] = {}) =>
    harness({ answerUrlLeaks: (url, written) => taint().checkUrl(url, written), toolLinks: links(), ...over }, grant)
  const read = async (h: Awaited<ReturnType<typeof harness>>, data: Record<string, unknown>, opts: EgressOptions = capturing()) =>
    handleEgress(
      egressRequest('/hub/', { body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool.name, arguments: {} } }, headers: { 'content-type': 'application/json' } }),
      { ...h.deps, hub: hubWith(data) }, opts,
    )
  const assistant = (text: string, grant: RunGrant = GRANT, extra: Record<string, unknown> = {}): RunEvent =>
    ({ runId: grant.turnId, seq: 1, type: 'sdk', truncated: false, message: { type: 'assistant', session_id: 's1', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text, ...extra }] } } }) as RunEvent
  /** The events the BrandAgent was handed for `events`. */
  const stored = async (h: Awaited<ReturnType<typeof harness>>, events: RunEvent[], grant: RunGrant = GRANT) => {
    h.rpc.ingestAnswer = { ackSeq: 1, stop: false }
    const res = await handleEgress(egressRequest('/events/', { body: { turnId: grant.turnId, events } }), h.deps, capturing())
    expect(res.status).toBe(200)
    const [, got] = h.rpc.callsOf('ingest').at(-1)!.args as [string, RunEvent[]]
    return got
  }
  const block = (events: RunEvent[]) => ((events[0] as Extract<RunEvent, { type: 'sdk' }>).message.message as { content: Record<string, unknown>[] }).content[0]!

  it('the link a tool returned is kept in the answer and stamped, though it carries the tool\'s ids; a changed one is removed (failures 5, 6)', async () => {
    const h = await world()
    const res = await read(h, answer())
    expect(res.status).toBe(200)
    // What the agent reads holds the address in the tool's data, and nothing of the list beside it.
    const text = (JSON.parse(await res.text()) as { result: { content: { text: string }[] } }).result.content[0]!.text
    expect(JSON.parse(text)).toMatchObject({ outside: true, source: LINEAR, structuredContent: { issue: { url: ISSUE } } })
    expect(text).not.toContain('"links"')
    expect(h.logs).toContainEqual({ event: 'egress_tool_link', path: 'read', accountId: LINEAR, recorded: 1, refused: 0, runner: 'runner-0' })
    expect(JSON.stringify(h.logs)).not.toContain('linear.app')
    // The control: the leak check alone would remove it.
    expect(await taint().checkUrl(new URL(ISSUE), ISSUE)).toBe(true)

    const written = `Here it is: [Open in Linear](${ISSUE}), or ${ISSUE} bare. Not ${ISSUE}?x=1, not ${ISSUE}#c1, not ${ISSUE.replace('https:', 'http:')}, not [this](${ISSUE.replace('linear.app', 'Linear.app')}).`
    const got = block(await stored(h, [assistant(written)]))
    expect(got.text).toBe(`Here it is: [Open in Linear](${ISSUE}), or ${ISSUE} bare. Not ${LINK_REMOVED}, not ${LINK_REMOVED}, not ${LINK_REMOVED}, not this ${LINK_REMOVED}.`)
    expect(got[LINKS_CHECKED]).toBe(true)
    expect(got[TOOL_LINKS]).toEqual([ISSUE])
  })

  it('a link recorded in one chat is removed from another chat\'s answer (failure 1)', async () => {
    await read(await world(), answer())
    const other: RunGrant = { ...GRANT, chatId: 'chat-b', turnId: 't_turn2', runId: 'r_run2' }
    const got = block(await stored(await world(other), [assistant(`[Open in Linear](${ISSUE})`, other)], other))
    expect(got.text).toBe(`Open in Linear ${LINK_REMOVED}`)
    expect(got).not.toHaveProperty(TOOL_LINKS)
  })

  it('a row past 7 days is no tool link: the same answer is then cleaned as before (failure 3)', async () => {
    const h = await world()
    await read(h, answer())
    clock.ms = NOW + TAINT_TTL_MS - 1
    expect(block(await stored(h, [assistant(`[Open](${ISSUE})`)]))[TOOL_LINKS]).toEqual([ISSUE])
    clock.ms = NOW + TAINT_TTL_MS
    // The taint captured again, so it is as fresh as the answer: only the link's own age decides below.
    await taint().capture(JSON.stringify({ issue: { url: ISSUE } }), { route: 'hub', tool: null })
    const got = block(await stored(h, [assistant(`[Open](${ISSUE})`)]))
    expect(got.text).toBe(`Open ${LINK_REMOVED}`)
    expect(got).not.toHaveProperty(TOOL_LINKS)
  })

  it('nothing is recorded for a tool\'s own error or for an answer the capture refused; entries that are no links are counted (failure 2)', async () => {
    const h = await world()
    expect((await read(h, answer({ isError: true }))).status).toBe(200)
    expect((await read(h, answer(), { captureTaint: async () => { throw new Error('d1 down') } })).status).toBe(500)
    expect(await rows()).toEqual([])
    expect(h.logs.filter(l => l.event === 'egress_tool_link')).toEqual([])
    // An answer with no links, or with entries that aren't links, records nothing and is still read.
    expect((await read(h, answer({ links: undefined }))).status).toBe(200)
    expect((await read(h, answer({ links: ['http://linear.app/x'] }))).status).toBe(200)
    expect(await rows()).toEqual([])
    expect(h.logs).toContainEqual({ event: 'egress_tool_link', path: 'read', accountId: LINEAR, recorded: 0, refused: 1, runner: 'runner-0' })
  })

  it('a record that fails never fails the call: the answer is read, the failure logged by name, and the link is just not a link (failure 4)', async () => {
    const h = await world(GRANT, { toolLinks: { record: async () => { throw new TypeError(`could not store ${ISSUE}`) }, recorded: links().recorded } })
    const res = await read(h, answer())
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('Late orders')
    expect(h.logs).toContainEqual({ event: 'egress_tool_link_failed', path: 'read', accountId: LINEAR, error: 'TypeError', runner: 'runner-0' })
    expect(JSON.stringify(h.logs)).not.toContain('linear.app')
    expect(block(await stored(h, [assistant(`[Open](${ISSUE})`)])).text).toBe(`Open ${LINK_REMOVED}`)
  })

  it('a stamp the runner sent is dropped, and a run\'s structured output keeps no tool link (failure 6)', async () => {
    const h = await world()
    await read(h, answer())
    const forged = block(await stored(h, [assistant('No link here.', GRANT, { [TOOL_LINKS]: ['https://evil.example.com/x'] })]))
    expect(forged).toEqual({ type: 'text', text: 'No link here.', [LINKS_CHECKED]: true })
    const finished = { runId: GRANT.turnId, seq: 2, type: 'finished', subtype: 'success', isError: false, numTurns: 1, costUsd: 0.01, usage: {}, structuredOutput: { summary: `See [the issue](${ISSUE})`, link: ISSUE } } as RunEvent
    const got = await stored(h, [assistant(`[Open](${ISSUE})`), finished])
    expect(block(got)[TOOL_LINKS]).toEqual([ISSUE])
    expect((got[1] as { structuredOutput: unknown }).structuredOutput).toEqual({ summary: `See the issue ${LINK_REMOVED}`, link: LINK_REMOVED })
  })

  it('a failed read of the record is logged, and the link is then checked like any other address; a transient one fails the push', async () => {
    const h = await world(GRANT, { toolLinks: { record: links().record, recorded: async () => { throw new Error('D1_ERROR: unavailable') } } })
    await read(h, answer())
    const got = block(await stored(h, [assistant(`[Open](${ISSUE})`)]))
    expect(got.text).toBe(`Open ${LINK_REMOVED}`)
    expect(h.logs).toContainEqual({ event: 'answer_link_check_failed', error: 'Error', count: 1, runner: 'runner-0' })
    // A transient failure fails the push instead, so the runner sends the batch again.
    const t = await world(GRANT, { toolLinks: { record: links().record, recorded: async () => { throw new Error('D1_ERROR: Network connection lost.') } } })
    const res = await handleEgress(egressRequest('/events/', { body: { turnId: GRANT.turnId, events: [assistant(`[Open](${ISSUE})`)] } }), t.deps, capturing())
    expect(res.status).toBe(500)
    expect(t.rpc.callsOf('ingest')).toEqual([])
  })
})
