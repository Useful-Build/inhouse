// The help desk a fix task reads (evals/morning-check/expected.ts FIX_TOOL_CASES), over the eval fixture store, checked by
// the rules' own oracle. Ways it can fail, written first: no rule finds the problem the task's card names, so the honest
// answer is that nothing matches; it finds another beside it; the findings move with the day of the run; or the fake
// doesn't answer the task's key.
import { describe, expect, it } from 'vitest'
import { META, MODERN_VERSION } from '../../test/upstreams/mcp/wire.ts'
import { BUILDERS, DAY, HOUR } from '../../test/upstreams/morning-check/tools/datasets.ts'
import type { ToolData } from '../../test/upstreams/morning-check/tools/datasets.ts'
import { toolFindings } from '../../test/upstreams/morning-check/tools/oracle.ts'
import { morningCheckToolUpstreams } from '../../test/upstreams/morning-check/tools/upstreams.ts'
import { checkDataset } from '../../test/upstreams/shopify/dataset.ts'
import { dataset } from '../../test/upstreams/shopify/recordings/fixture/dataset.ts'
import { FIX_TOOL_CASES, TOOL_ENDPOINTS, toolKeyOf } from './expected.ts'

const NOW = Date.parse('2026-12-22T15:00:00Z')
const store = checkDataset(dataset)
const deskAt = (now: number) => BUILDERS.gorgiasBadBatch!.build(now) as ToolData['gorgias']

describe('the bad batch', () => {
  it.each([0, -90 * DAY, 5 * HOUR, 400 * DAY])('is the one product of the fixture store with 10 or more tickets on one defect, and nothing else holds, %i ms on', shift => {
    const now = NOW + shift
    const found = toolFindings({ gorgias: deskAt(now) }, store, now)
    expect(found.map(f => f.key).sort()).toEqual(['defect-batch-cluster', 'defect-ticket-cluster'])
    expect(found.find(f => f.key === 'defect-batch-cluster')).toMatchObject({ sev: 'red', headline: 12, sources: expect.arrayContaining(['Lite Gaiters']) })
  })
  it("is answered at the desk's own address under the task's key", async () => {
    const { id } = FIX_TOOL_CASES[0]
    const ups = morningCheckToolUpstreams(() => NOW)
    const res = await ups[new URL(TOOL_ENDPOINTS.gorgias).host]!(new Request(TOOL_ENDPOINTS.gorgias, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'X-Api-Key': toolKeyOf(id, 'gorgias'),
        'MCP-Protocol-Version': MODERN_VERSION, 'Mcp-Method': 'tools/call', 'Mcp-Name': 'search_tickets',
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'search_tickets', arguments: { query: 'seam' }, _meta: { [META.protocolVersion]: MODERN_VERSION, [META.clientCapabilities]: {} } },
      }),
    }))
    expect(res.status).toBe(200)
    const answer = await res.text()
    expect(answer).toContain('"result"')
    expect(answer).toContain('Lite Gaiters')
  })
})
