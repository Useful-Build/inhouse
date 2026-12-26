// A fresh keepable turn's hub reads, end to end in one process: the real SDK and CLI connect to `apps` through the
// egress's own `/hub/` handler (server/egress/hub.ts, with its turn cache and a counting hub), then the root's baseline
// reads every server's list as it does once the CLI is up (src/server/kept-tools.ts `RunLists`). Ways it could fail,
// written first:
// - the CLI's `tools/list` after its connect, or the baseline's after that, asks the hub again (a fresh turn costs two
//   or three hub lists where one does);
// - the baseline gets a list other than the one the CLI was given (the hub's list moved between the two), so a kept
//   process's next turn compares against a list its CLI never held;
// - a second turn (another grant) is answered from the first turn's read.
import { spawn } from 'node:child_process'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { query, type SpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import { afterAll, describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../../test/scripted-model/index.ts'
import { countGuard } from '../../../shared/testing/count-guard.ts'
import { RunLists } from '../../src/server/kept-tools.ts'
import { runSession, type QueryFn } from '../../src/session/core.ts'
import { config } from './support/session-harness.ts'
import { fakeEgress, PROXY_URL } from './support/fake-egress.ts'
import { testQueryGuards } from './support/test-seams.ts'
import { waitFor } from './support/root-client.ts'

// The egress's `/hub/` handler, loaded when the test runs: the runner's typecheck project holds none of the server (its
// Worker types), so the two names used here are typed below, by what this test hands them.
type CallerScope = Record<string, unknown>
type ToolInfo = { name: string; connector: string; description: string; inputSchema: Record<string, unknown>; source: string; trust: 'own' }
type RunGrant = { turnId: string; runId: string; chatId: string; memberId: string; sessionId: string; model: string; sideModel: string; expiresAtMs: number }
type HubRouteDeps = {
  hub: { listTools(scope: CallerScope): Promise<unknown>; callTool(): Promise<unknown> }
  now(): number
  requestId(): string
  log(e: unknown): void
  turnCache: unknown
}
type HubModule = { HubTurnCache: new () => unknown; handleHub(request: Request, grant: RunGrant, deps: HubRouteDeps): Promise<Response> }
const { HubTurnCache, handleHub } = (await import(new URL('../../../server/egress/hub.ts', import.meta.url).href)) as HubModule

const FILE = 'runner/test/run/one-hub-list.test.ts'
const PATH = 'for a fresh keepable turn (the CLI connects, then the root reads its baseline)'
const TOKEN_HEADER = 'x-inhouse-run-token'

const dirs: string[] = []
const servers: http.Server[] = []
afterAll(() => {
  for (const s of servers) s.close()
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'runner-one-hub-list-'))
  dirs.push(d)
  return d
}

const tool = (name: string): ToolInfo => ({ name, connector: 'shopify', description: 'Search orders.', inputSchema: { type: 'object', properties: {} }, source: 'shopify:store', trust: 'own' })
/** The grant the egress's dispatch hands `/hub/` once the run token checks out: one per token here. */
const grantOf = (token: string): RunGrant => ({
  turnId: `t_${token}`, runId: `r_${token}`, chatId: 'chat-a', memberId: 'm_alice', sessionId: '00000000-0000-4000-8000-00000000000a',
  model: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5', expiresAtMs: 4_102_444_800_000,
})

/**
 * The SDK's query with its CLI spawned here, so a test can wait for that process to exit: a session ends once the SDK has
 * let go of the CLI, which may still be writing to its home then.
 */
function watchedQuery(): { query: QueryFn; exited: () => Promise<unknown> } {
  const exits: Promise<void>[] = []
  const spawnClaudeCodeProcess = ({ command, args, cwd, env, signal }: SpawnOptions) => {
    const child = spawn(command, args, { cwd, env, signal, stdio: ['pipe', 'pipe', 'inherit'] })
    // One that never started has no pid and no exit; the SDK reports its error.
    if (child.pid !== undefined) exits.push(new Promise((r) => child.once('exit', () => r())))
    return child
  }
  return { query: ({ prompt, options }) => query({ prompt, options: { ...options, spawnClaudeCodeProcess } }), exited: () => Promise.all(exits) }
}

/** `/mcp/` and `/actions/` as plain stubs, `/hub/` as the egress's handler over a counting hub, and the scripted model. */
async function stub() {
  const listed = ['orders_search']
  const hubLists: CallerScope[] = []
  const deps: HubRouteDeps = {
    hub: {
      listTools: async (scope: CallerScope) => {
        hubLists.push(scope)
        return { ok: true, value: listed.map(tool) }
      },
      callTool: async () => ({ ok: true, value: { data: null } }),
    },
    now: () => Date.now(),
    requestId: () => 'req-1',
    log: () => {},
    turnCache: new HubTurnCache(),
  }
  const model = createScriptedModel({ one: { turns: [{ content: [{ type: 'text', text: 'one' }] }] } })
  const server = http.createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = Buffer.concat(chunks)
      const path = new URL(req.url ?? '/', 'http://stub').pathname
      if (path.startsWith('/model/')) {
        const answer = await model.handle(new Request(`http://stub${req.url}`, { method: 'POST', body }), 'one')
        res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/json' })
        return res.end(Buffer.from(await answer.arrayBuffer()))
      }
      if (path === '/hub/') {
        // The CLI's requests carry no token here (the proxy adds it), so the run's own token stands in for it.
        const token = (req.headers[TOKEN_HEADER] as string | undefined) ?? 'tok'
        const headers = new Headers()
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
        const answer = await handleHub(new Request(`http://egress${path}`, { method: req.method, headers, ...(req.method === 'POST' ? { body } : {}) }), grantOf(token), deps)
        res.writeHead(answer.status, Object.fromEntries(answer.headers))
        return res.end(Buffer.from(await answer.arrayBuffer()))
      }
      if (path !== '/mcp/' && path !== '/actions/') return res.writeHead(404).end()
      if (req.method !== 'POST') return res.writeHead(405).end()
      const m = body.length === 0 ? {} : (JSON.parse(body.toString('utf8')) as { id?: unknown; method?: string; params?: { protocolVersion?: string } })
      if (m.id === undefined) return res.writeHead(202).end()
      const answer = (b: Record<string, unknown>) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...b }))
      if (m.method === 'initialize') return answer({ result: { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stub', version: '0' } } })
      if (m.method === 'tools/list') return answer({ result: { tools: [{ name: path === '/mcp/' ? 'memory_search' : 'shopify_update', description: 'stub', inputSchema: { type: 'object', properties: {} } }] } })
      answer({ error: { code: -32601, message: 'no such method' } })
    })()
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, listed, hubLists }
}

describe('a fresh keepable turn reads the hub\'s list once', () => {
  it('the CLI\'s connect and list, then the root\'s baseline: one hub list, and the baseline is the list the CLI was given', async () => {
    const s = await stub()
    const egress = fakeEgress()
    const sent: { type: string; tools?: Record<string, string[]>; event?: { type: string } }[] = []
    let deliver: (m: unknown) => void = () => {}
    let close: () => void = () => {}
    const fetch: typeof egress.fetch = async (url, init) => {
      const path = new URL(url).pathname
      return path === '/mcp/' || path === '/hub/' || path === '/actions/' ? globalThis.fetch(`${s.url}${path}`, init) : egress.fetch(url, init)
    }
    const cli = watchedQuery()
    const done = runSession({
      channel: { send: (m) => void sent.push(m as (typeof sent)[number]), onMessage: (h) => (deliver = (v) => h({ ok: true, value: v })), onClose: (h) => (close = h) },
      query: cli.query,
      guards: testQueryGuards,
      cwd: temp(),
      env: {
        PATH: process.env.PATH!, HOME: temp(), INHOUSE_PROXY_URL: s.url, ANTHROPIC_BASE_URL: `${s.url}/model`, ANTHROPIC_API_KEY: 'stub',
        MCP_CONNECTION_NONBLOCKING: '0', MCP_CONNECT_TIMEOUT_MS: '15000', MCP_DISCOVERY_CACHE: '0', MCP_PROTOCOL_NEGOTIATION: 'legacy',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
      },
      io: { fetch, proxyUrl: PROXY_URL },
      log: () => {},
    })
    // A failed check must still end the session, or the spawned CLI stays up until the test times out.
    try {
      deliver({ type: 'run', config: config({ prompt: 'one', actions: true, maxTurns: 4 }), keep: true })
      await waitFor(() => sent.some((m) => m.type === 'idle') || sent.some((m) => m.type === 'event' && m.event?.type === 'failed'))
      expect(sent.find((m) => m.type === 'idle')?.tools?.apps).toEqual(['orders_search'])
      expect(s.hubLists, countGuard(PATH, 'hub lists by the CLI\'s connect and its tools/list', FILE)).toHaveLength(1)

      // The hub's list moves before the baseline reads it: the baseline still gets what the CLI holds.
      s.listed.push('desk_search')
      const lists = new RunLists({ fetch, egressUrl: s.url, tokenHeader: TOKEN_HEADER }, true)
      lists.baseline('tok')
      const baseline = await lists.settled()
      expect(Object.keys(baseline.apps?.tools ?? {})).toEqual(['orders_search'])
      expect(Object.keys(baseline).sort()).toEqual(['actions', 'apps', 'inhouse'])
      expect(s.hubLists, countGuard(PATH, 'hub lists by the CLI\'s connect, its tools/list and the root\'s baseline', FILE)).toHaveLength(1)

      // Another turn's token is another grant: its list reads the hub now.
      const next = new RunLists({ fetch, egressUrl: s.url, tokenHeader: TOKEN_HEADER }, true)
      next.baseline('tok2')
      expect(Object.keys((await next.settled()).apps?.tools ?? {})).toEqual(['orders_search', 'desk_search'])
      expect(s.hubLists).toHaveLength(2)
    } catch (e) {
      // Closing the channel ends only an idle session. A message it can't read ends its query whatever it's doing, so the
      // CLI exits and this error is the one reported.
      deliver({ type: 'unreadable' })
      throw e
    } finally {
      close()
      await done
      await cli.exited()
    }
  }, 90_000)
})
