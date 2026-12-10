// A session for the prompt cache test: the real SDK and CLI against the scripted model, nothing else. It hands the CLI
// the whole environment it was started with, so the test decides which cache variables the CLI sees. Prints one JSON line
// for the result.
import { query } from '@anthropic-ai/claude-agent-sdk'

const env = process.env as Record<string, string>
const q = query({ prompt: 'Say hello.', options: { cwd: env.WORK_DIR!, env, model: 'claude-sonnet-5-5', settingSources: [], permissionMode: 'dontAsk', allowedTools: ['Read'] } })
for await (const m of q) {
  if (m.type === 'result') process.stdout.write(`${JSON.stringify({ subtype: m.subtype, is_error: m.is_error })}\n`)
}
