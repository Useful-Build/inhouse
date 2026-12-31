// What the tests that run the real CLI share: temp folders, a bundled session, loopback servers and the session's output.
import { execFileSync, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll } from 'vitest'
import { PROXY_URL, type FakeEgress } from './fake-egress.ts'

const runner = fileURLToPath(new URL('../../../', import.meta.url))

/**
 * The pause between two looks at something another process brings about (a line it prints, a run it ends). A timer,
 * so this process sleeps and the other one gets the CPU. A look on every turn of the event loop keeps a whole core
 * busy instead, and on a machine with few or slow cores the process being waited for is the one that goes without:
 * the waits then take several times longer, and tests reach their time limit with nothing wrong.
 */
export const nextLook = () => new Promise<void>((r) => setTimeout(r, 2))

/** Makes this file's temp folders, all removed after its tests. */
export function tempDirs() {
  const dirs: string[] = []
  afterAll(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  return (prefix: string, parent = tmpdir()) => {
    const d = mkdtempSync(join(parent, prefix))
    dirs.push(d)
    return d
  }
}

/** Bundles `test/store/fixtures/<name>-session.ts` before the file's tests (zod from the runner, the SDK external); returns its path once built. */
export function sessionBundle(temp: ReturnType<typeof tempDirs>, name: string) {
  let bundle: string
  beforeAll(() => {
    // Inside the runner, so the external SDK resolves from its node_modules.
    bundle = join(temp(`.${name}-test-`, join(runner, 'node_modules')), `${name}-session.mjs`)
    execFileSync(
      join(runner, 'node_modules/.bin/esbuild'),
      [`test/store/fixtures/${name}-session.ts`, '--bundle', '--platform=node', '--format=esm', `--outfile=${bundle}`, '--external:@anthropic-ai/claude-agent-sdk', '--alias:zod=./node_modules/zod/index.js', '--log-level=warning'],
      { cwd: runner, stdio: 'pipe' },
    )
  })
  return () => bundle
}

/** Serves a `fetch`-shaped handler on loopback. */
export async function serve(handle: (req: Request) => Promise<Response>): Promise<{ url: string; close: () => void }> {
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

/** The fake egress's store routes on loopback, standing in for the root's proxy. */
export const storeServer = (egress: FakeEgress) =>
  serve(async (req) => egress.fetch(`${PROXY_URL}${new URL(req.url).pathname}`, { method: req.method, headers: { 'content-type': 'application/json' }, body: await req.text() }))

/** SIGKILLs a detached child's whole process group; a group already gone (ESRCH) is fine, anything else isn't. */
export function killGroup(child: ChildProcess) {
  try {
    process.kill(-child.pid!, 'SIGKILL')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e
  }
}

/** Waits for the session to end and returns what it printed; a session that printed nothing fails with its stderr. */
export async function printed(child: ChildProcess): Promise<string> {
  let out = ''
  let err = ''
  child.stdout!.on('data', (d: Buffer) => (out += d.toString('utf8')))
  child.stderr!.on('data', (d: Buffer) => (err += d.toString('utf8')))
  await new Promise<void>((r) => child.on('close', () => r()))
  if (out.trim() === '') throw new Error(`no output; stderr: ${err.slice(-3000)}`)
  return out
}
