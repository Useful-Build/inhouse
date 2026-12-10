// A kept session process (`SESSION_KEEP`) against fresh ones, with the real SDK and CLI against the scripted model; no
// real model call. The same two messages go to one kept streaming `query()` (ended by a group kill, as the root ends a
// kept process) and to two fresh processes (the second resumes from the store in a new config dir). Ways it could
// fail, written first:
// - the kept query stores its second turn differently (missing, out of order, twice, or under another parent) from
//   what a fresh process stores, so the next resume reads another conversation;
// - the kill after the kept turns loses entries the turn's checkpoint counted (the SDK flushes before each result);
// - the store a kept process leaves (it never wrote the CLI's closing metadata) can't be resumed by a fresh process.
// - the SDK counts `maxTurns` across the kept query's messages (it resets per message): with one turn allowed, the
//   second message would end `error_max_turns`;
// - a later turn's result reports the long query's running usage or turn count rather than its own (the session
//   subtracts only the cost, `finishedEvent`, which is a running total), so the Worker would book earlier turns' tokens
//   again;
// - each checkpoint's entries are the query's so far rather than its own turn's (`beginTurn`).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createScriptedModel, type ScriptedModel } from '../../../test/scripted-model/index.ts'
import { PROXY_URL, fakeEgress, type FakeEgress } from '../run/support/fake-egress.ts'

const runner = fileURLToPath(new URL('../../', import.meta.url))
const SESSION_ID = '5a1e0c2d-7b3f-4e8a-9c61-2d4f6b8a0e13'
const FIRST = 'what is two plus two'
const SECOND = 'and times three'

let bundle: string
let tmp: string[] = []
const temp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  tmp.push(d)
  return d
}

beforeAll(() => {
  const out = mkdtempSync(join(runner, 'node_modules', '.kept-test-'))
  tmp.push(out)
  bundle = join(out, 'kept-session.mjs')
  execFileSync(
    join(runner, 'node_modules/.bin/esbuild'),
    ['test/store/fixtures/kept-session.ts', '--bundle', '--platform=node', '--format=esm', `--outfile=${bundle}`, '--external:@anthropic-ai/claude-agent-sdk', '--alias:zod=./node_modules/zod/index.js', '--log-level=warning'],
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
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.closeAllConnections() }
}

const storeServer = (egress: FakeEgress) =>
  serve(async (req) => egress.fetch(`${PROXY_URL}${new URL(req.url).pathname}`, { method: req.method, headers: { 'content-type': 'application/json' }, body: await req.text() }))

type Line = { result: string; usage: { input: number; output: number }; numTurns: number; costUsd: number; checkpoint: { ok: boolean; entries?: number; main?: { mainEntries: number; lastUuid: string | null } | null } }
type Run = { child: ChildProcess; lines: Line[]; exited: Promise<void>; stderr: () => string }

function startSession(o: { storeUrl: string; modelUrl: string; prompts: string[]; keep: boolean; resume: boolean; work: string; maxTurns?: number }): Run {
  const work = o.work
  const child = spawn(process.execPath, [bundle], {
    cwd: work,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH!,
      HOME: work,
      // A new config dir for each process: a fresh process never sees another's local transcript, only the store.
      CLAUDE_CONFIG_DIR: temp('kept-cfg-'),
      ANTHROPIC_BASE_URL: `${o.modelUrl}/model`,
      ANTHROPIC_API_KEY: 'scripted-model-takes-no-key',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      DISABLE_AUTOUPDATER: '1',
      STORE_URL: o.storeUrl,
      PROMPTS: JSON.stringify(o.prompts),
      KEEP: o.keep ? '1' : '0',
      SESSION_ID,
      RESUME: o.resume ? '1' : '0',
      WORK_DIR: work,
      MAX_TURNS: String(o.maxTurns ?? 1),
    },
  })
  const run: Run = { child, lines: [], exited: new Promise((r) => child.on('close', () => r())), stderr: () => err }
  let out = ''
  let err = ''
  child.stdout!.on('data', (d: Buffer) => {
    out += d.toString('utf8')
    const parts = out.split('\n')
    out = parts.pop()!
    for (const p of parts) if (p.trim() !== '') run.lines.push(JSON.parse(p) as Line)
  })
  child.stderr!.on('data', (d: Buffer) => (err += d.toString('utf8')))
  return run
}

/** Resolves once `run` printed `n` result lines; fails, with the session's stderr tail, if it exits first. */
async function lines(run: Run, n: number): Promise<Line[]> {
  let gone = false
  void run.exited.then(() => (gone = true))
  while (run.lines.length < n) {
    if (gone) throw new Error(`the session exited after ${run.lines.length} of ${n} results; stderr: ${run.stderr().slice(-2000)}`)
    await new Promise((r) => setImmediate(r))
  }
  return run.lines.slice(0, n)
}

function killGroup(run: Run) {
  try {
    process.kill(-run.child.pid!, 'SIGKILL')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e
  }
}

/** The answer to a turn names its own place, so a turn answered out of place shows in the stored text. */
const scenario = (): ScriptedModel =>
  createScriptedModel({
    talk: {
      turns: [
        { content: [{ type: 'text', text: 'four' }], expect: (r) => JSON.stringify(r.messages).includes(FIRST), usage: { input_tokens: 10, output_tokens: 5 } },
        { content: [{ type: 'text', text: 'twelve' }], expect: (r) => JSON.stringify(r.messages).includes(SECOND), usage: { input_tokens: 40, output_tokens: 7 } },
        { content: [{ type: 'text', text: 'resumed after the kept turns' }] },
      ],
    },
  })

type Entry = { type?: string; uuid?: string; parentUuid?: string | null; isSidechain?: boolean; message?: { role?: string; content?: unknown } }

/** The main transcript as the store holds it, in part order. */
const stored = (egress: FakeEgress) => egress.entries({ projectKey: storedProject(egress), sessionId: SESSION_ID }) as Entry[]
const storedProject = (egress: FakeEgress) => {
  const keys = [...egress.parts.keys()].map((k) => JSON.parse(k) as [string, string, string | null]).filter(([, s, sub]) => s === SESSION_ID && sub === null)
  expect(keys).toHaveLength(1)
  return keys[0]![0]
}

/** The text of a message's content, whatever its shape (a string, or blocks). */
const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((b: { type?: string; text?: string }) => (b.type === 'text' ? (b.text ?? '') : `[${b.type}]`)).join('') : ''

/**
 * The transcript the store holds, with what differs between any two runs taken out (uuids, timestamps, and the CLI's
 * metadata entries, which carry no uuid: a fresh process also writes its closing `cost-state`, a killed one never does):
 * each entry's type and text, and whether its parent is the entry just before it (the chain a resume follows).
 */
function conversation(entries: Entry[]) {
  const chain = entries.filter((e) => typeof e.uuid === 'string' && e.isSidechain !== true)
  return chain.map((e, i) => ({ type: e.type, text: textOf(e.message?.content), chained: e.parentUuid === (i === 0 ? null : chain[i - 1]!.uuid) }))
}

describe('a kept session process against fresh ones', () => {
  it('stores the same conversation, keeps what each turn checked through the kill, and resumes in a fresh process', async () => {
    const model = scenario()
    const modelServer = await serve((req) => model.handle(req, 'talk'))
    const keptStore = fakeEgress()
    const freshStore = fakeEgress()
    const keptServer = await storeServer(keptStore)
    const freshServer = await storeServer(freshStore)
    const runs: Run[] = []
    // The chat's folder, the same for every process of the chat (the store's project key comes from it).
    const work = temp('kept-work-')
    try {
      // Kept: both messages on one query; the group is killed once the second result is out, as the root ends it.
      const kept = startSession({ storeUrl: keptServer.url, modelUrl: modelServer.url, prompts: [FIRST, SECOND], keep: true, resume: false, work })
      runs.push(kept)
      const keptLines = await lines(kept, 2)
      killGroup(kept)
      await kept.exited

      // Fresh: one process per message, the second resumed from the store in a new config dir.
      const f1 = startSession({ storeUrl: freshServer.url, modelUrl: modelServer.url, prompts: [FIRST], keep: false, resume: false, work })
      runs.push(f1)
      const [first] = await lines(f1, 1)
      await f1.exited
      const f2 = startSession({ storeUrl: freshServer.url, modelUrl: modelServer.url, prompts: [SECOND], keep: false, resume: true, work })
      runs.push(f2)
      const [second] = await lines(f2, 1)
      await f2.exited

      expect(model.misses).toEqual([])
      expect(keptLines.map((l) => l.result)).toEqual(['four', 'twelve'])
      expect([first!.result, second!.result]).toEqual(['four', 'twelve'])
      for (const l of [...keptLines, first!, second!]) expect(l.checkpoint.ok).toBe(true)
      // Each turn's own usage and turn count, as a fresh process reports them: the SDK doesn't add up across messages
      // (only its cost is the query's running total, which the session subtracts).
      expect(keptLines.map((l) => [l.usage, l.numTurns])).toEqual([first!, second!].map((l) => [l.usage, l.numTurns]))
      expect(keptLines.map((l) => l.usage)).toEqual([{ input: 10, output: 5 }, { input: 40, output: 7 }])
      // The cost is a running total: the kept query's second result counts both turns. (So does a fresh process that
      // resumed a store with the CLI's closing `cost-state`: the same figure here.) The session reports the difference.
      expect(keptLines[1]!.costUsd).toBeGreaterThan(keptLines[0]!.costUsd)
      expect(keptLines[1]!.costUsd).toBeCloseTo(second!.costUsd, 12)
      // Each checkpoint counts its own turn's entries only.
      expect(keptLines[1]!.checkpoint.entries).toBe(second!.checkpoint.entries)

      // The same conversation, entry for entry.
      const keptTalk = conversation(stored(keptStore))
      expect(keptTalk.filter((e) => e.type === 'user' || e.type === 'assistant').map((e) => e.text)).toEqual([FIRST, 'four', SECOND, 'twelve'])
      expect(keptTalk.every((e) => e.chained)).toBe(true)
      expect(keptTalk).toEqual(conversation(stored(freshStore)))
      const uuids = stored(keptStore).flatMap((e) => (typeof e.uuid === 'string' ? [e.uuid] : []))
      expect(new Set(uuids).size).toBe(uuids.length)

      // The kill lost nothing the second turn's checkpoint counted: the store still holds exactly that transcript.
      const checked = keptLines[1]!.checkpoint.main!
      const after = stored(keptStore)
      expect(after).toHaveLength(checked.mainEntries)
      expect(after.findLast((e) => typeof e.uuid === 'string')?.uuid).toBe(checked.lastUuid)

      // A fresh process (the next message after the kept one was ended) resumes the kept process's store.
      const f3 = startSession({ storeUrl: keptServer.url, modelUrl: modelServer.url, prompts: ['go on'], keep: false, resume: true, work })
      runs.push(f3)
      const [third] = await lines(f3, 1)
      await f3.exited
      expect(model.misses).toEqual([])
      expect(third).toMatchObject({ result: 'resumed after the kept turns', checkpoint: { ok: true } })
    } finally {
      for (const r of runs) killGroup(r)
      modelServer.close()
      keptServer.close()
      freshServer.close()
    }
  }, 180_000)

  it('the shell\'s folder carries over between kept turns (a `cd` on turn 1 holds on turn 2), as the feature doc says', async () => {
    const model = createScriptedModel({
      talk: {
        turns: [
          { content: [{ type: 'tool_use', id: 'toolu_cd', name: 'Bash', input: { command: 'mkdir -p sub && cd sub', description: 'go into sub' } }] },
          { content: [{ type: 'text', text: 'moved' }] },
          { content: [{ type: 'tool_use', id: 'toolu_pwd', name: 'Bash', input: { command: 'pwd', description: 'where' } }] },
          { content: [{ type: 'text', text: 'here' }] },
        ],
      },
    })
    const modelServer = await serve((req) => model.handle(req, 'talk'))
    const store = fakeEgress()
    const storeSrv = await storeServer(store)
    const work = temp('kept-cwd-')
    const kept = startSession({ storeUrl: storeSrv.url, modelUrl: modelServer.url, prompts: ['go in', 'where are you'], keep: true, resume: false, work, maxTurns: 3 })
    try {
      expect((await lines(kept, 2)).map((l) => l.result)).toEqual(['moved', 'here'])
      const pwd = stored(store).flatMap((e) => (Array.isArray(e.message?.content) ? (e.message!.content as { type?: string; tool_use_id?: string; content?: unknown }[]) : []))
        .find((b) => b.type === 'tool_result' && b.tool_use_id === 'toolu_pwd')
      expect(textOf(pwd?.content).trim()).toMatch(/\/sub$/)
    } finally {
      killGroup(kept)
      modelServer.close()
      storeSrv.close()
    }
  }, 120_000)
})
