// The system prompt of a resumed session, with the real SDK and CLI against the scripted model (no real model call): each
// turn runs in a fresh config dir and resumes from the store alone. Ways it could fail, written first:
// - the CLI records the first turn's prompt in the transcript and sends that on every resume, so a chat never learns that
//   a tool was connected or an action switched on since it started;
// - a session recorded that way keeps its old prompt;
// - with the prompt unchanged, the system blocks or the tools differ between turns, so the prompt cache misses every turn.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createScriptedModel, type MessagesRequest } from '../../../test/scripted-model/index.ts'
import { PROXY_URL, fakeEgress } from '../run/support/fake-egress.ts'

const runner = fileURLToPath(new URL('../../', import.meta.url))
const SESSION_ID = '1e7c2f9a-5b3b-4d2f-8a88-6f3c4d5e6f71'

let bundle: string
let tmp: string[] = []
const temp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  tmp.push(d)
  return d
}
beforeAll(() => {
  const out = mkdtempSync(join(runner, 'node_modules', '.prompt-test-'))
  tmp.push(out)
  bundle = join(out, 'prompt-session.mjs')
  execFileSync(
    join(runner, 'node_modules/.bin/esbuild'),
    ['test/store/fixtures/prompt-session.ts', '--bundle', '--platform=node', '--format=esm', `--outfile=${bundle}`, '--external:@anthropic-ai/claude-agent-sdk', '--alias:zod=./node_modules/zod/index.js', '--log-level=warning'],
    { cwd: runner, stdio: 'pipe' },
  )
})
afterAll(() => {
  for (const d of tmp) rmSync(d, { recursive: true, force: true })
  tmp = []
})

async function serve(handle: (req: Request) => Promise<Response>): Promise<{ url: string; close: () => void }> {
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const r = await handle(new Request(`http://local${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === 'GET' ? undefined : Buffer.concat(chunks) }))
    res.writeHead(r.status, Object.fromEntries(r.headers))
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => (server.closeAllConnections(), server.close()) }
}

async function turn(o: { storeUrl: string; modelUrl: string; work: string; prompt: string; systemPrompt: string; resume: boolean; recorded: boolean }) {
  const child = spawn(process.execPath, [bundle], {
    cwd: o.work,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH!, HOME: o.work, CLAUDE_CONFIG_DIR: temp('prompt-cfg-'), ANTHROPIC_BASE_URL: `${o.modelUrl}/model`,
      ANTHROPIC_API_KEY: 'scripted-model-takes-no-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      DISABLE_AUTOUPDATER: '1', STORE_URL: o.storeUrl, WORK_DIR: o.work, SESSION_ID, PROMPT: o.prompt, SYSTEM_PROMPT: o.systemPrompt,
      RESUME: o.resume ? '1' : '0', RECORDED: o.recorded ? '1' : '0',
    },
  })
  let out = ''
  let err = ''
  child.stdout!.on('data', (d: Buffer) => (out += d.toString('utf8')))
  child.stderr!.on('data', (d: Buffer) => (err += d.toString('utf8')))
  await new Promise<void>((r) => child.on('close', () => r()))
  if (out.trim() === '') throw new Error(`no output; stderr: ${err.slice(-3000)}`)
  return JSON.parse(out) as { result: string }
}

/** Two turns of one session, the second in a fresh process with `second` as its prompt: the model request of each. */
async function twoTurns(first: string, second: string, recorded = false): Promise<[MessagesRequest, MessagesRequest]> {
  const egress = fakeEgress()
  const store = await serve(async (req) => egress.fetch(`${PROXY_URL}${new URL(req.url).pathname}`, { method: req.method, headers: { 'content-type': 'application/json' }, body: await req.text() }))
  const asked: MessagesRequest[] = []
  const seen = (r: MessagesRequest) => (asked.push(r), true)
  const model = createScriptedModel({ chat: { turns: [{ content: [{ type: 'text', text: 'one' }], expect: seen }, { content: [{ type: 'text', text: 'two' }], expect: seen }] } })
  const m = await serve((req) => model.handle(req, 'chat'))
  const work = temp('prompt-work-')
  try {
    const base = { storeUrl: store.url, modelUrl: m.url, work }
    expect(await turn({ ...base, prompt: 'first', systemPrompt: first, resume: false, recorded })).toEqual({ result: 'one' })
    expect(await turn({ ...base, prompt: 'second', systemPrompt: second, resume: true, recorded: false })).toEqual({ result: 'two' })
    expect(model.misses).toEqual([])
    expect(asked).toHaveLength(2)
    return [asked[0]!, asked[1]!]
  } finally {
    store.close()
    m.close()
  }
}

describe('the system prompt of a resumed session, the real CLI', () => {
  it.each([['a session the runner started', false], ['a session with a recorded prompt', true]])("%s: the resume sends the new turn's prompt, not the first one's", async (_what, recorded) => {
    const [one, two] = await twoTurns('PROMPT-A: no apps are connected.', 'PROMPT-B: the store is connected.', recorded)
    expect(JSON.stringify(one.system)).toContain('PROMPT-A')
    expect(JSON.stringify(two.system)).toContain('PROMPT-B')
    expect(JSON.stringify(two.system)).not.toContain('PROMPT-A')
  }, 120_000)

  it('an unchanged prompt sends the same system blocks and tools on both turns, so the cached prefix holds', async () => {
    const [one, two] = await twoTurns('PROMPT-A', 'PROMPT-A')
    expect(two.system).toEqual(one.system)
    expect(two.tools).toEqual(one.tools)
  }, 120_000)
})
