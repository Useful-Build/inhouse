// A session for the output-limit test (S-45 round 1): the real SDK and CLI against the scripted model, nothing else.
// Prints one JSON line per assistant message and one for the result, and one when the SDK throws after an error result.
// Env: PATH, HOME, CLAUDE_CONFIG_DIR, ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY, the CLI's quiet switches, WORK_DIR.
import { query } from '@anthropic-ai/claude-agent-sdk'

const env = process.env as Record<string, string>
const cliEnv: Record<string, string> = {}
for (const k of ['PATH', 'HOME', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'DISABLE_AUTOUPDATER']) {
  if (env[k] !== undefined) cliEnv[k] = env[k]
}
const out = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`)

const q = query({ prompt: 'Write the long answer.', options: { cwd: env.WORK_DIR!, env: cliEnv, model: 'claude-sonnet-5-5', settingSources: [], permissionMode: 'dontAsk', allowedTools: ['Read'] } })
try {
  for await (const m of q) {
    if (m.type === 'assistant') out({ assistant: m.message.content, ...(m.error === undefined ? {} : { error: m.error }) })
    if (m.type === 'result') out({ result: { subtype: m.subtype, is_error: m.is_error, terminal_reason: m.terminal_reason } })
  }
} catch (e) {
  out({ threw: e instanceof Error ? e.message : String(e) })
}
