// A spare's start-up (`SESSION_PRESTART`) with the real SDK and CLI, against a gate that stands in for the root's proxy:
// refusing every call (403, as the proxy refuses a uid with no token) until the turn's token is set, then passing each
// on (the scripted model, a store, a small MCP server). No real model call. Ways it could fail, written first:
// - `startup()` asks the model anything (a quota or warm-up call) or reads or writes the store before the turn's token
//   is set: the spare would act, or a person's transcript would be read, under no run;
// - a refused tool server connect at start-up ends the CLI or leaves the first turn without its tools (the reconnect
//   under the turn's token doesn't bring them back);
// - the warm query's first turn doesn't reach the model, or stores nothing a resume could read;
// - the first turn connects its servers one after another (the pinned CLI runs `reconnectMcpServer` calls in a row), or
//   a server that fails to connect then isn't reported down;
// - with a prestart token (the egress lets it connect and list, nothing else) the start-up's connects don't hold, or
//   the first turn connects them again though their lists are as they were;
// - a resumed spare's start-up (its token also reads the store, never writes it) needs a write or the model before its
//   turn, or doesn't load the transcript then, or its first turn doesn't continue the chat.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../../test/scripted-model/index.ts'
import { PROXY_URL, fakeEgress } from '../run/support/fake-egress.ts'

const runner = fileURLToPath(new URL('../../', import.meta.url))
const SESSION_ID = '0d6b2f4a-3c1e-4b7d-8a95-6e2f1c3b4d58'
const PROMPT = 'say hello to the spare'
const AGAIN = 'and hello once more'

let bundle: string
let tmp: string[] = []
const temp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  tmp.push(d)
  return d
}

beforeAll(() => {
  const out = mkdtempSync(join(runner, 'node_modules', '.spare-test-'))
  tmp.push(out)
  bundle = join(out, 'spare-session.mjs')
  execFileSync(
    join(runner, 'node_modules/.bin/esbuild'),
    ['test/store/fixtures/spare-session.ts', '--bundle', '--platform=node', '--format=esm', `--outfile=${bundle}`, '--external:@anthropic-ai/claude-agent-sdk', '--alias:zod=./node_modules/zod/index.js', '--log-level=warning'],
    { cwd: runner, stdio: 'pipe' },
  )
})
afterAll(() => {
  for (const d of tmp) rmSync(d, { recursive: true, force: true })
  tmp = []
})

type Seen = { path: string; method: string; open: boolean; status: number; rpc: string | null }

/**
 * How the open gate answers a tool server's connect. `holdConnects`: each `initialize` waits until that many have come (so
 * connects made one after another never get an answer: the CLI gives up on the first), and `connects` records, in
 * order, each one's arrival and answer. `failConnect`: that path's `initialize` is a 500.
 */
type GateOptions = { holdConnects?: number; failConnect?: string; prestart?: boolean; transcript?: boolean; delayAppendMs?: number }

/** What the egress lets a prestart token send (src index.ts `LIST_ONLY_METHODS`): a connect and a list. */
const LIST_ONLY = ['initialize', 'notifications/initialized', 'tools/list']

/** The gate: shut (403 for everything) until `open()`, then each route goes to its stand-in. Every request is recorded. */
async function startGate(opts: GateOptions = {}) {
  // A second turn (a resumed spare's) sees the first one's words and its own.
  const model = createScriptedModel({ talk: { turns: [
    { content: [{ type: 'text', text: 'hello from the spare' }], expect: (r) => JSON.stringify(r.messages).includes(PROMPT) },
    { content: [{ type: 'text', text: 'hello again' }], expect: (r) => JSON.stringify(r.messages).includes(PROMPT) && JSON.stringify(r.messages).includes(AGAIN) },
  ] } })
  const egress = fakeEgress()
  const seen: Seen[] = []
  const connects: string[] = []
  const held: (() => void)[] = []
  let open = false
  const mcp = (rpc: { id?: number; method: string } | null) => {
    if (rpc === null) return new Response(null, { status: 405 })
    if (rpc.id === undefined) return new Response(null, { status: 202 })
    const ok = (result: unknown) => Response.json({ jsonrpc: '2.0', id: rpc.id, result })
    if (rpc.method === 'initialize') return ok({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'stand-in', version: '1' } })
    if (rpc.method === 'tools/list') return ok({ tools: [{ name: 'note', description: 'A note.', inputSchema: { type: 'object', properties: {} } }] })
    return ok({})
  }
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks)
    const path = req.url ?? '/'
    let rpc: { id?: number; method: string } | null = null
    if ((path.startsWith('/mcp/') || path.startsWith('/hub/') || path.startsWith('/actions/')) && req.method === 'POST') rpc = JSON.parse(body.toString('utf8')) as { id?: number; method: string }
    // The probe: hold an append's handling, so a request sent before the gate shuts is decided and recorded after it.
    if (opts.delayAppendMs !== undefined && path === '/store/append') await new Promise((r) => setTimeout(r, opts.delayAppendMs))
    const request = new Request(`http://gate${path}`, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body })
    const tool = path.startsWith('/mcp/') || path.startsWith('/hub/') || path.startsWith('/actions/')
    if (open && tool && rpc?.method === 'initialize') {
      connects.push(`arrive ${path}`)
      if (opts.holdConnects !== undefined) {
        await new Promise<void>((r) => {
          held.push(r)
          if (held.length === opts.holdConnects) for (const go of held) go()
        })
      }
      connects.push(`answer ${path}`)
    }
    // Shut, with a prestart token: the egress's answers to it (a 405 GET, a JSON-RPC refusal, the 401 of a closed route).
    const listOnly = !open && opts.prestart === true
    // A resumed spare's token on the store (index.ts `LIST_ONLY_STORE_OPS`): its reads go on, anything else is the 403.
    const storeRead = path === '/store/load' || path === '/store/list-subkeys'
    const r = listOnly && opts.transcript === true && path.startsWith('/store/')
      ? storeRead ? await egress.fetch(`${PROXY_URL}${path}`, { method: req.method!, headers: { 'content-type': 'application/json' }, body: body.toString('utf8') }) : Response.json({ error: 'refused' }, { status: 403 })
      : listOnly && tool && req.method !== 'POST' ? new Response(null, { status: 405 })
      : listOnly && tool && !LIST_ONLY.includes(rpc?.method ?? '') ? Response.json({ jsonrpc: '2.0', id: rpc?.id ?? null, error: { code: -32601, message: 'Not before the turn.' } })
      : listOnly && tool ? mcp(rpc)
      : !open
      ? Response.json({ error: 'no live run for this caller' }, { status: listOnly ? 401 : 403 })
      : path.startsWith('/model/') ? await model.handle(request, 'talk')
      : path.startsWith('/store/') ? await egress.fetch(`${PROXY_URL}${path}`, { method: req.method!, headers: { 'content-type': 'application/json' }, body: req.method === 'GET' ? undefined : body.toString('utf8') })
      : tool && path === opts.failConnect && rpc?.method === 'initialize' ? Response.json({ error: 'down' }, { status: 500 })
      : tool ? mcp(rpc)
      : new Response(null, { status: 404 })
    seen.push({ path, method: req.method!, open, status: r.status, rpc: rpc?.method ?? null })
    res.writeHead(r.status, Object.fromEntries(r.headers))
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, connects, model, egress, open: () => void (open = true), shut: () => void (open = false), close: () => server.closeAllConnections() }
}

type Line = { warm?: true; down?: { name: string; status: string }[]; result?: string; checkpoint?: { ok: boolean; main?: { mainEntries: number } | null }; log?: unknown }

function startSpare(gateUrl: string, actions = false, prestart = false, resume = false, work = temp('spare-work-')) {
  const child: ChildProcess = spawn(process.execPath, [bundle], {
    cwd: work,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH!, HOME: work, CLAUDE_CONFIG_DIR: temp('spare-cfg-'), ANTHROPIC_API_KEY: 'scripted-model-takes-no-key', GATE_URL: gateUrl, PROMPT: resume ? AGAIN : PROMPT, SESSION_ID, WORK_DIR: work, ACTIONS: actions ? '1' : '0', PRESTART: prestart ? '1' : '0', RESUME: resume ? '1' : '0' },
  })
  const lines: Line[] = []
  let out = ''
  let err = ''
  let gone = false
  let close!: () => void
  const closed = new Promise<void>((r) => (close = r))
  child.on('close', () => { gone = true; close() })
  child.stdout!.on('data', (d: Buffer) => {
    out += d.toString('utf8')
    const parts = out.split('\n')
    out = parts.pop()!
    for (const p of parts) if (p.trim() !== '') lines.push(JSON.parse(p) as Line)
  })
  child.stderr!.on('data', (d: Buffer) => (err += d.toString('utf8')))
  /** Resolves with the first line that has `key`; fails, with stderr's tail, if the process exits first. */
  const line = async (key: keyof Line): Promise<Line> => {
    for (;;) {
      const found = lines.find((l) => l[key] !== undefined)
      if (found !== undefined) return found
      if (gone) throw new Error(`the spare exited before a ${key} line; stderr: ${err.slice(-2000)}`)
      await new Promise((r) => setImmediate(r))
    }
  }
  const kill = () => {
    try {
      process.kill(-child.pid!, 'SIGKILL')
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'ESRCH') return
      // The group leader may already be a zombie on macOS, which answers EPERM: kill the child itself.
      if (code === 'EPERM') { child.kill('SIGKILL'); return }
      throw e
    }
  }
  return { child, line, kill, alive: () => !gone, closed, work }
}

describe("a spare's start-up, with the real CLI", () => {
  it('asks the model nothing and touches no store before the token is set, and its first turn then has its tools', async () => {
    const gate = await startGate()
    const spare = startSpare(gate.url)
    try {
      await spare.line('warm')
      // Up and waiting, everything it tried refused, and still alive.
      const before = [...gate.seen]
      expect(spare.alive()).toBe(true)
      expect(before.filter((s) => s.path.startsWith('/model/'))).toEqual([])
      expect(before.filter((s) => s.path.startsWith('/store/'))).toEqual([])
      expect(before.every((s) => !s.open && s.status === 403)).toBe(true)
      // What it did try: its tool servers' connects, and nothing else.
      expect(before.every((s) => s.path.startsWith('/mcp/') || s.path.startsWith('/hub/'))).toBe(true)

      // The turn's token is set: the gate opens, then the run goes in.
      gate.open()
      spare.child.stdin!.write('go\n')
      expect((await spare.line('down')).down).toEqual([])
      const end = await spare.line('result')
      expect(gate.model.misses).toEqual([])
      expect(end.result).toBe('hello from the spare')
      expect(end.checkpoint?.ok).toBe(true)
      expect(end.checkpoint?.main?.mainEntries).toBeGreaterThan(0)
      // Each server listed its tools under the open gate (the reconnect), and the model and store were reached only then.
      const after = gate.seen.slice(before.length)
      for (const prefix of ['/mcp/', '/hub/']) for (const rpc of ['initialize', 'tools/list']) expect(after.some((s) => s.path.startsWith(prefix) && s.rpc === rpc && s.status === 200)).toBe(true)
      expect(after.some((s) => s.path.startsWith('/model/') && s.status === 200)).toBe(true)
      expect(after.some((s) => s.path.startsWith('/store/') && s.method === 'POST')).toBe(true)
    } finally {
      spare.kill()
      gate.close()
    }
  }, 180_000)

  // Operation order, no clock: each connect is answered only once all three have come. Connected one after another (as
  // three `reconnectMcpServer` calls are, however they are sent), the first is never answered and the turn starts with
  // servers down.
  it('its first turn connects its three tool servers together: every connect comes before any is answered', async () => {
    const gate = await startGate({ holdConnects: 3 })
    const spare = startSpare(gate.url, true)
    try {
      await spare.line('warm')
      gate.open()
      spare.child.stdin!.write('go\n')
      expect((await spare.line('down')).down).toEqual([])
      const paths = ['/mcp/', '/hub/', '/actions/']
      expect(gate.connects.slice(0, 3).sort()).toEqual(paths.map((p) => `arrive ${p}`).sort())
      expect(gate.connects.slice(3).sort()).toEqual(paths.map((p) => `answer ${p}`).sort())
      expect((await spare.line('result')).result).toBe('hello from the spare')
    } finally {
      spare.kill()
      gate.close()
    }
  }, 180_000)

  it('a server that fails to connect on its first turn is reported down, and the others still connect', async () => {
    const gate = await startGate({ failConnect: '/hub/' })
    const spare = startSpare(gate.url, true)
    try {
      await spare.line('warm')
      gate.open()
      spare.child.stdin!.write('go\n')
      expect((await spare.line('down')).down).toEqual([{ name: 'apps', status: 'reconnect failed' }])
      const after = gate.seen.filter((s) => s.open && s.rpc === 'tools/list' && s.status === 200).map((s) => s.path)
      expect(after.sort()).toEqual(['/actions/', '/mcp/'])
      expect(gate.seen.filter((s) => s.path.startsWith('/model/'))).toEqual([])
    } finally {
      spare.kill()
      gate.close()
    }
  }, 180_000)

  it('with a prestart token its start-up connects and lists each server, and its first turn takes them as they are: no connect again', async () => {
    const gate = await startGate({ prestart: true })
    const spare = startSpare(gate.url, true, true)
    try {
      await spare.line('warm')
      const before = [...gate.seen]
      // Each server connected and listed under the prestart token, and nothing else reached anything.
      for (const prefix of ['/mcp/', '/hub/', '/actions/']) for (const rpc of ['initialize', 'tools/list']) expect(before.some((s) => s.path.startsWith(prefix) && s.rpc === rpc && s.status === 200), `${prefix} ${rpc}`).toBe(true)
      expect(before.filter((s) => s.path.startsWith('/model/') || s.path.startsWith('/store/') || s.rpc === 'tools/call')).toEqual([])
      gate.open()
      spare.child.stdin!.write('go\n')
      expect((await spare.line('down')).down).toEqual([])
      const end = await spare.line('result')
      expect(end.result).toBe('hello from the spare')
      // The turn connected nothing again: no connect or list came once the turn's token was set.
      const after = gate.seen.slice(before.length)
      expect(after.filter((s) => s.rpc === 'initialize' || s.rpc === 'tools/list')).toEqual([])
      expect(after.some((s) => s.path.startsWith('/model/') && s.status === 200)).toBe(true)
    } finally {
      spare.kill()
      gate.close()
    }
  }, 180_000)

  it("a resumed spare's start-up loads the chat's transcript under its token and writes nothing, asks the model nothing; its first turn continues the chat", async () => {
    const gate = await startGate({ prestart: true, transcript: true, delayAppendMs: 25 })
    // The chat's first turn, in a process of its own: the transcript the spare resumes.
    const first = startSpare(gate.url)
    let firstMain: number
    try {
      await first.line('warm')
      gate.open()
      first.child.stdin!.write('go\n')
      const end = await first.line('result')
      expect(end.result).toBe('hello from the spare')
      firstMain = end.checkpoint!.main!.mainEntries
      // The first process exits on its own once its query stream has ended and every write has landed: wait for it
      // instead of killing it, so no request it made can be recorded after the gate shuts.
      await first.closed
    } finally {
      if (first.alive()) first.kill()
      await first.closed
    }
    gate.shut()
    const mark = gate.seen.length
    // The chat's own folder: its transcript is keyed by it.
    const spare = startSpare(gate.url, false, true, true, first.work)
    try {
      await spare.line('warm')
      const before = gate.seen.slice(mark)
      // Its start-up read the transcript (and listed its tools) under the token; it wrote nothing and asked the model nothing.
      expect(before.some((s) => s.path === '/store/load' && s.status === 200)).toBe(true)
      expect(before.filter((s) => s.path === '/store/append' || s.path.startsWith('/model/') || s.rpc === 'tools/call')).toEqual([])
      expect(before.every((s) => !s.open)).toBe(true)
      gate.open()
      spare.child.stdin!.write('go\n')
      expect((await spare.line('down')).down).toEqual([])
      const end = await spare.line('result')
      expect(gate.model.misses).toEqual([])
      expect(end.result).toBe('hello again')
      expect(end.checkpoint!.main!.mainEntries).toBeGreaterThan(firstMain)
    } finally {
      spare.kill()
      gate.close()
    }
  }, 180_000)
})
