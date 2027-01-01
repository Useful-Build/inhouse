// One JSON line per event, allowlisted fields only. Any other field is a type error and is dropped at runtime, so a
// token, secret, key, document, argument, result or upstream body can't reach a log by a field name we didn't list.

export type LogEvent =
  | 'hub_call'
  | 'signin_grant'
  | 'signin_grant_discarded'
  | 'signin_key_missing'
  | 'signin_reencrypt'
  | 'signin_moved'
  | 'signin_emptied'
  | 'hub_config_invalid'
  | 'hub_internal'
  | 'connect_start'
  | 'connect_complete'
  | 'revoke_failed'
  | 'mcp_call'
  | 'hub_codemode'
  | 'hub_delivery'
  | 'hub_connection_list'
  | 'hub_lookup_refused'

export type LogFields = {
  accountId?: string
  tool?: string
  code?: string
  ms?: number
  runId?: string
  requestId?: string
  kid?: string
  generation?: number
  state?: string
  failures?: number
  memberId?: string
  upstreamTool?: string
  parts?: number
  // Code mode, never the code, a query, variables or a result
  codeHash?: string
  calls?: number
  bytes?: number
  outcome?: string
  /** Where a write's lookup failed (errors.ts `lookupError`): fixed words and GraphQL error codes only. */
  step?: string
  /** Which field of our own query an upstream refused (provider.ts `errorPaths`): names from that query's text and list indexes only. */
  path?: string
  /** Whether this code_run had its isolate loaded for it (true) or reused a warm one (false). */
  cold?: boolean
  /** How many connections one list asked. */
  connections?: number
  // The first 12 hex of SHA-256 of a channel id, never the id or the text.
  channelHash?: string
  // A call to a connected server: time in address checks, requests that left, the protocol era, whether a kept session
  // was reused, and (a failed call only) each request's method, fate, status and timing. Never a body or a header.
  dnsMs?: number
  hops?: number
  era?: string
  session?: string
  steps?: string
}

const ALLOWED: readonly (keyof LogFields)[] = [
  'accountId',
  'tool',
  'code',
  'ms',
  'runId',
  'requestId',
  'kid',
  'generation',
  'state',
  'failures',
  'memberId',
  'upstreamTool',
  'parts',
  'codeHash',
  'calls',
  'bytes',
  'outcome',
  'step',
  'path',
  'cold',
  'connections',
  'channelHash',
  'dnsMs',
  'hops',
  'era',
  'session',
  'steps',
]

export function log(event: LogEvent, fields: LogFields = {}): void {
  const line: Record<string, unknown> = { event }
  for (const key of ALLOWED) {
    const value = fields[key]
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') line[key] = value
  }
  const text = JSON.stringify(line)
  // The hub's TEST bundle only (wrangler.hub.jsonc defines the switch "false", so esbuild drops this): every line also
  // goes to a bounded per-isolate queue that entrypoint and SignIn DO boundaries flush into the singleton test-fakes DO
  // (hub/testing/fakes.ts, op `logs`).
  if (__INHOUSE_HUB_TEST__) {
    const g = globalThis as { __inhouseHubTestLogs?: { lines: string[]; dropped: number } }
    const buf = (g.__inhouseHubTestLogs ??= { lines: [], dropped: 0 })
    buf.lines.push(text)
    if (buf.lines.length > 5000) {
      buf.lines.shift()
      buf.dropped++
    }
  }
  console.log(text)
}

/**
 * TEST BUILD ONLY: drains lines queued in this isolate since the last flush so the caller can forward them to the
 * singleton test-fakes DO. Always empty outside the test bundle.
 */
export function drainPendingTestLogs(): string[] {
  if (__INHOUSE_HUB_TEST__) {
    const g = globalThis as { __inhouseHubTestLogs?: { lines: string[]; dropped: number } }
    const buf = g.__inhouseHubTestLogs
    if (buf && buf.lines.length > 0) return buf.lines.splice(0, buf.lines.length)
  }
  return []
}
