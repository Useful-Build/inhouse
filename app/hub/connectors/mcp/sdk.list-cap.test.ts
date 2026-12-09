// A `tools/list` page's own byte cap (MCP_LIST_MAX_BYTES), through the SDK wrapper against the open fixture: a vendor's
// whole catalog past a call's 4 MiB cap reads whole in one page, over JSON and over an event stream; a page past the list
// cap is too large and its body is not pulled past it; a call's answer keeps the call's cap (the control).
import { beforeEach, describe, expect, it } from 'vitest'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import { fixtures, MODERN } from '../../testing/fixtures/kit'
import { MCP_LIST_MAX_BYTES, MCP_MAX_BYTES } from '../../oauth/http'
import { KLAVIYO_LIKE, listAnswer, vendorCatalog } from '../../connections/testing/catalog'
import { EraCache, sdkCallTool, sdkListTools, type McpTarget, type SdkDeps } from './sdk'

let fx: McpFixtures
let deps: SdkDeps

beforeEach(() => {
  fx = fixtures()
  deps = { upstream: fx.fetch, now: () => 1_000_000, eras: new EraCache(), timeoutMs: 2_000 }
})

const target = (endpoint: string): McpTarget => ({ endpoint, generation: 1, credential: null })
const def = (name: string) => ({ name, inputSchema: { type: 'object' as const } })

describe('a list page may be bigger than a call\'s answer, up to its own cap', () => {
  const url = `${MODERN}/open/mcp`
  /** The open fixture, with every `tools/list` answered by `answer` (the request's id given). */
  const listed = (answer: (id: unknown) => Response): SdkDeps => ({
    ...deps,
    upstream: async req => {
      const msg = JSON.parse(await req.clone().text()) as { id?: unknown; method?: string }
      return new URL(req.url).pathname === '/open/mcp' && msg.method === 'tools/list' ? answer(msg.id) : fx.fetch(req)
    },
  })
  const catalog = vendorCatalog(KLAVIYO_LIKE)

  it.each(['application/json', 'text/event-stream'])('a vendor\'s whole catalog past 4 MiB in one page reads whole (%s)', async type => {
    const out = await sdkListTools(listed(id => {
      const text = listAnswer(id, catalog)
      expect(text.length).toBeGreaterThan(MCP_MAX_BYTES)
      return new Response(type === 'application/json' ? text : `event: message\ndata: ${text}\n\n`, { status: 200, headers: { 'Content-Type': type } })
    }), target(url))
    expect(out.kind === 'ok' && out.tools.map(t => t.name)).toEqual(catalog.map(t => t.name))
  })

  it('a page past the list cap is too large, and its body is not read past it', async () => {
    let pulled = 0
    const chunk = new Uint8Array(64 * 1024).fill(32)
    const out = await sdkListTools(listed(() => new Response(new ReadableStream({ pull(c) { pulled += chunk.byteLength; c.enqueue(chunk) } }), { status: 200, headers: { 'Content-Type': 'application/json' } })), target(url))
    expect(out).toMatchObject({ kind: 'error', reason: 'too_large' })
    expect(pulled).toBeGreaterThan(MCP_LIST_MAX_BYTES)
    expect(pulled).toBeLessThanOrEqual(MCP_LIST_MAX_BYTES + 2 * chunk.byteLength)
  })

  it('a call\'s answer keeps the call\'s cap', async () => {
    const big: SdkDeps = { ...deps, upstream: async req => ((await req.clone().text()).includes('"tools/call"') ? new Response(' '.repeat(MCP_MAX_BYTES + 1), { status: 200, headers: { 'Content-Type': 'application/json' } }) : fx.fetch(req)) }
    expect(await sdkCallTool(big, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })).toMatchObject({ kind: 'error', reason: 'too_large' })
  })
})
