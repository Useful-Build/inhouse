// One room for every connection's tools in one list answer: a brand's 20 connections, each near its own 2 MiB bound,
// still answer within the Workers RPC limit, measured with V8's own serializer (what RPC writes). Ways it could go wrong:
//  - the answer past 32 MiB once serialized (the whole list then fails, and every write with it);
//  - a connection past the room left out, so it looks empty, or cut without a word the model and the caller read;
//  - the measure trusting UTF-8, so a mostly-English list with one wide character weighs twice what was counted;
//  - a small brand, or the per-call check for one name, cut at all.
import { serialize } from 'node:v8'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { LIST_CUT_DESCRIPTION, type HubResult, type ToolInfo, type WriteToolInfo } from '../index/contract'
import type { ConnectionReadTool } from '../registry/registry'
import type { ConnectionGatewayDeps } from './gateway'
import { LIST_ROOM_BYTES, serializedCost } from './list-budget'
import { connectionReads, READ_TOOLS, type ReadSet } from './read'
import { listWriteToolsMethod, WRITE_TOOLS } from './write'

/** Workers RPC's limit on one serialized message (list-budget.ts header). */
const RPC_LIMIT = 32 * 1024 * 1024
const SNAPSHOT_BYTES = 2 * 1024 * 1024
const utf8 = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).byteLength

/** A description of 8000 characters: English, but for one arrow, so V8 writes it two bytes a character. */
const wide = (i: number) => `${`tool ${i} `.padEnd(7999, 'x')}→`

type Conn = { accountId: string; reads: ReadSet; writes: WriteToolInfo[] }

/** One connection whose tools come as near its 2 MiB bound as whole tools allow (or `count` tools of a few bytes). */
function conn(n: number, count?: number): Conn {
  const slug = `c${String(n).padStart(2, '0')}`
  const accountId = `mcp:${slug}`
  const reads: ReadSet = { accountId, trusted: false, tools: [] }
  const writes: WriteToolInfo[] = []
  let size = 2
  for (let i = 0; count === undefined || i < count; i++) {
    const description = count === undefined ? wide(i) : `tool ${i}`
    const inputSchema = { type: 'object', properties: { q: { type: 'string' } } }
    const read = { hubName: `${slug}_t${i}`, description, inputSchema }
    const write: WriteToolInfo = {
      accountId, name: `t${i}`, hubName: `${slug}_t${i}`, description, inputSchema, defHash: 'a'.repeat(64), generation: 1, policyRev: 1, trusted: false, mode: 'ask',
    }
    size += utf8(write) + 1
    if (count === undefined && size > SNAPSHOT_BYTES) break
    reads.tools.push(read)
    writes.push(write)
  }
  return { accountId, reads, writes }
}

function depsOf(conns: Conn[]): ConnectionGatewayDeps {
  const by = new Map(conns.map(c => [c.accountId, c]))
  return {
    index: () => ({ indexList: async () => ({ ok: true, value: conns.map(c => ({ accountId: c.accountId, slug: c.accountId.slice(4), generation: 1, addedAtMs: 0 })) }) }),
    object: () => ({
      connectionOp: async (accountId: string, op: string): Promise<HubResult<unknown>> => {
        const c = by.get(accountId)!
        return { ok: true, value: op === READ_TOOLS ? c.reads : op === WRITE_TOOLS ? c.writes : null }
      },
    }),
  } as unknown as ConnectionGatewayDeps
}

/** The ReadGateway's entry for a connection's read tool (registry.ts `connectionInfo`), as listTools answers it. */
const asToolInfo = (t: ConnectionReadTool): ToolInfo => ({ name: t.name, connector: t.accountId, description: t.description, inputSchema: t.inputSchema, source: t.accountId, trust: 'untrusted' })

let spy: MockInstance<typeof console.log>
beforeEach(() => {
  spy = vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => spy.mockRestore())
const cutLines = () => spy.mock.calls.map(c => JSON.parse(String(c[0])) as Record<string, unknown>).filter(l => l.code === 'connection_list_cut').map(l => l.accountId)

/** 19 connections near their bound, then a small one that still fits after the room ran out (built once: read only). */
let built: Conn[] | null = null
const brand = () => (built ??= [...Array.from({ length: 19 }, (_, n) => conn(n)), conn(19, 3)])

/** Every connection's tools are in the answer, by name; returns the account ids listed cut. */
function checkEveryConnection(conns: Conn[], listed: { name?: string; hubName?: string; accountId: string; description: string; inputSchema: Record<string, unknown> }[]): string[] {
  const cut: string[] = []
  for (const c of conns) {
    const mine = listed.filter(t => t.accountId === c.accountId)
    expect(mine.map(t => t.hubName ?? t.name)).toEqual(c.reads.tools.map(t => t.hubName))
    const whole = mine.every((t, i) => t.description === c.reads.tools[i]!.description)
    if (!whole) {
      expect(mine.every(t => t.description === LIST_CUT_DESCRIPTION && JSON.stringify(t.inputSchema) === '{"type":"object"}')).toBe(true)
      cut.push(c.accountId)
    }
  }
  return cut
}

describe('a brand\'s connections together stay within one RPC answer', () => {
  it('the brand built here would pass the limit whole: each connection near 2 MiB, 20 of them past 32 MiB once serialized', () => {
    const conns = brand()
    for (const c of conns.slice(0, 19)) expect(utf8(c.writes)).toBeGreaterThan(SNAPSHOT_BYTES - 16 * 1024)
    expect(serialize(conns.flatMap(c => c.writes)).byteLength).toBeGreaterThan(RPC_LIMIT)
  })

  it('the read list: under the limit as ToolInfo, every connection listed, the ones past the room cut in words and logged', async () => {
    const conns = brand()
    const listed = await connectionReads(depsOf(conns), undefined).list()
    expect(serialize({ ok: true, value: listed.map(asToolInfo) }).byteLength).toBeLessThan(RPC_LIMIT)
    const cut = checkEveryConnection(conns, listed)
    // Each near-bound connection costs about 4 MiB (its wide strings), so four fit whole; the small last one fits too.
    expect(cut).toEqual(conns.slice(4, 19).map(c => c.accountId))
    expect(cutLines()).toEqual(cut)
  })

  it('the write list: under the limit, every connection\'s writes there with their ids and mode, the cut ones in words', async () => {
    const conns = brand()
    const answer = await listWriteToolsMethod({ deps: depsOf(conns) })
    expect(answer.ok).toBe(true)
    if (!answer.ok) return
    expect(serialize(answer).byteLength).toBeLessThan(RPC_LIMIT)
    const cut = checkEveryConnection(conns, answer.value)
    expect(cut).toEqual(conns.slice(4, 19).map(c => c.accountId))
    // A cut write keeps everything a call is pinned to.
    const cutOne = answer.value.find(t => t.accountId === cut[0])!
    expect(cutOne).toMatchObject({ name: 't0', defHash: 'a'.repeat(64), generation: 1, policyRev: 1, mode: 'ask', trusted: false })
    expect(cutLines()).toEqual(cut)
  })

  it('a small brand is listed whole, and the per-call check for one name is never cut (the controls)', async () => {
    const small = [conn(0, 5), conn(1, 5)]
    expect(await connectionReads(depsOf(small), undefined).list()).toEqual(small.flatMap(c => c.reads.tools.map(t => ({ name: t.hubName, accountId: c.accountId, trusted: false, description: t.description, inputSchema: t.inputSchema }))))
    const big = brand()
    const one = await connectionReads(depsOf(big), undefined).list('c18_t0')
    expect(one).toMatchObject([{ name: 'c18_t0', description: wide(0) }])
    expect(cutLines()).toEqual([])
  })
})

describe('serializedCost is at least what V8 writes for the strings', () => {
  it.each([
    ['English', 'plain text '.repeat(1000)],
    ['Latin-1', 'café '.repeat(1000)],
    ['one wide character', `${'x'.repeat(5000)}→`],
    ['emoji', '🙂'.repeat(1000)],
  ])('%s', (_, text) => {
    const v = [{ description: text, inputSchema: { type: 'object' } }]
    expect(serializedCost(v)).toBeGreaterThanOrEqual(serialize(v).byteLength - 64)
  })

  it('the room is half the limit', () => {
    expect(LIST_ROOM_BYTES * 2).toBe(RPC_LIMIT)
  })
})
