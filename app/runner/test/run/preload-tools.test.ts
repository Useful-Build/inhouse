// The model's tool list with and without the `anthropic/alwaysLoad` mark on the hub's search tools, with the real SDK and
// CLI against the scripted model (no real model call). Ways it could fail, written first:
// - a marked tool still comes to the model only after a ToolSearch (the mark isn't read from the hub's `tools/list`), so
//   preloading saves no model call;
// - an unmarked tool is listed anyway (the CLI's default moved), so the control proves nothing and every prompt carries
//   every tool;
// - the tool list differs between the turns of one conversation (a moving head breaks the prompt cache), or a marked tool
//   can't be called (the CLI's list and the server's disagree).
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createScriptedModel, type MessagesRequest } from '../../../test/scripted-model/index.ts'
import { printed, serve, tempDirs } from './support/cli-harness.ts'

const session = fileURLToPath(new URL('./fixtures/preload-session.ts', import.meta.url))
const TOOL = 'mcp__apps__orders_search'
const schema = { type: 'object', properties: { query: { type: 'string', description: 'Words to search for.' }, first: { type: 'integer' } } }
const entry = (name: string, preload: boolean) => ({
  name, description: `Reads from the shop. ${name}.`, inputSchema: schema, annotations: { readOnlyHint: true },
  ...(preload ? { _meta: { 'anthropic/alwaysLoad': true } } : {}),
})

const temp = tempDirs()


/** One run: the apps server lists `orders_search` (marked or not) and `order_get` (never marked); the model calls the search, then answers. */
async function run(preload: boolean) {
  const mcp = await serve(async (req) => {
    if (req.method !== 'POST') return new Response(null, { status: 405 })
    const m = (await req.json()) as { id?: number; method: string }
    if (m.id === undefined) return new Response(null, { status: 202 })
    const ok = (result: unknown) => Response.json({ jsonrpc: '2.0', id: m.id, result })
    if (m.method === 'initialize') return ok({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'apps', version: '1' } })
    if (m.method === 'tools/list') return ok({ tools: [entry('orders_search', preload), entry('order_get', false)] })
    if (m.method === 'tools/call') return ok({ content: [{ type: 'text', text: '2 orders' }] })
    return ok({})
  })
  const model = createScriptedModel({
    reads: { turns: [{ content: [{ type: 'tool_use', id: 'toolu_preload_read', name: TOOL, input: { query: 'late' } }] }, { content: [{ type: 'text', text: 'Two orders.' }] }] },
  })
  const asked: MessagesRequest[] = []
  const m = await serve(async (req) => {
    const body = (await req.clone().json()) as MessagesRequest
    // The turns of the conversation: the requests that carry the tool list (a title or summary request carries none).
    if (Array.isArray(body.tools) && body.tools.length > 0) asked.push(body)
    return model.handle(req, 'reads')
  })
  try {
    const child = spawn(process.execPath, [session], {
      cwd: temp('preload-work-'),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH!, HOME: temp('preload-home-'), CLAUDE_CONFIG_DIR: temp('preload-cfg-'), ANTHROPIC_BASE_URL: `${m.url}/model`,
        ANTHROPIC_API_KEY: 'scripted-model-takes-no-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
        DISABLE_AUTOUPDATER: '1', PROMPT: 'any late orders?', WORK_DIR: temp('preload-work-'), MCP_URL: `${mcp.url}/mcp/`,
      },
    })
    const out = await printed(child)
    return { asked, model, result: JSON.parse(out.trim().split('\n').at(-1)!) as { result: string } }
  } finally {
    mcp.close()
    m.close()
  }
}
const names = (r: MessagesRequest) => (r.tools ?? []).map((t) => t.name)

describe('the hub search tool marked always-load, the real CLI', () => {
  it('is in the model request from the first turn, so no tool search comes before the call; the unmarked tool stays out', async () => {
    const r = await run(true)
    expect(r.model.misses).toEqual([])
    expect(r.result.result).toBe('Two orders.')
    expect(r.asked.length).toBeGreaterThanOrEqual(2)
    expect(names(r.asked[0]!)).toContain(TOOL)
    expect(names(r.asked[0]!)).not.toContain('mcp__apps__order_get')
    // The tool list is the same on every turn of the conversation, so the prompt cache's head holds.
    for (const q of r.asked) expect(JSON.stringify(q.tools)).toBe(JSON.stringify(r.asked[0]!.tools))
  }, 120_000)

  it('the control, no mark: the search tool is left out of the first request, as before', async () => {
    const r = await run(false)
    expect(names(r.asked[0]!)).not.toContain(TOOL)
    expect(names(r.asked[0]!)).toContain('ToolSearch')
  }, 120_000)
})
