// The session's side of a kept query (src/session/keep.ts): its input, one message per turn on one long stream, and the
// tool servers' check at the start of each later turn.
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { safeError } from '../safe-error.ts'
import type { QueryFn, ServerDown } from './core.ts'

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
 * that still isn't connected, as `name (status)`. A reconnect that throws leaves its server down.
 */
export async function keptServersDown(q: Pick<ReturnType<QueryFn>, 'mcpServerStatus' | 'reconnectMcpServer'>, names: readonly string[], log: (entry: Record<string, unknown>) => void): Promise<ServerDown[]> {
  await Promise.all(names.map((name) => q.reconnectMcpServer(name).catch((e: unknown) => log({ type: 'mcp_reconnect_failed', server: name, status: 'kept', error: safeError(e) }))))
  const after = new Map((await q.mcpServerStatus()).map((s) => [s.name, s.status]))
  return names.filter((n) => after.get(n) !== 'connected').map((n) => ({ name: n, status: after.get(n) ?? 'missing' }))
}
