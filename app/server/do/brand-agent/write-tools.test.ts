// The hub's write tools as the `actions` route reads them (write-tools.ts): the answer's bound, and a connection the hub
// listed cut (past the room one answer keeps for every connection) read with its pins and the hub's words.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { CONNECTION_CAPS, LIST_CUT_DESCRIPTION } from '../../../hub/index/contract.ts'
import { copiedConnection } from '../../outbox/test-support.ts'
import { listedWrites } from '../../egress/listed-writes.ts'
import { WRITE_TOOLS_ANSWER_MAX, hubWriteTools } from './write-tools.ts'

const tool = (c: number, i: number) => ({
  accountId: `mcp:c${c}`, name: `t${i}`, hubName: `c${c}_t${i}`, description: '', inputSchema: { type: 'object' }, defHash: 'b'.repeat(64),
  generation: 1, policyRev: 1, trusted: false, mode: 'ask' as const,
})
const read = (value: unknown[], logs: Record<string, unknown>[] = [], partial = false) => hubWriteTools({
  connect: { listWriteTools: async () => ({ ok: true as const, value, ...(partial ? { partial: true } : {}) }) as never }, db: env.DB, requestId: 'req_test', log: e => logs.push(e), actingMemberId: null,
})

describe("the hub's write tools, read whole", () => {
  it('every tool a brand can hold is read (each connection at its cap); one more is unreadable and answers none', async () => {
    expect(WRITE_TOOLS_ANSWER_MAX).toBe(CONNECTION_CAPS.perBrand * CONNECTION_CAPS.snapshotTools)
    await copiedConnection(env.DB, null)
    const full = Array.from({ length: CONNECTION_CAPS.perBrand }, (_, c) => Array.from({ length: CONNECTION_CAPS.snapshotTools }, (_, i) => tool(c, i))).flat()
    const answer = await read(full)
    expect(answer.connections).toHaveLength(CONNECTION_CAPS.perBrand)
    expect(answer).not.toHaveProperty('partial')
    expect(answer.connections.every(c => c.writeTools.length === CONNECTION_CAPS.snapshotTools)).toBe(true)
    const logs: Record<string, unknown>[] = []
    expect(await read([...full, tool(0, CONNECTION_CAPS.snapshotTools)], logs)).toEqual({ connections: [], partial: true })
    expect(logs).toEqual([{ event: 'actions_write_tools_unreadable', why: 'malformed' }])
  })

  it('a connection the hub listed cut is read with every tool and its pins, and listed to the model with the hub\'s words', async () => {
    await copiedConnection(env.DB, null)
    const whole = tool(0, 0)
    const cut = { ...tool(1, 0), description: LIST_CUT_DESCRIPTION, inputSchema: { type: 'object' } }
    const { connections: answer } = await read([whole, cut])
    expect(answer.map(c => c.accountId)).toEqual(['mcp:c0', 'mcp:c1'])
    expect(answer[1]!.writeTools).toEqual([{ name: 't0', mode: 'ask', hubName: 'c1_t0', defHash: 'b'.repeat(64), description: LIST_CUT_DESCRIPTION, inputSchema: { type: 'object' } }])
    const listed = listedWrites(answer).tools.find(t => t.name === 'c1_t0')!
    // Our words, so not quoted as the server's.
    expect(listed.description.endsWith(` ${LIST_CUT_DESCRIPTION}`)).toBe(true)
    expect(listed.description).not.toContain(JSON.stringify(LIST_CUT_DESCRIPTION))
    expect(listed.inputSchema).toEqual({ type: 'object' })
  })

  it("the hub's word that its list is short of a connection is carried, with the tools it did read", async () => {
    await copiedConnection(env.DB, null)
    const answer = await read([tool(0, 0)], [], true)
    expect(answer.partial).toBe(true)
    expect(answer.connections.map(c => c.accountId)).toEqual(['mcp:c0'])
    expect(await read([], [], true)).toEqual({ connections: [], partial: true })
  })

  it('a tool that moves real money is read as one, and a field a newer hub adds leaves the whole list readable', async () => {
    await copiedConnection(env.DB, null)
    const { connections } = await read([
      { ...tool(0, 0), spends: { makes: 'other', money: true } }, { ...tool(0, 1), spends: { makes: 'other', money: true, laterField: 1 } }, { ...tool(0, 2), spends: { makes: 'other', maybe: true }, bulk: true, uncounted: true },
    ])
    expect(connections[0]!.writeTools.map(t => t.spends)).toEqual([{ makes: 'other', money: true }, { makes: 'other', money: true }, { makes: 'other', maybe: true }])
    expect(connections[0]!.writeTools.map(t => [t.bulk, t.uncounted])).toEqual([[undefined, undefined], [undefined, undefined], [true, true]])
  })

  it('a tool that only reads is carried as one; a hub from before the mark says nothing, and neither does this', async () => {
    await copiedConnection(env.DB, null)
    const { connections } = await read([{ ...tool(0, 0), reads: true }, tool(0, 1)])
    expect(connections[0]!.writeTools.map(t => ['reads' in t, t.reads])).toEqual([[true, true], [false, undefined]])
  })
})
