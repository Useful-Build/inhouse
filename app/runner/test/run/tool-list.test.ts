// The pinned CLI's list of connected tools, as the egress moves it into the top-level `system` (server/egress/tool-list.ts),
// with the real SDK and CLI against the scripted model (no real model call). A CLI bump that words, places or splits the
// announcement another way fails here, instead of quietly ending the saving. Ways it could fail, written first:
// - the first call's announcement isn't found, or a name in it is refused, so nothing moves;
// - a later call of the chat no longer begins with the call before it, once moved (the API would refuse it);
// - the CLI fills the marker the moved list needs.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, expect, it } from 'vitest'
import { moveToolList } from '../../../server/egress/tool-list.ts'
import { createScriptedModel } from '../../../test/scripted-model/index.ts'
import { PROMPT_CACHE_ENV } from '../../src/session/env.ts'

const session = fileURLToPath(new URL('./fixtures/preload-session.ts', import.meta.url))
const TOOL = 'mcp__apps__orders_search'
const entry = (name: string, loaded: boolean) => ({
  name, description: 'Reads from the shop.', inputSchema: { type: 'object', properties: { query: { type: 'string' } } }, annotations: { readOnlyHint: true },
  ...(loaded ? { _meta: { 'anthropic/alwaysLoad': true } } : {}),
})
const DEFERRED = Array.from({ length: 30 }, (_, i) => `acme_get_thing_${i}`)

const tmp: string[] = []
afterAll(() => {
  for (const d of tmp) rmSync(d, { recursive: true, force: true })
})
const temp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  tmp.push(d)
  return d
}
async function serve(handle: (req: Request) => Promise<Response>): Promise<{ url: string; close: () => void }> {
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const r = await handle(new Request(`http://local${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === 'GET' ? undefined : Buffer.concat(chunks) }))
    res.writeHead(r.status, Object.fromEntries(r.headers))
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => { server.closeAllConnections(); server.close() } }
}

type Text = { type: string; text: string; cache_control?: unknown }
type Body = { system: Text[]; messages: { role: string; content: string | Text[] }[]; tools?: unknown[] }
/** What the API holds a chat to: the text and blocks in order, without the markers. */
const prompt = (b: Body) => [...b.system.map((s) => s.text), ...b.messages.map((m) => JSON.stringify({ ...m, content: typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content }, (k, v: unknown) => (k === 'cache_control' ? undefined : v)))]

it('the first call announces the tools as the egress expects, and the chat keeps one beginning once they move', async () => {
  const mcp = await serve(async (req) => {
    if (req.method !== 'POST') return new Response(null, { status: 405 })
    const m = (await req.json()) as { id?: number; method: string }
    if (m.id === undefined) return new Response(null, { status: 202 })
    const ok = (result: unknown) => Response.json({ jsonrpc: '2.0', id: m.id, result })
    if (m.method === 'initialize') return ok({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'apps', version: '1' } })
    if (m.method === 'tools/list') return ok({ tools: [entry('orders_search', true), ...DEFERRED.map((n) => entry(n, false))] })
    if (m.method === 'tools/call') return ok({ content: [{ type: 'text', text: '2 orders' }] })
    return ok({})
  })
  const model = createScriptedModel({
    list: { turns: [{ content: [{ type: 'tool_use', id: 'toolu_list_read', name: TOOL, input: { query: 'late' } }] }, { content: [{ type: 'text', text: 'Two orders.' }] }] },
  })
  const asked: Body[] = []
  const upstream = await serve(async (req) => {
    const body = (await req.clone().json()) as Body
    if ((body.tools ?? []).length > 0) asked.push(body)
    return model.handle(req, 'list')
  })
  try {
    const child = spawn(process.execPath, [session], {
      cwd: temp('tool-list-work-'), stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        PATH: process.env.PATH!, HOME: temp('tool-list-home-'), CLAUDE_CONFIG_DIR: temp('tool-list-cfg-'), ANTHROPIC_BASE_URL: `${upstream.url}/model`,
        ANTHROPIC_API_KEY: 'scripted-model-takes-no-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
        DISABLE_AUTOUPDATER: '1', PROMPT: 'any late orders?', WORK_DIR: temp('tool-list-work-'), MCP_URL: `${mcp.url}/mcp/`, ...PROMPT_CACHE_ENV,
      },
    })
    let err = ''
    child.stderr!.on('data', (d: Buffer) => (err += d.toString('utf8')))
    await new Promise<void>((r) => child.on('close', () => r()))
    expect(model.misses, err.slice(-2000)).toEqual([])
    expect(asked).toHaveLength(2)
    const sent = asked.map((b) => moveToolList(b))
    // On a CLI bump: read what the CLI writes now, then change tool-list.ts and its captured requests with it.
    for (const s of sent) expect({ moved: s.moved, marked: s.moved && s.marked, why: s.moved ? null : s.why }).toEqual({ moved: true, marked: true, why: null })
    const [first, second] = sent.map((s) => s.body as Body)
    const list = first!.system.at(-1)!
    expect(list.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' })
    expect(list.text.split('\n').filter((n) => n.startsWith('mcp__')).sort()).toEqual(DEFERRED.map((n) => `mcp__apps__${n}`).sort())
    expect(JSON.stringify(first!.messages)).not.toContain('mcp__apps__acme_get_thing_1')
    expect(prompt(second!).slice(0, prompt(first!).length)).toEqual(prompt(first!))
  } finally {
    mcp.close()
    upstream.close()
  }
}, 120_000)
