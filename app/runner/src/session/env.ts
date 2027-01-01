// The whole environment a session process (and so the CLI and Bash under it) sees. Built here and nowhere else.
// It has no token, no key and no secret: every credentialed call goes to the root's loopback proxy, which finds the
// caller's OS user and adds that run's token. The function takes no token, so it can't put one in.
import { HELPER_ENV } from '../guards/agents.ts'
import { userPaths } from '../guards/paths.ts'
import type { SessionUser } from './seam.ts'

/** The CLI wants an API key to be set; the proxy drops it and the Worker's egress adds the real one. Not a secret. */
export const PLACEHOLDER_API_KEY = 'inhouse-proxy-adds-credentials'

/**
 * The prompt cache lifetime the CLI asks the API for: one hour, for the main conversation and for the helpers it runs.
 * With an API key the CLI's default is five minutes, so a follow-up after a short pause would read the whole prompt again
 * at full price. A write costs 2 times the input price (5 minutes: 1.25), a read stays cheap. The model route prices the
 * request at the 1 hour write rate and lets the `extended-cache-ttl` beta through (server/model/request.ts,
 * server/egress/http.ts). Both variables take `5m` or `1h` and need CLI 2.1.242 or later (the pinned CLI is 2.1.354); the
 * CLI ignores any other value, so an edit here is checked by runner/test/run/prompt-cache.test.ts against the real CLI.
 * Docs: code.claude.com/docs/en/prompt-caching ("Choose the TTL yourself"), read 2026-12-10. To turn it off, remove both.
 */
export const PROMPT_CACHE_ENV = {
  CLAUDE_CODE_PROMPT_CACHE_TTL: '1h',
  CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: '1h',
} as const

export function proxyBaseUrl(proxyPort: number): string {
  return `http://127.0.0.1:${proxyPort}`
}

/**
 * `extraCaCerts`: the intercept CA the image's entrypoint found (its path, from the root's own NODE_EXTRA_CA_CERTS), so
 * the CLI and Node in the session trust Cloudflare's HTTPS intercept too. A path, not a secret.
 */
export function sessionEnv(user: SessionUser, proxyPort: number, extraCaCerts?: string): Record<string, string> {
  const proxy = proxyBaseUrl(proxyPort)
  return {
    ...(extraCaCerts ? { NODE_EXTRA_CA_CERTS: extraCaCerts } : {}),
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: user.home,
    // Temp files stay in the user's own 0700 folder, never in the shared /tmp (the guards deny /tmp to Read). It's the
    // one the host makes for the pool user (guards/paths.ts), named by the user and not the chat id, so it's short for
    // any chat id: the sandbox keeps its bridge sockets in it, and a Unix socket path holds 107 bytes. Sandboxed Bash
    // gets `$TMPDIR/claude-<uid>` as its own `$TMPDIR` (the engine's docs, CLAUDE_CODE_TMPDIR).
    TMPDIR: userPaths(user.user).tmp,
    // matplotlib's config and font cache: its default is under HOME, which Bash may only read, so without this
    // every chart prints a warning and builds the font cache again. In the user's own temp folder, which Bash writes and
    // the release wipes; matplotlib makes the folder.
    MPLCONFIGDIR: `${userPaths(user.user).tmp}/matplotlib`,
    USER: user.user,
    LOGNAME: user.user,
    LANG: 'C.UTF-8',
    // The model base URL: the proxy's model route.
    ANTHROPIC_BASE_URL: `${proxy}/model`,
    ANTHROPIC_API_KEY: PLACEHOLDER_API_KEY,
    // The session's own adapters (the session store, file saves, the inhouse MCP URL) build their URLs from this.
    INHOUSE_PROXY_URL: proxy,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // Claude Code's commit and PR workflow text and the git status snapshot are for coding agents; this agent works in
    // a brand's apps, and the text would sit in Bash's description on every call (env-vars page, read 2026-12-12).
    CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: '1',
    DISABLE_AUTOUPDATER: '1',
    // When a model's safety check declines a request, the CLI would ask an older model it picks itself (Opus 4.8 for Opus
    // 5.6, say). The turn may not call that model, so the person would read the Worker's 403. Off, the turn ends as
    // declined, after the CLI's one more try on the same model (env-vars and model-config pages, read 2027-01-01).
    CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1',
    ...PROMPT_CACHE_ENV,
    // Wait for `inhouse` and `apps` MCP servers to finish connecting before turn 0. The runner passes prompts as a
    // stream (`--input-format stream-json`), where the CLI defaults to non-blocking MCP startup and `inhouse` marks
    // only a few tools to load up front using per-tool metadata (the rest are deferred); without this, a slow connect
    // drops every `mcp__inhouse__*` tool from turn 0.
    // Both are on the env-vars page (code.claude.com/docs/en/env-vars, read 2026-12-21): `MCP_CONNECT_TIMEOUT_MS` is how
    // long blocking startup waits for the connection batch before it snapshots the tool list (default 5000), and applies
    // with `MCP_CONNECTION_NONBLOCKING=0`. Recheck both on an SDK bump (pinned: CLI 2.1.354, agent SDK 0.3.354).
    MCP_CONNECTION_NONBLOCKING: '0',
    MCP_CONNECT_TIMEOUT_MS: '15000',
    // Every server here speaks the 2025 handshake (`initialize`), so the CLI's probe for the 2026-07-28 revision
    // (`server/discover`, answered "method not found") is one more request in a row on every connect: `legacy` skips it.
    // And no discovery cache: a server's tools are always the ones its own connect listed, never a cached list
    // (src/session/tool-lists.ts relies on it). Both on the env-vars page (read 2026-12-10; CLI 2.1.221 or later).
    MCP_PROTOCOL_NEGOTIATION: 'legacy',
    MCP_DISCOVERY_CACHE: '0',
    // The helpers' caps, the foreground switches and the MCP tool timeout (src/guards/agents.ts).
    ...HELPER_ENV,
  }
}
