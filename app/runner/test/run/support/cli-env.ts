// What a real-SDK fixture passes its CLI from its own environment: an allow-list, and the fixture's own settings.
export function cliEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const k of ['PATH', 'HOME', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'DISABLE_AUTOUPDATER', 'CLAUDE_CODE_PROMPT_CACHE_TTL']) {
    if (process.env[k] !== undefined) env[k] = process.env[k]!
  }
  return { ...env, ...extra }
}
