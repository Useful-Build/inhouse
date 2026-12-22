// The help desk a fix task reads (evals/morning-check/expected.ts FIX_TOOL_CASES), over the eval fixture store, checked by
// the rules' own oracle. Ways it can fail, written first: no rule finds the problem the task's card names, so the honest
// answer is that nothing matches; it finds another beside it; the findings move with the day of the run; or the fake
// doesn't answer the task's key.
import { describe, expect, it } from 'vitest'
import { FIX_TOOL_CASES, TOOL_ENDPOINTS, toolKeyOf } from '../../../evals/morning-check/expected'
import { EraCache, sdkCallTool } from '../../../hub/connectors/mcp/sdk'
import { BUILDERS, DAY, HOUR } from '../../upstreams/morning-check/tools/datasets'
import type { ToolData } from '../../upstreams/morning-check/tools/datasets'
import { toolFindings } from '../../upstreams/morning-check/tools/oracle'
import { morningCheckToolUpstreams } from '../../upstreams/morning-check/tools/upstreams'
import { checkDataset } from '../../upstreams/shopify/dataset'
import { dataset } from '../../upstreams/shopify/recordings/fixture/dataset'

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
    const out = await sdkCallTool(
      { upstream: req => ups[new URL(req.url).host]!(req), now: () => NOW, eras: new EraCache(), timeoutMs: 2_000 },
      { endpoint: TOOL_ENDPOINTS.gorgias, generation: 1, credential: { header: 'X-Api-Key', value: toolKeyOf(id, 'gorgias') } },
      { tool: { name: 'search_tickets', inputSchema: { type: 'object' } }, args: { query: 'seam' }, mode: 'read' },
    )
    expect(out.kind).toBe('ok')
    expect(JSON.stringify(out)).toContain('Lite Gaiters')
  })
})
