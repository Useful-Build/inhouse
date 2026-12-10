// A session for the kept-process differential test: the real SDK and CLI, the runner's own store adapter, the scripted
// model. Bundled by the test (zod resolved from the runner's node_modules, the SDK external) and run in its own process
// group. KEEP='1': one streaming `query()` takes every prompt in PROMPTS, the next one only after the last one's result,
// as a kept session process does (src/session/core.ts; each message as src/session/kept-input.ts sends it), and never
// ends its input: the test SIGKILLs the group, as the root ends a kept process. KEEP='0': a plain `query()` on PROMPTS'
// one prompt, as a fresh process does.
// Env: STORE_URL, PROMPTS (a JSON array), KEEP, SESSION_ID, RESUME ('1' to resume SESSION_ID from the store), WORK_DIR,
// MAX_TURNS (default 1), and the CLI's own env. Prints one JSON line per result on stdout: the result text, its usage,
// turn count and cost as the SDK reports them, and the checkpoint after it. Each later message starts the adapter's
// next turn first, as core.ts does.
import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { createStoreAdapter } from '../../../src/store/adapter.ts'
;(process.report as typeof process.report & { excludeNetwork: boolean }).excludeNetwork = true

const env = process.env as Record<string, string>
const adapter = createStoreAdapter({ fetch, proxyUrl: env.STORE_URL! })
const cliEnv: Record<string, string> = {}
for (const k of ['PATH', 'HOME', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'DISABLE_AUTOUPDATER']) {
  if (env[k] !== undefined) cliEnv[k] = env[k]
}
const prompts = JSON.parse(env.PROMPTS!) as string[]

let answered!: () => void
const next = () => new Promise<void>((r) => (answered = r))
let gate = Promise.resolve()
async function* kept(): AsyncGenerator<SDKUserMessage, void> {
  for (const [i, text] of prompts.entries()) {
    await gate
    if (i > 0) adapter.beginTurn()
    gate = next()
    yield { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null }
  }
  // Kept: the input stays open after the last prompt, until the group is killed.
  await new Promise<never>(() => {})
}

const q = query({
  prompt: env.KEEP === '1' ? kept() : prompts[0]!,
  options: {
    cwd: env.WORK_DIR!,
    env: cliEnv,
    model: 'claude-sonnet-5-5',
    settingSources: [],
    sessionStore: adapter.store,
    sessionStoreFlush: 'eager',
    // One model call per message: the SDK resets its turn count per message (agent-loop "Turns and budget"), so a kept
    // query's second message must still get its one call, not hit the limit its first one reached.
    maxTurns: Number(env.MAX_TURNS ?? '1'),
    allowedTools: ['Bash'],
    ...(env.RESUME === '1' ? { resume: env.SESSION_ID! } : { sessionId: env.SESSION_ID! }),
  },
})
for await (const m of q) {
  if (m.type === 'result') {
    const checkpoint = await adapter.checkpoint()
    const usage = { input: m.usage.input_tokens, output: m.usage.output_tokens }
    process.stdout.write(`${JSON.stringify({ result: m.subtype === 'success' ? m.result : m.subtype, usage, numTurns: m.num_turns, costUsd: m.total_cost_usd, checkpoint })}\n`)
    answered?.()
  }
}
