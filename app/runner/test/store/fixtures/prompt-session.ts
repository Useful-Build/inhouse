// A session for the system prompt test: the real SDK and CLI with the runner's own options (src/session/core.ts
// `baseOptions`) and store adapter, over the scripted model. Prints one JSON line: the result text.
// Env: as eager-session.ts, plus SYSTEM_PROMPT, and RECORDED ('1': the prompt as a bare string, which the CLI records in
// the transcript, as sessions stored before the runner opted out hold it).
import { query } from '@anthropic-ai/claude-agent-sdk'
import { baseOptions } from '../../../src/session/core.ts'
import { createStoreAdapter } from '../../../src/store/adapter.ts'
;(process.report as typeof process.report & { excludeNetwork: boolean }).excludeNetwork = true

const env = process.env as Record<string, string>
const adapter = createStoreAdapter({ fetch, proxyUrl: env.STORE_URL! })
const cliEnv: Record<string, string> = {}
for (const k of ['PATH', 'HOME', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'DISABLE_AUTOUPDATER']) {
  if (env[k] !== undefined) cliEnv[k] = env[k]
}
const config = {
  model: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5', effort: 'low', maxTurns: 5, maxBudgetUsd: 1,
  systemPrompt: env.SYSTEM_PROMPT!, sessionId: env.SESSION_ID!, resume: env.RESUME === '1',
} as Parameters<typeof baseOptions>[0]
const options = baseOptions(config, env.WORK_DIR!, cliEnv, new AbortController(), adapter.store)
const q = query({ prompt: env.PROMPT!, options: env.RECORDED === '1' ? { ...options, systemPrompt: env.SYSTEM_PROMPT! } : options })
for await (const m of q) {
  if (m.type === 'result') process.stdout.write(`${JSON.stringify({ result: m.subtype === 'success' ? m.result : m.subtype })}\n`)
}
