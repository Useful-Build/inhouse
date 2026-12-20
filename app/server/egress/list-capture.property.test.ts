// For any answer that isn't a `tools/call` result, the capture step answers the body unchanged or a valid answer of
// the same method (a `tools/list` result keeping exactly the parts that were captured, or a JSON-RPC error with the
// same id), never a tool-error shape, whatever the capture says (stored, or too many tokens). Over the `/hub/` route
// (the hub's real answers to `initialize`, `ping`, `tools/list` and unknown methods, from random tools of random
// connections) and the `/mcp/` route (any method, any JSON result), which `/actions/` shares the capture step with.
import { fc } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import type { CallerScope, ToolInfo } from '../../hub/index/contract.ts'
import { listedTool, type ReadGatewayLike } from './hub.ts'
import { handleEgress, type EgressOptions } from './index.ts'
import { TaintOverflowError, type TaintSource } from './taint.ts'
import { egressRequest, harness } from './testing/harness.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import { PARTIAL_LIST_META } from '../../shared/list-cut.ts'

const RUNS = runs('default')

const ACCOUNTS = ['mcp:notes', 'mcp:desk', 'mcp:crm'] as const
const toolArb = fc.record({
  name: fc.stringMatching(/^[a-z][a-z_]{0,11}$/),
  description: fc.string({ maxLength: 40 }),
  source: fc.constantFrom<string | undefined>('shopify:store', undefined, ...ACCOUNTS),
  trust: fc.constantFrom<string | undefined>('own', 'trusted', 'untrusted', undefined),
}).map(t => ({ ...t, connector: t.source ?? 'shopify', inputSchema: { type: 'object' } }) as ToolInfo)

/** Which captures overflow: by the part's account (null: brand-wide), or every `/mcp/` capture. */
type Overflow = { parts: (string | null)[]; mcp: boolean }
const overflowArb = fc.record({ parts: fc.subarray<string | null>([null, ...ACCOUNTS]), mcp: fc.boolean() })
const capturing = (o: Overflow): EgressOptions => ({
  captureTaint: async (_body: string, source: TaintSource) => {
    const overflows = source.route === 'hub' ? o.parts.includes(source.accountId ?? null) : o.mcp
    if (overflows) throw new TaintOverflowError()
  },
})
/** The account a hub list entry's part is captured under (the hub route's own rule: a connection's, unless own). */
const partOf = (t: ToolInfo): string | null => (t.trust !== 'own' && t.source?.startsWith('mcp:') ? t.source : null)

const isToolError = (body: unknown): boolean => {
  const result = (body as { result?: { isError?: unknown; content?: unknown } }).result
  return result !== undefined && (result.isError !== undefined || result.content !== undefined)
}

describe('a non-call answer keeps its method\'s shape through the capture', () => {
  it('/hub/: initialize unchanged, ping and unknown methods unchanged or a JSON-RPC error; tools/list keeps exactly the captured parts', async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(toolArb, { maxLength: 6 }), overflowArb, fc.constantFrom('initialize', 'ping', 'tools/list', 'resources/list', 'other'), fc.integer({ min: 1, max: 1e6 }),
      async (tools, overflow, method, id) => {
        const hub: ReadGatewayLike = { listTools: async (_s: CallerScope) => ({ ok: true, value: tools }), callTool: async () => ({ ok: true, value: { data: null } }) }
        const h = await harness()
        const body = { jsonrpc: '2.0', id, method, ...(method === 'initialize' ? { params: { protocolVersion: '2025-11-25' } } : {}) }
        const plain = await handleEgress(egressRequest('/hub/', { body, headers: { 'content-type': 'application/json' } }), { ...h.deps, hub: { hub, now: () => 0, requestId: () => 'r', log: () => undefined } }, { captureTaint: async () => undefined })
        const res = await handleEgress(egressRequest('/hub/', { body, headers: { 'content-type': 'application/json' } }), { ...h.deps, hub: { hub, now: () => 0, requestId: () => 'r', log: () => undefined } }, capturing(overflow))
        const text = await res.text()
        const answer = JSON.parse(text) as { id: unknown; result?: { tools?: unknown[] } }
        expect(res.status).toBe(200)
        expect(isToolError(answer)).toBe(false)
        if (method !== 'tools/list') {
          // initialize is never captured; ping's and an unknown method's answers are, and too many tokens is an error.
          const before = await plain.text()
          if (method === 'initialize' || text === before) expect(text).toBe(before)
          else expect(answer).toEqual({ jsonrpc: '2.0', id, error: { code: -32603, message: expect.any(String) } })
          return
        }
        const kept = tools.filter(t => !overflow.parts.includes(partOf(t))).map(t => listedTool({ ...t, trust: t.trust === 'own' || t.trust === 'trusted' ? t.trust : 'untrusted' }))
        // A list missing a part is marked short, so the runner keeps no stamp shortcut on it.
        expect(answer).toEqual({ jsonrpc: '2.0', id, result: { tools: kept, ...(kept.length < tools.length ? { _meta: { [PARTIAL_LIST_META]: true } } : {}) } })
        if (kept.length === tools.length) expect(text).toBe(await plain.text())
      },
    ), { numRuns: RUNS })
  })

  it('/mcp/: any method but tools/call, any JSON result: unchanged, an empty list for tools/list, or a JSON-RPC error', async () => {
    await fc.assert(fc.asyncProperty(
      fc.constantFrom('initialize', 'tools/list', 'ping', 'prompts/list', 'resources/read', 'x'), fc.jsonValue(), fc.boolean(), fc.integer({ min: 1, max: 1e6 }),
      async (method, result, mcp, id) => {
        const original = JSON.stringify({ jsonrpc: '2.0', id, result })
        const h = await harness({ mcp: async () => new Response(original, { headers: { 'content-type': 'application/json' } }) })
        const res = await handleEgress(egressRequest('/mcp/', { body: { jsonrpc: '2.0', id, method }, headers: { 'content-type': 'application/json' } }), h.deps, capturing({ parts: [], mcp }))
        const text = await res.text()
        expect(res.status).toBe(200)
        if (!mcp) {
          expect(text).toBe(original)
          return
        }
        const answer = JSON.parse(text) as Record<string, unknown>
        expect(isToolError(answer)).toBe(false)
        expect(answer).toEqual(method === 'tools/list'
          ? { jsonrpc: '2.0', id, result: { tools: [] } }
          : { jsonrpc: '2.0', id, error: { code: -32603, message: expect.any(String) } })
      },
    ), { numRuns: RUNS })
  })

  it('the control: a tools/call result too big to capture is still the tool error it was', async () => {
    const h = await harness({ mcp: async () => Response.json({ jsonrpc: '2.0', id: 9, result: { content: [{ type: 'text', text: 'x' }] } }) })
    const res = await handleEgress(egressRequest('/mcp/', { body: { jsonrpc: '2.0', id: 9, method: 'tools/call' }, headers: { 'content-type': 'application/json' } }), h.deps, capturing({ parts: [], mcp: true }))
    expect(isToolError(await res.json())).toBe(true)
  })
})
