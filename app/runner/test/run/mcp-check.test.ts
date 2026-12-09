// The run's tools check (src/session/core.ts `serversDown`) with the real SDK and CLI: a stub `inhouse` and `apps` server
// and a stub model on loopback, no real model call. Ways it could fail, written first:
// - the pinned CLI starts the turn while `apps` is down (its startup wait ends on the failed connect), so the model is
//   asked without the store's tools and the run ends as if it had answered;
// - the check reads the servers before the CLI's startup wait is over, or reads a status shape it doesn't report;
// - a server down only at startup isn't brought back by the one reconnect, so a blip fails the run;
// - the CLI touches the store before the prompt goes in, so the root's `released` says the query ran and the Worker
//   ends the turn instead of placing it once more.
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

type Down = 'never' | 'always' | 'first-connect'

/** The proxy's two MCP routes as JSON over streamable HTTP; `/hub/` answers 503 as `down` says. */
async function stubProxy(down: Down): Promise<{ url: string; model: () => number }> {
  let hubConnects = 0
  let modelRequests = 0
  const server = http.createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const path = new URL(req.url ?? '/', 'http://stub').pathname
      if (path.startsWith('/model/')) {
        modelRequests++
        return res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'stub model' } }))
      }
      const m = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id?: unknown; method?: string; params?: { protocolVersion?: string } }) : {}
      const hub = path === '/hub/'
      if (hub && m.method === 'initialize') hubConnects++
      if (hub && (down === 'always' || (down === 'first-connect' && hubConnects === 1))) return res.writeHead(503).end('down')
      if (req.method !== 'POST') return res.writeHead(405).end()
      if (m.id === undefined) return res.writeHead(202).end()
      const ok = (result: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
      if (m.method === 'initialize') return ok({ protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: hub ? 'apps-stub' : 'inhouse-stub', version: '0' } })
      if (m.method === 'tools/list') return ok({ tools: [{ name: hub ? 'shopify_orders' : 'memory_search', description: 'stub', inputSchema: { type: 'object', properties: {} } }] })
      if (m.method === 'ping') return ok({})
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no such method' } }))
    })()
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: () => modelRequests }
}

async function run(down: Down) {
  const proxy = await stubProxy(down)
  const home = temp()
  const sent: { type: string; event?: { type: string; reason?: string; message?: string } }[] = []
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
  return { events, terminal: events.at(-1)!, modelRequests: proxy.model(), queryStarted: sent.some((m) => m.type === 'query_started') }
}

describe('the tools check, with the real CLI', () => {
  it('apps down at startup and on its reconnect: the model is never asked, the store never touched, and the session could not start the turn', async () => {
    const r = await run('always')
    expect(r.modelRequests).toBe(0)
    expect(r.events.filter((e) => e.type === 'sdk')).toEqual([])
    // No store call: the root's `released` says the query never ran, which the Worker's once-more placement needs.
    expect(r.queryStarted).toBe(false)
    expect(r.terminal).toEqual({ type: 'failed', reason: 'session_crashed', message: "the run's tools didn't connect: apps (failed)" })
  }, 60_000)

  it('apps down only at startup: its reconnect brings it back and the turn goes on to the model', async () => {
    const r = await run('first-connect')
    expect(r.modelRequests).toBeGreaterThan(0)
    expect(r.terminal).not.toMatchObject({ reason: 'session_crashed' })
  }, 60_000)

  it('both servers up: the turn goes on to the model', async () => {
    const r = await run('never')
    expect(r.modelRequests).toBeGreaterThan(0)
    expect(r.terminal).not.toMatchObject({ reason: 'session_crashed' })
  }, 60_000)
})
