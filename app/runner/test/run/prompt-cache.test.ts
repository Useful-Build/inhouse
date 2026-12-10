// The prompt cache lifetime the pinned CLI asks for, with the real SDK and CLI against the scripted model; no real model
// call. Ways the one hour setting could be wrong, written first:
// - the variables are named wrong or hold a value the CLI ignores, so the CLI keeps its five minute default and the
//   follow-up after a short pause reads the whole prompt again at full price (the control run shows the default);
// - the CLI asks for the hour but the request carries no marker the model route prices at the 1 hour write rate;
// - sessionEnv() stops carrying the pair.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../../test/scripted-model/index.ts'
import { PROMPT_CACHE_ENV, sessionEnv } from '../../src/session/env.ts'

const runner = fileURLToPath(new URL('../../', import.meta.url))
let bundle: string
let tmp: string[] = []
const temp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  tmp.push(d)
  return d
}

beforeAll(() => {
  // Inside the runner, so the external SDK resolves from its node_modules.
  const out = mkdtempSync(join(runner, 'node_modules', '.prompt-cache-test-'))
  tmp.push(out)
  bundle = join(out, 'prompt-cache-session.mjs')
  execFileSync(
    join(runner, 'node_modules/.bin/esbuild'),
    ['test/run/fixtures/prompt-cache-session.ts', '--bundle', '--platform=node', '--format=esm', `--outfile=${bundle}`, '--external:@anthropic-ai/claude-agent-sdk', '--log-level=warning'],
    { cwd: runner, stdio: 'pipe' },
  )
})
afterAll(() => {
  for (const d of tmp) rmSync(d, { recursive: true, force: true })
  tmp = []
})

interface Seen { headers: Record<string, string>; body: unknown }

/** Every `cache_control` marker a request body carries, wherever it sits (system, messages, tools, top level). */
function markers(v: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(v)) v.forEach((x) => markers(x, out))
  else if (v !== null && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (k === 'cache_control' && x !== null && typeof x === 'object') out.push(x as Record<string, unknown>)
      else markers(x, out)
    }
  }
  return out
}

/** One real CLI turn through the scripted model; the model's requests as it saw them. `extra` is added to the CLI's env. */
async function turn(extra: Record<string, string>): Promise<Seen[]> {
  const model = createScriptedModel({ cache: { turns: [{ content: [{ type: 'text', text: 'Hello.' }] }] } })
  const seen: Seen[] = []
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks)
    const request = new Request(`http://local${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === 'GET' ? undefined : body })
    if (req.method === 'POST' && new URL(request.url).pathname.endsWith('/v1/messages')) seen.push({ headers: Object.fromEntries(request.headers), body: JSON.parse(body.toString('utf8')) as unknown })
    const r = await model.handle(request, 'cache')
    res.writeHead(r.status, Object.fromEntries(r.headers))
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  try {
    const work = temp('prompt-cache-work-')
    const child = spawn(process.execPath, [bundle], {
      cwd: work, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH!, HOME: work, CLAUDE_CONFIG_DIR: temp('prompt-cache-config-'),
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/model`, ANTHROPIC_API_KEY: 'scripted-model-takes-no-key',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_AUTOUPDATER: '1', WORK_DIR: work, ...extra,
      },
    })
    let out = ''
    let err = ''
    child.stdout!.on('data', (d: Buffer) => (out += d.toString('utf8')))
    child.stderr!.on('data', (d: Buffer) => (err += d.toString('utf8')))
    await new Promise<void>((r) => child.on('close', () => r()))
    if (out === '') throw new Error(`no output; stderr: ${err.slice(-2000)}`)
    expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual({ subtype: 'success', is_error: false })
    expect(model.misses).toEqual([])
    return seen
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

describe('the prompt cache lifetime the pinned CLI asks for', () => {
  it('sessionEnv carries the one hour pair for the main conversation and for the helpers', () => {
    const env = sessionEnv({ uid: 30001, gid: 30001, user: 's01', home: '/home/s01', workDir: '/work/s01' }, 8081)
    expect(env.CLAUDE_CODE_PROMPT_CACHE_TTL).toBe('1h')
    expect(env.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL).toBe('1h')
  })

  it('with an API key the CLI asks for no hour by default, and with the pair its requests carry the 1 hour marker', async () => {
    const control = await turn({})
    expect(control.length).toBeGreaterThan(0)
    expect(control.flatMap((r) => markers(r.body)).filter((m) => m.ttl === '1h')).toEqual([])

    const hour = await turn({ ...PROMPT_CACHE_ENV })
    expect(hour.length).toBeGreaterThan(0)
    const marked = hour.flatMap((r) => markers(r.body))
    expect(marked.length).toBeGreaterThan(0)
    expect(marked.filter((m) => m.ttl === '1h').length).toBeGreaterThan(0)
    // The beta the hour needs is on the wire, as the docs say it is for a gateway.
    expect(hour.every((r) => (r.headers['anthropic-beta'] ?? '').split(',').map((b) => b.trim()).some((b) => b.startsWith('extended-cache-ttl')))).toBe(true)
  }, 120_000)
})
