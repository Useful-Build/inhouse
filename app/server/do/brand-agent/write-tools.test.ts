// The hub's write tools as the `actions` route reads them (write-tools.ts): the answer's bound.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { CONNECTION_CAPS } from '../../../hub/index/contract.ts'
import { copiedConnection } from '../../outbox/test-support.ts'
import { WRITE_TOOLS_ANSWER_MAX, hubWriteTools } from './write-tools.ts'

const tool = (c: number, i: number) => ({
  accountId: `mcp:c${c}`, name: `t${i}`, hubName: `c${c}_t${i}`, description: '', inputSchema: { type: 'object' }, defHash: 'b'.repeat(64),
  generation: 1, policyRev: 1, trusted: false, mode: 'ask' as const,
})
const read = (value: unknown[], logs: Record<string, unknown>[] = []) => hubWriteTools({
  connect: { listWriteTools: async () => ({ ok: true as const, value }) as never }, db: env.DB, requestId: 'req_test', log: e => logs.push(e), actingMemberId: null,
})

describe("the hub's write tools, read whole", () => {
  it('every tool a brand can hold is read (each connection at its cap); one more is unreadable and answers none', async () => {
    expect(WRITE_TOOLS_ANSWER_MAX).toBe(CONNECTION_CAPS.perBrand * CONNECTION_CAPS.snapshotTools)
    await copiedConnection(env.DB, null)
    const full = Array.from({ length: CONNECTION_CAPS.perBrand }, (_, c) => Array.from({ length: CONNECTION_CAPS.snapshotTools }, (_, i) => tool(c, i))).flat()
    const answer = await read(full)
    expect(answer).toHaveLength(CONNECTION_CAPS.perBrand)
    expect(answer.every(c => c.writeTools.length === CONNECTION_CAPS.snapshotTools)).toBe(true)
    const logs: Record<string, unknown>[] = []
    expect(await read([...full, tool(0, CONNECTION_CAPS.snapshotTools)], logs)).toEqual([])
    expect(logs).toEqual([{ event: 'actions_write_tools_unreadable', why: 'malformed' }])
  })
})
