// The session's side of a kept query (src/session/keep.ts): its input, one message per turn on one long stream, and the
// tool servers' check at the start of each later turn; and the first turn's check (`serversDown`) beside it.
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { safeError } from '../safe-error.ts'
import type { QueryFn } from './core.ts'

export type KeptInput = {
  /** The query's prompt: every message pushed, in order, until `done` settles (the SDK then ends the query). */
  readonly stream: AsyncIterable<SDKUserMessage>
  push(text: string): void
}

export function keptInput(done: Promise<void>): KeptInput {
  const queue: string[] = []
  let wake: (() => void) | null = null
  let over = false
  void done.then(() => {
    over = true
    wake?.()
  })
  return {
    push(text) {
      queue.push(text)
      wake?.()
    },
    stream: (async function* () {
      for (;;) {
        // As text blocks: the CLI stores a string prompt that way, so a kept turn's entry is the one a fresh process writes.
        while (queue.length > 0 && !over) yield { type: 'user', message: { role: 'user', content: [{ type: 'text', text: queue.shift()! }] }, parent_tool_use_id: null } satisfies SDKUserMessage
        if (over) return
        await new Promise<void>((r) => (wake = r))
        wake = null
      }
    })(),
  }
}

/**
 * A later turn's tool servers: each is connected again under the new turn's token, so its tool list is the one this
 * turn's grant gives (the connections a person switched off, a tool added since) and not the last turn's; then each
 * that still isn't connected, with its status. A reconnect that throws leaves its server down.
 */
export async function keptServersDown(q: Pick<ReturnType<QueryFn>, 'mcpServerStatus' | 'reconnectMcpServer'>, names: readonly string[], log: (entry: Record<string, unknown>) => void): Promise<ServerDown[]> {
  await Promise.all(names.map((name) => q.reconnectMcpServer(name).catch((e: unknown) => log({ type: 'mcp_reconnect_failed', server: name, status: 'kept', error: safeError(e) }))))
  const after = new Map((await q.mcpServerStatus()).map((s) => [s.name, s.status]))
  return names.filter((n) => after.get(n) !== 'connected').map((n) => ({ name: n, status: after.get(n) ?? 'missing' }))
}

/**
 * The run's MCP servers that aren't connected once the CLI's MCP startup wait is over, each given one reconnect first;
 * each with its status. The pinned CLI (2.1.328, `MCP_CONNECTION_NONBLOCKING=0`) ends that wait on a server's failed
 * connect, starts the turn without the server's tools and retries it unawaited, so the model answers without them.
 * `initializationResult()` settles only after the wait. Seen with the real CLI against a stub server: one down at
 * startup and up again connects on its reconnect; one still down makes the reconnect throw at once; one still
 * connecting at the wait's cap (`pending`) has its reconnect wait up to the CLI's `MCP_TIMEOUT` (30 s), then throw.
 */
export async function serversDown(q: Pick<ReturnType<QueryFn>, 'initializationResult' | 'mcpServerStatus' | 'reconnectMcpServer'>, names: readonly string[], log: (entry: Record<string, unknown>) => void, onInit?: () => void): Promise<ServerDown[]> {
  await q.initializationResult()
  onInit?.()
  const statusOf = async () => new Map((await q.mcpServerStatus()).map((s) => [s.name, s.status]))
  const atStart = await statusOf()
  const down = names.filter((n) => atStart.get(n) !== 'connected')
  if (down.length === 0) return []
  await Promise.all(down.map((name) => q.reconnectMcpServer(name).catch((e: unknown) => log({ type: 'mcp_reconnect_failed', server: name, status: atStart.get(name) ?? 'missing', error: safeError(e) }))))
  const after = await statusOf()
  return down.filter((n) => after.get(n) !== 'connected').map((n) => ({ name: n, status: after.get(n) ?? 'missing' }))
}

/** A run's MCP server that isn't connected after its reconnect, and its status then (`missing`: the SDK doesn't list it). */
export type ServerDown = { name: string; status: string }

/** The servers down as the log and the end's message name them: `name (status)`, comma-separated. */
export const named = (down: readonly ServerDown[]) => down.map((d) => `${d.name} (${d.status})`).join(', ')
