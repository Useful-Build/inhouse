// A spare for the start-up proof (test/store/spare-startup.test.ts): the real SDK's `startup()` and CLI, with the
// runner's own store adapter, tool servers (src/session/mcp-servers.ts), first-turn reconnect (src/session/tool-lists.ts)
// and prompt (src/session/core.ts `streamingPrompt`), every call through GATE_URL, which stands in for the root's proxy.
// With PRESTART=1 the first turn checks its servers against unchanged lists (`checkTools`) instead of connecting them all.
// Prints `{"warm":true}` once `startup()` has resolved, then waits for a line on stdin (the turn's token is set), then
// runs PROMPT on the warm query as the spare's first turn does and prints the servers still down, the result and the
// checkpoint. Env: GATE_URL, PROMPT, SESSION_ID, WORK_DIR, ACTIONS, PRESTART, RESUME, and the CLI's own (PATH, HOME, CLAUDE_CONFIG_DIR,
// ANTHROPIC_API_KEY).
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { startup } from '@anthropic-ai/claude-agent-sdk'
import { createStoreAdapter } from '../../../src/store/adapter.ts'
import { streamingPrompt } from '../../../src/session/core.ts'
import { checkTools, connectSpare } from '../../../src/session/tool-lists.ts'
import { mcpServers } from '../../../src/session/mcp-servers.ts'
;(process.report as typeof process.report & { excludeNetwork: boolean }).excludeNetwork = true

const env = process.env as Record<string, string>
const out = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`)
const gate = env.GATE_URL!
const adapter = createStoreAdapter({ fetch, proxyUrl: gate })
// The session env's CLI keys (src/session/env.ts), the model and tool servers behind the gate.
const cliEnv: Record<string, string> = {
  PATH: env.PATH!,
  HOME: env.HOME!,
  CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR!,
  ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY!,
  ANTHROPIC_BASE_URL: `${gate}/model`,
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
  MCP_CONNECTION_NONBLOCKING: '0',
  MCP_CONNECT_TIMEOUT_MS: '15000',
}
// ACTIONS=1: the write tools' server too, so a first turn connects three (the most a run has).
const servers = mcpServers(gate, env.ACTIONS === '1')!
const warm = await startup({
  options: {
    cwd: env.WORK_DIR!,
    env: cliEnv,
    model: 'claude-sonnet-5-6',
    settingSources: [],
    permissionMode: 'dontAsk',
    allowedTools: ['mcp__inhouse'],
    mcpServers: servers,
    sessionStore: adapter.store,
    sessionStoreFlush: 'eager',
    // RESUME=1: a resumed spare's, whose start-up loads the chat's transcript from the store.
    ...(env.RESUME === '1' ? { resume: env.SESSION_ID! } : { sessionId: env.SESSION_ID! }),
    maxTurns: 1,
  },
})
out({ warm: true })
await once(createInterface({ input: process.stdin }), 'line')

let toolsChecked!: (ok: boolean) => void
const ready = new Promise<boolean>((r) => (toolsChecked = r))
let endInput!: () => void
const done = new Promise<void>((r) => (endInput = r))
const q = warm.query(streamingPrompt(env.PROMPT!, done, ready))
// PRESTART=1: the servers connected at start-up under a prestart token, and the root's lists now are as they were then
// (the gate lists one tool, `note`, on each): the first turn checks them as a spare's first turn does.
const lists = Object.fromEntries(Object.keys(servers).map((n) => [n, { names: ['note'], gained: false }]))
const down = env.PRESTART === '1' ? await checkTools(q, Object.keys(servers), lists, (e) => out({ log: e }), undefined, true) : await connectSpare(q, servers, (e) => out({ log: e }))
out({ down })
toolsChecked(down.length === 0)
let result: string | null = null
for await (const m of q) {
  if (m.type !== 'result') continue
  endInput()
  result = m.subtype === 'success' ? m.result : m.subtype
}
if (result === null) throw new Error('the query ended without a result')
// As the session checkpoints: only after the query stream has ended and every transcript flush it started has landed.
out({ result, checkpoint: await adapter.checkpoint() })
process.exit(0)
