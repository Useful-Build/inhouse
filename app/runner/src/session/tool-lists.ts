// The tool servers' check on a kept process's later turns and on a spare's first turn (src/session/keep.ts, spare.ts),
// before the message goes in. The lists themselves are the root's to read (src/server/kept-tools.ts, which says what the
// pinned CLI does): a kept run comes with each server's names now and whether it gained a tool, and a list that lost or
// changed a tool never comes here (the root ends the kept process and the run starts fresh). So a server is connected
// again only when it gained a tool, the CLI doesn't hold it connected, or the CLI lacks a tool the root read now. The
// CLI holding a tool the root didn't read can't be mended here, as a reconnect leaves the model its entry; the root
// catches it first (the CLI's names come with `idle`, `cliTools`), and here it fails the turn before its message, as
// one whose server is down. So does a reconnect that throws: the CLI's list is then unknown. A spare's servers were refused at its
// start-up: every one is connected again.
import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import type { CliTools, ToolListsNow } from '../protocol/local.ts'
import { safeError } from '../safe-error.ts'
import type { ServerDown } from './kept-input.ts'
import type { QueryFn } from './core.ts'

type Controls = Pick<ReturnType<QueryFn>, 'mcpServerStatus' | 'reconnectMcpServer'>
type Log = (entry: Record<string, unknown>) => void

/** What a kept turn does with a server: `ok`, connect it again (and why), or `down` (why the turn can't start). */
export function serverCheck(status: McpServerStatus | undefined, now: { names: readonly string[]; gained: boolean }): { ok: true } | { reconnect: string } | { down: string } {
  if (status?.status !== 'connected') return { reconnect: status?.status ?? 'missing' }
  // The CLI's own list: `tools` absent says nothing of it, so it is read again.
  const held = status.tools?.map((t) => t.name)
  if (held === undefined) return { reconnect: 'names' }
  const read = new Set(now.names)
  if (held.some((n) => !read.has(n))) return { down: 'a tool removed' }
  if (now.gained) return { reconnect: 'gained' }
  if (held.length !== read.size) return { reconnect: 'names' }
  return { ok: true }
}

/**
 * Connects again each server that needs it under the turn's token (`lists`: the root's word on a kept turn, which it
 * always sends; `spare` on a spare's first turn, every server), then names each the turn can't start with, and why.
 * `reconnected` hears how many were connected again (the reconnects that held; one that threw or left its server down
 * fails the turn).
 */
export async function checkTools(q: Controls, names: readonly string[], lists: ToolListsNow | 'spare' | null, log: Log, reconnected?: (n: number) => void): Promise<ServerDown[]> {
  if (lists === null) throw new Error('a kept run came without its tool lists')
  const why = new Map<string, string>()
  const down: ServerDown[] = []
  if (lists === 'spare') for (const n of names) why.set(n, 'spare')
  else {
    const status = new Map((await q.mcpServerStatus()).map((s) => [s.name, s]))
    for (const n of names) {
      const now = lists[n as keyof ToolListsNow]
      if (now === undefined) throw new Error(`the root sent no tool list for ${n}`)
      const c = serverCheck(status.get(n), now)
      if ('reconnect' in c) why.set(n, c.reconnect)
      else if ('down' in c) down.push({ name: n, status: c.down })
    }
  }
  // A server that can't start the turn fails it before its message: no reconnect is worth its wait.
  if (down.length > 0) return down
  const failed = new Set<string>()
  await Promise.all(
    [...why].map(([name, w]) =>
      q.reconnectMcpServer(name).catch((e: unknown) => {
        failed.add(name)
        log({ type: 'mcp_reconnect_failed', server: name, status: w, error: safeError(e) })
      }),
    ),
  )
  if (why.size === 0) {
    reconnected?.(0)
    return []
  }
  const status = new Map((await q.mcpServerStatus()).map((s) => [s.name, s.status]))
  const still = [...why.keys()].filter((n) => failed.has(n) || status.get(n) !== 'connected')
  const back = [...why].filter(([n]) => !still.includes(n))
  reconnected?.(back.length)
  if (back.length > 0) log({ type: 'mcp_reconnected', servers: back.map(([n, w]) => `${n} (${w})`).join(', ') })
  return still.map((n) => ({ name: n, status: failed.has(n) ? 'reconnect failed' : (status.get(n) ?? 'missing') }))
}

/** The CLI's tool names per server (`idle`'s `tools`), from its status: a server whose status lists none is left out. */
export function cliTools(status: readonly McpServerStatus[], servers: readonly string[]): CliTools {
  return Object.fromEntries(status.filter((st) => servers.includes(st.name) && st.tools !== undefined).map((st) => [st.name, st.tools!.map((t) => t.name)]))
}
