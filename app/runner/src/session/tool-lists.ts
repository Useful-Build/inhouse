// The tool servers' lists on a kept process's later turns and on a spare's first turn (src/session/keep.ts, spare.ts).
// What the pinned CLI (2.1.328) does, read in its code and seen against a stub server (test/run/kept-tools.test.ts):
// - a server connected once keeps its tool list until it is reconnected, and makes no request between turns; its
//   connection is stateless HTTP (no session id), so the next turn's calls go out under that turn's token as they are;
// - its control loop awaits each `mcp_reconnect` before it reads the next, so servers reconnect one after another, each
//   `initialize`, `notifications/initialized`, then `tools/list` beside a GET: 3 requests in a row through the proxy
//   and the Worker (4 without `MCP_PROTOCOL_NEGOTIATION=legacy`, src/session/env.ts);
// - once reconnected, the CLI runs only the server's new list (a tool connected since is announced to the model; a call
//   to one switched off is refused before any request), but the model's request keeps the earlier turns' tool entries.
// So a later turn reads every server's list itself, side by side (one `tools/list` each, as the turn: the proxy adds
// its token), and reconnects only a server whose list may differ from the one the CLI holds. A spare's servers were
// refused at its start-up, so its first turn reconnects them all, and reads the lists beside that for the next turn.
import { createHash } from 'node:crypto'
import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import type { Fetch } from '../store/adapter.ts'
import { safeError } from '../safe-error.ts'
import { canonical } from './keep.ts'
import type { ServerDown } from './kept-input.ts'
import { mcpServerUrls, type McpServerName } from './mcp-servers.ts'
import type { QueryFn } from './core.ts'

/** How long a list read may take: the CLI's own connect wait (`MCP_CONNECT_TIMEOUT_MS`, src/session/env.ts). */
export const LIST_READ_TIMEOUT_MS = 15_000

/** One server's list as read now: its tool names and a hash of the whole list (names, words, schemas, marks). */
export type ListRead = { names: string[]; hash: string } | { unread: string }

type Controls = Pick<ReturnType<QueryFn>, 'mcpServerStatus' | 'reconnectMcpServer'>
type Log = (entry: Record<string, unknown>) => void

/** One `tools/list` through the proxy, as the turn. Anything but a list is `unread`, and the server is reconnected. */
async function readList(fetch: Fetch, url: string, signal: AbortSignal): Promise<ListRead> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      signal,
    })
  } catch (e) {
    return { unread: safeError(e) }
  }
  if (res.status !== 200 || !(res.headers.get('content-type') ?? '').startsWith('application/json')) {
    await res.body?.cancel()
    return { unread: `status ${res.status}` }
  }
  let tools: unknown
  try {
    tools = ((await res.json()) as { result?: { tools?: unknown } } | null)?.result?.tools
  } catch (e) {
    return { unread: safeError(e) }
  }
  if (!Array.isArray(tools)) return { unread: 'no list' }
  const names = tools.map((t) => (t as { name?: unknown } | null)?.name)
  if (!names.every((n): n is string => typeof n === 'string')) return { unread: 'a tool with no name' }
  return { names, hash: createHash('sha256').update(canonical(tools)).digest('hex') }
}

/**
 * Why a server is reconnected, or null when the CLI's list is the one the server gives now: the CLI says it is
 * connected, its tool names are the ones read now (a tool switched off or connected since shows here, against the CLI's
 * own list), and the whole list hashes as the one read the last time this server was listed for the CLI (a changed
 * description or schema shows here).
 */
export function whyReconnect(status: McpServerStatus | undefined, read: ListRead, known: string | undefined): string | null {
  if (status?.status !== 'connected') return status?.status ?? 'missing'
  if ('unread' in read) return 'unread'
  if (known === undefined) return 'unknown'
  if (known !== read.hash) return 'changed'
  const held = status.tools?.map((t) => t.name).sort()
  const now = [...read.names].sort()
  if (held === undefined || held.length !== now.length || held.some((n, i) => n !== now[i])) return 'names'
  return null
}

export class ToolLists {
  readonly #fetch: Fetch
  readonly #urls: Record<McpServerName, string>
  readonly #log: Log
  /** Each server's list hash as read just before the CLI last listed it. */
  #known = new Map<string, string>()
  #first: Promise<Map<string, ListRead>> | null = null

  constructor(io: { fetch: Fetch; proxyUrl: string }, log: Log) {
    this.#fetch = io.fetch
    this.#urls = mcpServerUrls(io.proxyUrl)
    this.#log = log
  }

  async #read(names: readonly string[], signal: AbortSignal): Promise<Map<string, ListRead>> {
    const cut = AbortSignal.any([signal, AbortSignal.timeout(LIST_READ_TIMEOUT_MS)])
    const reads = await Promise.all(names.map(async (n) => [n, await readList(this.#fetch, this.#urls[n as McpServerName], cut)] as const))
    return new Map(reads)
  }

  #learn(reads: Map<string, ListRead>) {
    for (const [name, read] of reads) {
      if ('unread' in read) {
        this.#known.delete(name)
        this.#log({ type: 'mcp_list_unread', server: name, why: read.unread })
      } else this.#known.set(name, read.hash)
    }
  }

  /**
   * A kept process's first turn, before its query starts the CLI: the lists read now, in the background, are what the
   * next turn compares with (read before the CLI's own connect lists them, so a change in between is caught then).
   */
  readFirst(names: readonly string[], signal: AbortSignal): void {
    this.#first = this.#read(names, signal)
  }

  /**
   * Before a later turn's message goes in (`spare`: a spare's first turn, every server reconnected): each server whose
   * list may differ is connected again under the turn's token; then each still not connected, with its status. A
   * reconnect that throws leaves its server down. `reconnected` hears how many were.
   */
  async check(q: Controls, names: readonly string[], opts: { signal: AbortSignal; spare: boolean; reconnected?: (n: number) => void }): Promise<ServerDown[]> {
    const first = this.#first
    this.#first = null
    if (first !== null) this.#learn(await first)
    const reading = this.#read(names, opts.signal)
    let status: Map<string, McpServerStatus> | null = null
    const why = new Map<string, string>()
    if (opts.spare) for (const n of names) why.set(n, 'spare')
    else {
      const [reads, held] = await Promise.all([reading, q.mcpServerStatus()])
      status = new Map(held.map((s) => [s.name, s]))
      for (const n of names) {
        const w = whyReconnect(status.get(n), reads.get(n)!, this.#known.get(n))
        if (w !== null) why.set(n, w)
      }
    }
    await Promise.all([...why].map(([name, w]) => q.reconnectMcpServer(name).catch((e: unknown) => this.#log({ type: 'mcp_reconnect_failed', server: name, status: w, error: safeError(e) }))))
    this.#learn(await reading)
    opts.reconnected?.(why.size)
    if (why.size > 0) {
      this.#log({ type: 'mcp_reconnected', servers: [...why].map(([n, w]) => `${n} (${w})`).join(', ') })
      status = new Map((await q.mcpServerStatus()).map((s) => [s.name, s]))
    }
    return names.filter((n) => status!.get(n)?.status !== 'connected').map((n) => ({ name: n, status: status!.get(n)?.status ?? 'missing' }))
  }
}
