// A deferred call across a container restart, with the real SDK and CLI against the scripted model, the
// runner's own store adapter and prompts (no real model call): the first run defers its lone call and ends waiting; a
// fresh config dir (a new container, the same work folder path: the session's project key) resumes with `""` from the
// store alone. Ways it could fail, written first:
// - the store never gets the CLI's record of the deferral (its `hook_deferred_tool` attachment), so the resume treats the
//   call as cut off and asks the model with no result for it, instead of running it again;
// - the resume runs the call without its PreToolUse hook, or twice;
// - the resume's `""` adds a turn of its own after the deferred call (as a plain `""` string does: the control);
// - an MCP call run again carries no `_meta["claudecode/toolUseId"]`, so the server can't find its question.
import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { createScriptedModel, type MessagesRequest } from '../../../test/scripted-model/index.ts'
import { fakeEgress } from '../run/support/fake-egress.ts'
import { serve, sessionBundle, storeServer, tempDirs } from '../run/support/cli-harness.ts'

const SESSION_ID = '1e7c2f9a-5b3b-4d2f-8a88-6f3c4d5e6f70'
const READ_ID = 'toolu_scripted_read'
const ASK_ID = 'toolu_scripted_ask'

const temp = tempDirs()
const bundle = sessionBundle(temp, 'defer')


/** A small MCP server over HTTP (JSON answers only) with one tool, recording each `tools/call`'s `_meta`. */
const mcpServer = (calls: unknown[]) =>
  serve(async (req) => {
    if (req.method !== 'POST') return new Response(null, { status: 405 })
    const m = (await req.json()) as { id?: number; method: string; params?: { _meta?: unknown } }
    if (m.id === undefined) return new Response(null, { status: 202 })
    const ok = (result: unknown) => Response.json({ jsonrpc: '2.0', id: m.id, result })
    if (m.method === 'initialize') return ok({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'inhouse', version: '1' } })
    if (m.method === 'tools/list') return ok({ tools: [{ name: 'question_ask', description: 'Ask the person a question.', inputSchema: { type: 'object', properties: { question: { type: 'string' } } }, _meta: { 'anthropic/alwaysLoad': true } }] })
    if (m.method === 'tools/call') {
      calls.push(m.params?._meta ?? null)
      return ok({ content: [{ type: 'text', text: 'The person chose: "Yes".' }] })
    }
    return ok({})
  })

async function session(o: { storeUrl: string; modelUrl: string; work: string; prompt: string; resume: boolean; defer: boolean; tool: string; mcpUrl?: string; plain?: boolean; drop?: string }) {
  const child = spawn(process.execPath, [bundle()], {
    cwd: o.work,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH!, HOME: o.work, CLAUDE_CONFIG_DIR: temp('defer-cfg-'), ANTHROPIC_BASE_URL: `${o.modelUrl}/model`,
      ANTHROPIC_API_KEY: 'scripted-model-takes-no-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      DISABLE_AUTOUPDATER: '1', STORE_URL: o.storeUrl, PROMPT: o.prompt, SESSION_ID, RESUME: o.resume ? '1' : '0', DEFER: o.defer ? '1' : '0',
      WORK_DIR: o.work, TOOL: o.tool, ...(o.mcpUrl ? { MCP_URL: o.mcpUrl } : {}), ...(o.plain ? { PLAIN: '1' } : {}), ...(o.drop ? { DROP: o.drop } : {}),
    },
  })
  let out = ''
  let err = ''
  child.stdout!.on('data', (d: Buffer) => (out += d.toString('utf8')))
  child.stderr!.on('data', (d: Buffer) => (err += d.toString('utf8')))
  await new Promise<void>((r) => child.on('close', () => r()))
  if (out.trim() === '') throw new Error(`no output; stderr: ${err.slice(-3000)}`)
  return out.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
}

const answers = (id: string, text: string) => ({
  content: [{ type: 'text' as const, text }],
  expect: (r: MessagesRequest) => (JSON.stringify(r.messages).includes(`"tool_use_id":"${id}"`) ? true : `no result for ${id}`),
})

/** The first run (deferred), then the resume in a new config dir; returns both runs' lines and the scripted model. */
async function deferThenResume(o: { tool: string; id: string; input: Record<string, unknown>; mcpUrl?: string; plain?: boolean }) {
  const egress = fakeEgress()
  const store = await storeServer(egress)
  const model = createScriptedModel({ ask: { turns: [{ content: [{ type: 'tool_use', id: o.id, name: o.tool, input: o.input }] }, answers(o.id, 'answered')] } })
  const m = await serve((req) => model.handle(req, 'ask'))
  const work = temp('defer-work-')
  try {
    const base = { storeUrl: store.url, modelUrl: m.url, work, tool: o.tool, ...(o.mcpUrl ? { mcpUrl: o.mcpUrl } : {}) }
    const first = await session({ ...base, prompt: 'ask me', resume: false, defer: true })
    const stored = [...egress.parts.keys()].map((k) => JSON.parse(k) as [string, string, string | null])
      .filter(([, sid, sub]) => sid === SESSION_ID && sub === null).flatMap(([p, sid]) => egress.entries({ projectKey: p, sessionId: sid }))
    const second = await session({ ...base, prompt: '', resume: true, defer: false, ...(o.plain ? { plain: true } : {}) })
    return { first, second, model, stored: JSON.stringify(stored) }
  } finally {
    store.close()
    m.close()
  }
}

describe('a deferred call across a container restart (Stage 1, N16), the real CLI', () => {
  it('the resume from the store alone runs the call again through its hook, once; the model sees its result; one answer', async () => {
    const r = await deferThenResume({ tool: 'Read', id: READ_ID, input: { file_path: '/etc/hostname' } })
    expect(r.first.filter((l) => 'hook' in l)).toEqual([{ hook: READ_ID, defer: true }])
    expect(r.first.at(-1)).toMatchObject({ stop: 'tool_deferred', deferred: READ_ID })
    expect(r.stored, "the store holds the CLI's deferral record").toContain('"hook_deferred_tool"')
    expect(r.second.filter((l) => 'hook' in l)).toEqual([{ hook: READ_ID, defer: false }])
    expect(r.second.filter((l) => 'result' in l)).toEqual([{ result: 'answered', stop: 'end_turn', deferred: null }])
    expect(r.model.misses).toEqual([])
  }, 120_000)

  it('the control: a plain "" resume runs the call, then adds an empty turn of its own (a second model call and result)', async () => {
    const r = await deferThenResume({ tool: 'Read', id: READ_ID, input: { file_path: '/etc/hostname' }, plain: true })
    expect(r.second.filter((l) => 'hook' in l)).toEqual([{ hook: READ_ID, defer: false }])
    expect(r.second.filter((l) => 'result' in l).length).toBeGreaterThan(1)
    expect(r.model.misses.length).toBeGreaterThan(0)
  }, 120_000)

  it("an MCP call run again carries the CLI's _meta tool use id", async () => {
    const calls: unknown[] = []
    const mcp = await mcpServer(calls)
    try {
      const r = await deferThenResume({ tool: 'mcp__inhouse__question_ask', id: ASK_ID, input: { question: 'Which?' }, mcpUrl: `${mcp.url}/mcp/` })
      expect(r.first.at(-1)).toMatchObject({ stop: 'tool_deferred', deferred: ASK_ID })
      expect(r.second.filter((l) => 'hook' in l)).toEqual([{ hook: ASK_ID, defer: false }])
      expect(calls).toEqual([expect.objectContaining({ 'claudecode/toolUseId': ASK_ID })])
      expect(r.second.filter((l) => 'result' in l)).toEqual([{ result: 'answered', stop: 'end_turn', deferred: null }])
      expect(r.model.misses).toEqual([])
    } finally {
      mcp.close()
    }
  }, 120_000)

  // The person cancelled instead of answering: they write again in the same chat, more than once. Resumed from the
  // store as it is, the CLI would run the question again first, and answer twice.
  it('a new message after a closed question gets one answer and never runs the question again, nor does the one after', async () => {
    const egress = fakeEgress()
    const store = await storeServer(egress)
    const say = (text: string) => ({ content: [{ type: 'text' as const, text }] })
    const asked: string[] = []
    const scripted = createScriptedModel({
      ask: { turns: [{ content: [{ type: 'text', text: 'Before I ask.' }, { type: 'tool_use', id: ASK_ID, name: 'Read', input: { file_path: '/etc/hostname' } }] }, say('two'), say('three')] },
    })
    const m = await serve(async (req) => {
      if (req.method === 'POST') asked.push(await req.clone().text())
      return scripted.handle(req, 'ask')
    })
    const work = temp('defer-work-')
    try {
      const base = { storeUrl: store.url, modelUrl: m.url, work, tool: 'Read' }
      const first = await session({ ...base, prompt: 'ask me', resume: false, defer: true })
      expect(first.at(-1)).toMatchObject({ deferred: ASK_ID })
      for (const [prompt, answer] of [['never mind', 'two'], ['and again', 'three']] as const) {
        const next = await session({ ...base, prompt, resume: true, defer: false, drop: ASK_ID })
        expect(next).toEqual([{ result: answer, stop: 'end_turn', deferred: null }])
      }
      expect(asked).toHaveLength(3)
      expect(asked.at(-1), 'the conversation is kept').toContain('Before I ask.')
      expect(asked.at(-1)).not.toContain(ASK_ID)
      expect(scripted.misses).toEqual([])
    } finally {
      store.close()
      m.close()
    }
  }, 120_000)
})
