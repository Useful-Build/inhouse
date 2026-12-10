// The run's tools check (src/session/kept-input.ts `serversDown`) with the real SDK and CLI: a stub `inhouse` and `apps` server
// and a stub model on loopback, no real model call. Ways it could fail, written first:
// - the pinned CLI starts the turn while `apps` is down (its startup wait ends on the failed connect), so the model is
//   asked without the store's tools and the run ends as if it had answered;
// - the check reads the servers before the CLI's startup wait is over, or reads a status shape it doesn't report;
// - a server down only at startup isn't brought back by the one reconnect, so a blip fails the run;
// - the CLI touches the store before the prompt goes in, so the root's `released` says the query ran and the Worker
//   ends the turn instead of placing it once more;
// - a hub that answers the connect but can't list its tools (the egress's `initialize` reads the list for this) lets the
//   turn go on with no store tools, or a brand with nothing connected (an empty list) can't run at all.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { afterAll, describe, expect, it } from 'vitest'
import { runSession, type QueryFn } from '../../src/session/core.ts'
import { runStart } from './support/root-client.ts'
import { PROXY_URL, fakeEgress } from './support/fake-egress.ts'
import { testQueryGuards } from './support/test-seams.ts'

const dirs: string[] = []
const servers: http.Server[] = []
afterAll(() => {
  for (const s of servers) s.close()
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'runner-mcp-check-'))
  dirs.push(d)
  return d
}

/**
 * How the stub `/hub/` behaves. `http-down`: 503 to everything (the route unreachable); `http-down-once`: 503 to the first
 * connect only; `list-fails`: as the egress answers when the hub can't list its tools (`initialize` and `tools/list`
 * both a JSON-RPC error, server/egress/hub.ts); `list-fails-after-connect`: `initialize` answered without the hub and
 * only `tools/list` failing (the egress before it read the list at connect); `empty`: a brand with nothing connected.
 */
type Hub = 'up' | 'http-down' | 'http-down-once' | 'list-fails' | 'list-fails-after-connect' | 'empty'

/** The proxy's two MCP routes as JSON over streamable HTTP, and the model route (it records each request's tools). */
async function stubProxy(hubIs: Hub): Promise<{ url: string; modelTools: string[][] }> {
  let hubConnects = 0
  const modelTools: string[][] = []
  const server = http.createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const path = new URL(req.url ?? '/', 'http://stub').pathname
      const m = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id?: unknown; method?: string; params?: { protocolVersion?: string }; tools?: { name: string }[] }) : {}
      if (path.startsWith('/model/')) {
        modelTools.push((m.tools ?? []).map((t) => t.name))
        return res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'stub model' } }))
      }
      const hub = path === '/hub/'
      if (hub && m.method === 'initialize') hubConnects++
      if (hub && (hubIs === 'http-down' || (hubIs === 'http-down-once' && hubConnects === 1))) return res.writeHead(503).end('down')
      if (req.method !== 'POST') return res.writeHead(405).end()
      if (m.id === undefined) return res.writeHead(202).end()
      const answer = (body: Record<string, unknown>) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...body }))
      const listFails = hub && (hubIs === 'list-fails' ? m.method === 'initialize' || m.method === 'tools/list' : hubIs === 'list-fails-after-connect' && m.method === 'tools/list')
      if (listFails) return answer({ error: { code: -32603, message: 'hub: internal' } })
      if (m.method === 'initialize') return answer({ result: { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: hub ? 'apps-stub' : 'inhouse-stub', version: '0' } } })
      if (m.method === 'tools/list') {
        const tools = hub ? (hubIs === 'empty' ? [] : ['shopify_orders']) : ['memory_search']
        return answer({ result: { tools: tools.map((name) => ({ name, description: 'stub', inputSchema: { type: 'object', properties: {} } })) } })
      }
      if (m.method === 'ping') return answer({ result: {} })
      answer({ error: { code: -32601, message: 'no such method' } })
    })()
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, modelTools }
}

async function run(hubIs: Hub) {
  const proxy = await stubProxy(hubIs)
  const home = temp()
  const sent: { type: string; event?: { type: string; reason?: string; message?: string; timing?: unknown } }[] = []
  let deliver: (m: unknown) => void = () => {}
  const done = runSession({
    channel: { send: (m) => void sent.push(m as (typeof sent)[number]), onMessage: (h) => (deliver = (v) => h({ ok: true, value: v })) },
    query: query as unknown as QueryFn,
    guards: testQueryGuards,
    cwd: temp(),
    // As sessionEnv() sets them for the CLI: the servers and the model through the proxy, the blocking MCP startup.
    env: {
      PATH: process.env.PATH, HOME: home, INHOUSE_PROXY_URL: proxy.url, ANTHROPIC_BASE_URL: `${proxy.url}/model`, ANTHROPIC_API_KEY: 'stub',
      MCP_CONNECTION_NONBLOCKING: '0', MCP_CONNECT_TIMEOUT_MS: '15000', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
    },
    io: { fetch: fakeEgress().fetch, proxyUrl: PROXY_URL },
    log: () => {},
  })
  const { runToken: _, ...config } = runStart({ prompt: 'Check the store.' })
  deliver({ type: 'run', config })
  await done
  const events = sent.filter((m) => m.type === 'event').map((m) => m.event!)
  const modelTools = proxy.modelTools
  // The terminal's timing (clock readings) is left out: its own tests check it.
  const { timing: _timing, ...terminal } = events.at(-1)!
  return { events, terminal, modelRequests: modelTools.length, appsToolsSent: modelTools.some((ts) => ts.some((t) => t.startsWith('mcp__apps__'))), queryStarted: sent.some((m) => m.type === 'query_started') }
}

describe('the tools check, with the real CLI', () => {
  const cantStart = (servers: string) => ({ type: 'failed', reason: 'session_crashed', message: `the run's tools didn't connect: ${servers}` })

  it.each([
    ['unreachable (503 to everything)', 'http-down'],
    ["up but its hub can't list its tools", 'list-fails'],
  ] as const)('apps %s: the model is never asked, the store never touched, and the session could not start the turn', async (_, hubIs) => {
    const r = await run(hubIs)
    expect(r.modelRequests).toBe(0)
    expect(r.events.filter((e) => e.type === 'sdk')).toEqual([])
    // No store call: the root's `released` says the query never ran, which the Worker's once-more placement needs.
    expect(r.queryStarted).toBe(false)
    expect(r.terminal).toEqual(cantStart('apps (failed)'))
  }, 60_000)

  it.each([
    ['apps down only at its first connect: its reconnect brings it back', 'http-down-once', true],
    ['both servers up', 'up', true],
    ['apps up with nothing connected (no tools)', 'empty', false],
  ] as const)('%s, and the turn goes on to the model', async (_, hubIs, appsTools) => {
    const r = await run(hubIs)
    expect(r.modelRequests).toBeGreaterThan(0)
    expect(r.appsToolsSent).toBe(appsTools)
    expect(r.terminal).not.toMatchObject({ reason: 'session_crashed' })
  }, 60_000)

  // Why the egress reads the hub's list at connect: the CLI calls a server whose tools/list fails connected, with no
  // tools, so a check of the servers' status alone lets the turn go on without them. Pinned so a CLI bump that changes
  // it shows here.
  it("the CLI's own view: connected, and the turn runs with no apps tools, when only tools/list fails", async () => {
    const r = await run('list-fails-after-connect')
    expect(r.modelRequests).toBeGreaterThan(0)
    expect(r.appsToolsSent).toBe(false)
  }, 60_000)
})
