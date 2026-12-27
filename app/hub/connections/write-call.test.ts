// The outbox's MCP write through the WriteGateway: `runWriteAction`'s `mcp.tool.call` line, the
// connection's object op (write-call.ts `writeCallOp`) and the answer's mapping (`mcpWriteVia`), against the modern and
// legacy fixtures. Ways it can fail, written down first:
//  1. a write goes out with pins missing,
//     or with the arguments in any other shape;
//  2. a stale generation, tool hash or policy revision (a trust flip, a new confirm, a changed tool), a pause, a read tool
//     or an unknown tool sends anything (every "nothing left" read from the fixture's log, with a control);
//  3. an answer after the POST left is read as `sent: 'no'`, or the hub sends a second POST, now or after a restart;
//  4. the ref carries anything from the server's answer;
//  5. a stale list isn't listed again first, so a fresh write is refused (or a stale one goes out on the old list).
import { beforeEach, describe, expect, it } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { LIST_TTL_MS } from '../../test/upstreams/mcp/modern'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { WriteRequest, WriteResult } from '../index/contract'
import { err } from '../index/errors'
import type { Upstream } from '../oauth/http'
import { mcpWriteVia, runWriteAction, type WriteGatewayDeps } from '../outbox-entry/gateway'
import * as G from './gateway'
import { objectOps } from './hooks'
import type { ConnectionRecord } from './record'
import { ConnWorld, firstAdmin, server, confirmModes, connectTools } from './testing/kit'
import type { McpWriteInput } from './write-call'

const MODERN_OPEN = `https://${HOSTS.modern}/open/mcp`
const LEGACY_OPEN = `https://${HOSTS.legacy}/mcp`
const ID = 'mcp:helpdesk'

let fx: McpFixtures
let w: ConnWorld
let through: (req: Request, next: Upstream) => Promise<Response>

beforeEach(() => {
  fx = createMcpFixtures()
  through = (req, next) => next(req)
  w = new ConnWorld(req => through(req, fx.fetch))
  w.ops = { ...objectOps }
})

const record = (): ConnectionRecord => w.raw(ID) as ConnectionRecord
const reached = (url: string) => fx.log.for(new URL(url).host, new URL(url).pathname)
const toolCalls = (url: string) => reached(url).filter(e => e.rpc === 'tools/call').length

async function prepareAndConfirm(url: string) {
  await connectTools(w, { slug: 'helpdesk', url, modes: { notes_write: 'write', notes_search: 'read' } })
  fx.log.clear()
  fx.modern.writes.length = 0
  fx.legacy.writes.length = 0
}

/** The pins as the dispatcher would send them now (hub-call.ts `expectFor`, from the action's scope). */
const input = (over: Partial<McpWriteInput> = {}): McpWriteInput => {
  const r = record()
  return {
    accountId: ID, tool: 'notes_write', args: { folder: 'ops', text: 'ship it' },
    expect: { generation: r.generation, defHash: r.tools.find(t => t.name === 'notes_write')!.defHash, policyRev: r.policyRev, authority: 'approval' as const },
    ...over,
  }
}
const via = (i: McpWriteInput) => mcpWriteVia(w.object(ID), i)

const request = (i: McpWriteInput, over: Partial<WriteRequest> = {}): WriteRequest => ({
  actionId: 'ac_w2', attempt: 1, requestId: 'req_w2', accountId: i.accountId,
  expect: { connectedAtMs: i.expect.generation, ...i.expect }, operation: 'mcp.tool.call', args: { tool: i.tool, arguments: i.args }, ...over,
})
const gatewayDeps = (calls: McpWriteInput[] = []): WriteGatewayDeps => ({
  shopifyWrite: async () => { throw new Error('no Shopify here') },
  slackChannelPost: async () => { throw new Error('no Slack here') },
  mcpToolCall: async i => { calls.push(i); return via(i) },
})

describe.each([{ era: 'modern', url: MODERN_OPEN }, { era: 'legacy', url: LEGACY_OPEN }])('one outbox write ($era)', ({ url }) => {
  it('goes out once through the WriteGateway, its ref ours alone and the server text beside it', async () => {
    await prepareAndConfirm(url)
    const res = await runWriteAction(gatewayDeps(), request(input()))
    expect(res).toEqual({ ok: true, value: { ref: 'helpdesk_notes_write ran', result: '{"written":true,"folder":"ops"}' } })
    expect(toolCalls(url)).toBe(1)
    expect(url === MODERN_OPEN ? fx.modern.writes : fx.legacy.writes).toEqual([expect.objectContaining({ tool: 'notes_write', args: { folder: 'ops', text: 'ship it' } })])
  })

  it('a stale generation or policy revision, a pause, a read tool or an unknown tool sends nothing; the control goes, and so does a write pinned to an older definition', async () => {
    await prepareAndConfirm(url)
    const now = input()
    const cases: [string, McpWriteInput][] = [
      ['generation', { ...now, expect: { ...now.expect, generation: now.expect.generation + 1 } }],
      ['policyRev', { ...now, expect: { ...now.expect, policyRev: now.expect.policyRev + 1 } }],
      ['read tool', { ...now, tool: 'notes_search' }],
      ['unknown tool', { ...now, tool: 'notes_delete' }],
    ]
    for (const [why, i] of cases) expect(await via(i), why).toMatchObject({ ok: false, sent: 'no' })
    expect(reached(url), 'nothing reached the server, not even a list').toEqual([])
    // A trust flip during the hold bumps policyRev: the pins approved before it send nothing.
    expect((await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: ID, trusted: true, ifRev: record().policyRev })).ok).toBe(true)
    expect(await via(now)).toEqual({ ok: false, error: expect.objectContaining({ code: 'definition_changed' }), sent: 'no' })
    // A confirm that moves this tool's level (On to Ask each time, which an approval may still use) stops it too.
    const r = record()
    const again = await confirmModes(w, ID, { notes_write: 'ask' })
    expect(again.ok).toBe(true)
    const beforeConfirm = { ...now, expect: { ...now.expect, policyRev: r.policyRev } }
    expect(await via(beforeConfirm)).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    await w.core(ID).setPaused(ID, true)
    expect(await via(input())).toMatchObject({ ok: false, error: { code: 'paused' }, sent: 'no' })
    expect(toolCalls(url)).toBe(0)
    // The control: unpaused, today's pins go out once.
    await w.core(ID).setPaused(ID, false)
    expect(await via(input())).toMatchObject({ ok: true })
    expect(toolCalls(url)).toBe(1)
    // Approved on a definition the server has since updated: the approval follows the tool, so it goes out once.
    const older = input()
    expect(await via({ ...older, expect: { ...older.expect, defHash: '0'.repeat(64) } })).toMatchObject({ ok: true })
    expect(toolCalls(url)).toBe(2)
  })

  it("a level change refuses only its own tool's held writes; a trust flip, pause or settings change refuses every tool's", async () => {
    await prepareAndConfirm(url)
    const confirm = async (modes: Parameters<typeof confirmModes>[2]) => expect((await confirmModes(w, ID, modes)).ok).toBe(true)
    // A second write tool on the same connection.
    await confirm({ notes_read: 'ask' })
    const pinned = (tool: string): McpWriteInput => input({ tool, expect: { ...input().expect, defHash: record().tools.find(t => t.name === tool)!.defHash } })
    // Two writes held at today's revision, one per tool; then an Admin moves notes_write to Ask each time.
    const heldX = pinned('notes_write')
    const heldY = { ...pinned('notes_read'), args: { id: 'n1' } }
    await confirm({ notes_write: 'ask' })
    expect(await via(heldX), 'the changed tool').toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    expect(toolCalls(url)).toBe(0)
    expect(await via(heldY), 'the other tool').toMatchObject({ ok: true })
    expect(toolCalls(url)).toBe(1)
    // Held again at today's revision: a trust flip refuses both.
    const both = [pinned('notes_write'), { ...pinned('notes_read'), args: { id: 'n1' } }]
    expect((await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: ID, trusted: true, ifRev: record().policyRev })).ok).toBe(true)
    for (const i of both) expect(await via(i), i.tool).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    expect(toolCalls(url)).toBe(1)
  })

  it('a switch send goes only while the tool is On, an approval while On or Ask each time; Off sends neither', async () => {
    await prepareAndConfirm(url)
    const setMode = async (mode: 'write' | 'ask' | 'off') => expect((await confirmModes(w, ID, { notes_write: mode, notes_search: 'read' })).ok).toBe(true)
    const send = (authority: 'switch' | 'approval') => { const i = input(); return via({ ...i, expect: { ...i.expect, authority } }) }
    await setMode('ask')
    expect(record().tools.find(t => t.name === 'notes_write')!.mode).toBe('ask')
    expect(await send('switch')).toEqual({ ok: false, error: expect.objectContaining({ code: 'write_refused' }), sent: 'no' })
    expect(toolCalls(url)).toBe(0)
    expect(await send('approval')).toMatchObject({ ok: true })
    expect(toolCalls(url)).toBe(1)
    await setMode('write')
    expect(await send('switch')).toMatchObject({ ok: true })
    expect(await send('approval')).toMatchObject({ ok: true })
    expect(toolCalls(url)).toBe(3)
    await setMode('off')
    for (const authority of ['switch', 'approval'] as const) expect(await send(authority), authority).toMatchObject({ ok: false, error: { code: 'unknown_tool' }, sent: 'no' })
    expect(toolCalls(url)).toBe(3)
  })

  it('an answer that isn\'t a clean result is `sent: unknown` after one POST; nothing resends it, the gateway or a restart', async () => {
    await prepareAndConfirm(url)
    through = async (req, next) => {
      const body = req.method === 'POST' ? ((await req.clone().json().catch(() => null)) as { method?: unknown } | null) : null
      if (body?.method === 'tools/call') {
        await next(req)
        return new Response(': dropped\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }
      return next(req)
    }
    const res = await runWriteAction(gatewayDeps(), request(input()))
    expect(res).toMatchObject({ ok: false, sent: 'unknown' })
    expect(toolCalls(url)).toBe(1)
    // The object restarts over its stored record and runs its alarm: no write is sent again by the hub itself.
    w.evict(ID)
    await w.core(ID).alarm()
    expect(toolCalls(url)).toBe(1)
  })
})

describe('the WriteGateway\'s own refusals for mcp.tool.call', () => {
  it('pins missing, pins on another operation, extra or missing arguments, or another account shape: refused, nothing sent', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    const calls: McpWriteInput[] = []
    const i = input()
    const bad: WriteRequest[] = [
      { ...request(i), expect: { connectedAtMs: 1 } },
      { ...request(i), expect: { connectedAtMs: 1, generation: 1, defHash: i.expect.defHash } as WriteRequest['expect'] },
      { ...request(i), args: { tool: 'notes_write', arguments: i.args, connection: 'mcp:other' } },
      { ...request(i), args: { arguments: i.args } },
      { ...request(i), args: { tool: 'notes write', arguments: i.args } },
      { ...request(i), accountId: 'shopify:store' },
      { ...request(i), operation: 'slack.channel.post' },
    ]
    for (const r of bad) expect(await runWriteAction(gatewayDeps(calls), r), JSON.stringify(r)).toMatchObject({ ok: false, sent: 'no' })
    expect(calls.filter(c => c.accountId === ID)).toEqual([])
    expect(reached(MODERN_OPEN)).toEqual([])
  })
})

describe('mcpWriteVia: what the object\'s answer means', () => {
  const stub = (answer: () => unknown) => ({ connectionOp: () => answer() })
  const i: McpWriteInput = { accountId: ID, tool: 'notes_write', args: {}, expect: { generation: 1, defHash: 'a'.repeat(64), policyRev: 1, authority: 'approval' } }
  it('a refusal before the op ran is `no`; a throw, `internal`, or an answer that isn\'t one is `unknown`', async () => {
    for (const code of ['invalid_args', 'not_built', 'unknown_tool', 'not_configured'] as const) {
      expect(await mcpWriteVia(stub(() => err(code)), i), code).toMatchObject({ ok: false, sent: 'no' })
    }
    expect(await mcpWriteVia(stub(() => err('internal')), i)).toMatchObject({ ok: false, error: { code: 'internal' }, sent: 'unknown' })
    expect(await mcpWriteVia(stub(() => { throw new Error('rpc broke') }), i)).toMatchObject({ ok: false, sent: 'unknown' })
    expect(await mcpWriteVia(stub(() => ({ ok: true, value: { nope: 1 } })), i)).toMatchObject({ ok: false, sent: 'unknown' })
    const answered: WriteResult = { ok: true, value: { ref: 'x ran' } }
    expect(await mcpWriteVia(stub(() => ({ ok: true, value: answered })), i)).toEqual(answered)
    expect(await mcpWriteVia(stub(() => ({ ok: true, value: answered })), { ...i, accountId: 'shopify:store' })).toMatchObject({ ok: false, sent: 'no' })
  })
})

describe('per-tool pin stamps at the hub core', () => {
  it('a record stored without stamps lets only an exact pin through, and a change to one tool stamps the rest', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    const unstamped = record()
    const { sharedRev: _shared, ...withoutShared } = unstamped
    const tools = withoutShared.tools.map(({ rev: _rev, ...t }) => t)
    w.store(ID).put('record', { ...withoutShared, tools })

    const now = input()
    expect(await via({ ...now, expect: { ...now.expect, policyRev: now.expect.policyRev - 1 } })).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    expect(await via(now)).toMatchObject({ ok: true })
    expect(toolCalls(MODERN_OPEN)).toBe(1)

    expect((await confirmModes(w, ID, { notes_search: 'ask' })).ok).toBe(true)
    const stamped = record()
    expect(stamped.policyRev).toBe(now.expect.policyRev + 1)
    expect(stamped.sharedRev).toBe(now.expect.policyRev)
    expect(stamped.tools.find(t => t.name === 'notes_write')!.rev).toBe(now.expect.policyRev)
    expect(stamped.tools.find(t => t.name === 'notes_search')!.rev).toBe(stamped.policyRev)
    expect(await via(input({ expect: now.expect }))).toMatchObject({ ok: true })
    expect(toolCalls(MODERN_OPEN)).toBe(2)
    expect(await via(input({ expect: { ...now.expect, policyRev: now.expect.policyRev - 1 } }))).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
  })

  it('a confirm that changes nothing leaves a held write\'s pin holding, so the write still goes once', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    const held = input()
    expect((await confirmModes(w, ID, { notes_write: 'write' })).ok).toBe(true)
    expect(record().policyRev).toBe(held.expect.policyRev + 1)
    expect(await via(held)).toMatchObject({ ok: true })
    expect(toolCalls(MODERN_OPEN)).toBe(1)
  })

  it('a reviewed tool removed by a list refuses its held write while another tool\'s pin still holds', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    expect((await confirmModes(w, ID, { notes_read: 'ask' })).ok).toBe(true)
    const write = input()
    const read: McpWriteInput = { ...write, tool: 'notes_read', args: { id: 'n1' }, expect: { ...write.expect, defHash: record().tools.find(t => t.name === 'notes_read')!.defHash } }
    through = async (req, next) => {
      const body = req.method === 'POST' ? ((await req.clone().json().catch(() => null)) as { method?: unknown } | null) : null
      if (body?.method !== 'tools/list') return next(req)
      const res = await next(req)
      const page = (await res.json()) as { result?: { tools?: { name: string }[] } }
      if (!page.result || !Array.isArray(page.result.tools)) return new Response(JSON.stringify(page), { status: res.status, headers: res.headers })
      const tools = page.result.tools.filter(t => t.name !== 'notes_read')
      return new Response(JSON.stringify({ ...page, result: { ...page.result, tools } }), { status: res.status, headers: res.headers })
    }
    w.clock.ms += LIST_TTL_MS + 1
    const listed = await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID })
    expect(listed.ok).toBe(true)
    expect(record().tools.find(t => t.name === 'notes_read')).toMatchObject({ hidden: 'gone' })

    const before = toolCalls(MODERN_OPEN)
    expect(await via(read)).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    expect(toolCalls(MODERN_OPEN)).toBe(before)
    expect(await via(write)).toMatchObject({ ok: true })
    expect(toolCalls(MODERN_OPEN)).toBe(before + 1)
  })
})

describe('a stale list is listed again first', () => {
  it('past its ttlMs, the write lists, then goes out once on the new list', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    w.clock.ms += LIST_TTL_MS + 1
    expect(await via(input())).toMatchObject({ ok: true })
    const rpcs = reached(MODERN_OPEN).map(e => e.rpc)
    expect(rpcs).toContain('tools/list')
    expect(rpcs.filter(r => r === 'tools/call')).toHaveLength(1)
    expect(rpcs.indexOf('tools/list')).toBeLessThan(rpcs.indexOf('tools/call'))
  })

  it('pins that no longer hold send nothing at all, not even the list a stale write would make first', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    const old = input()
    expect((await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: ID, trusted: true, ifRev: record().policyRev })).ok).toBe(true)
    w.clock.ms += LIST_TTL_MS + 1
    expect(await via(old)).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    expect(reached(MODERN_OPEN)).toEqual([])
  })
})
