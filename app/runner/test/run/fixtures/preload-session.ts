// A session for the preload test: the real SDK and CLI against the scripted model, with one MCP server `apps` over HTTP,
// set up as the runner does (blocking MCP start, the apps tools allowed). Prints the result line.
// Env: PROMPT, WORK_DIR, MCP_URL, and the CLI's own (HOME, CLAUDE_CONFIG_DIR, ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY, ...).
import { query } from '@anthropic-ai/claude-agent-sdk'

const env = process.env as Record<string, string>
const cliEnv: Record<string, string> = { MCP_CONNECTION_NONBLOCKING: '0', MCP_CONNECT_TIMEOUT_MS: '15000' }
for (const k of ['PATH', 'HOME', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'DISABLE_AUTOUPDATER', 'CLAUDE_CODE_PROMPT_CACHE_TTL']) {
  if (env[k] !== undefined) cliEnv[k] = env[k]
}

const q = query({
  prompt: env.PROMPT!,
  options: {
    cwd: env.WORK_DIR!,
    env: cliEnv,
    model: 'claude-sonnet-5-6',
    settingSources: [],
    permissionMode: 'dontAsk',
    allowedTools: ['mcp__apps'],
    mcpServers: { apps: { type: 'http' as const, url: env.MCP_URL! } },
  },
})
for await (const m of q) {
  if (m.type === 'result') process.stdout.write(`${JSON.stringify({ result: m.subtype === 'success' ? m.result : m.subtype })}\n`)
}
