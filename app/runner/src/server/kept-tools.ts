// The tool servers' lists across a kept process's turns (`SESSION_KEEP`, src/server/kept.ts), read by the root with the
// run's token (the egress's `/mcp/`, `/hub/` and `/actions/`, as the proxy would for the session), so it can decide
// before the run goes to the kept process. What the pinned CLI (2.1.328) does, read in its code and seen against a
// stub server (test/run/kept-tools.test.ts):
// - a server connected once keeps its tool list until it is reconnected, and makes no request between turns; its
//   connection is stateless HTTP, so the next turn's calls go out under that turn's token as they are;
// - its control loop awaits each `mcp_reconnect` before it reads the next, so servers reconnect one after another, each
//   `initialize`, `notifications/initialized`, then `tools/list` beside a GET: 3 requests in a row through the proxy
//   and the Worker (src/session/env.ts `MCP_PROTOCOL_NEGOTIATION`);
// - once reconnected, the CLI runs only the server's new list and announces a tool connected since to the model, but
//   the model's request keeps every tool entry the earlier turns sent as it was: a tool gone stays listed, and a tool
//   whose description or schema changed keeps the old one.
// So a list that only gained tools is connected again on the kept process (src/session/tool-lists.ts), and a list that
// lost a tool or changed one ends the kept process: the run starts a fresh one, whose model sees the list as it is. A
// list that can't be read can't show it did neither, so it ends it too.
import { createHash } from 'node:crypto'
import { canonical } from '../session/keep.ts'
import { MCP_SERVER_PATHS, mcpServerNames, type McpServerName } from '../session/mcp-servers.ts'
import type { ToolListsNow } from '../protocol/local.ts'
import { safeError } from '../safe-error.ts'
import type { PushFetch } from './pusher.ts'

/** How long a list read may take: the CLI's own connect wait (`MCP_CONNECT_TIMEOUT_MS`, src/session/env.ts). */
export const LIST_READ_TIMEOUT_MS = 15_000
/** The most tool names one server's list may give (a brand's 20 connections of up to 500 tools each), and a name's length. */
export const LIST_NAMES_MAX = 10_000
const TOOL_NAME_MAX = 200

/** One server's list as read: each tool's name and a hash of its whole entry (words, schemas, marks). */
export type ListOk = { tools: Record<string, string> }
export type ListRead = ListOk | { unread: string }
export type ListReads = Partial<Record<McpServerName, ListRead>>
/** The lists a kept process's CLI was last given (read just before it listed them), per server. */
export type KeptLists = Partial<Record<McpServerName, ListOk>>

/** One `tools/list` on the egress with the run's token. Anything but a list is `unread`. */
async function readList(fetch: PushFetch, url: string, token: string, tokenHeader: string, signal: AbortSignal): Promise<ListRead> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', [tokenHeader]: token },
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
  let result: { tools?: unknown; nextCursor?: unknown } | undefined
  try {
    result = ((await res.json()) as { result?: { tools?: unknown; nextCursor?: unknown } } | null)?.result
  } catch (e) {
    return { unread: safeError(e) }
  }
  // The egress's routes give their whole list on one page: a cursor means the rest wasn't read.
  if (result?.nextCursor !== undefined) return { unread: 'paged list' }
  const list = result?.tools
  if (!Array.isArray(list)) return { unread: 'no list' }
  if (list.length > LIST_NAMES_MAX) return { unread: 'too many tools' }
  const tools: Record<string, string> = Object.create(null) as Record<string, string>
  for (const t of list as unknown[]) {
    const name = (t as { name?: unknown } | null)?.name
    if (typeof name !== 'string' || name.length < 1 || name.length > TOOL_NAME_MAX) return { unread: 'a tool name out of bounds' }
    if (name in tools) return { unread: 'a tool listed twice' }
    tools[name] = createHash('sha256').update(canonical(t)).digest('hex')
  }
  return { tools }
}

/** Each server's list, read side by side; cut by `signal` or after `timeoutMs`. */
export async function readLists(io: { fetch: PushFetch; egressUrl: string; token: string; tokenHeader: string }, servers: readonly McpServerName[], signal: AbortSignal, timeoutMs = LIST_READ_TIMEOUT_MS): Promise<ListReads> {
  const base = io.egressUrl.replace(/\/$/, '')
  const cut = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  const reads = await Promise.all(servers.map(async (s) => [s, await readList(io.fetch, `${base}${MCP_SERVER_PATHS[s]}`, io.token, io.tokenHeader, cut)] as const))
  return Object.fromEntries(reads)
}

/** The lists read that can be a kept process's next baseline (a server whose read failed has none). */
export function keptLists(reads: ListReads): KeptLists {
  return Object.fromEntries(Object.entries(reads).filter((e): e is [McpServerName, ListOk] => !('unread' in e[1])))
}

/**
 * What a kept turn does with its servers' lists now, against the ones the kept process's CLI was last given:
 * `{ fresh }` (why the kept process is ended and the run starts a fresh one: a server's list lost a tool or changed
 * one, couldn't be read, or has no baseline), else `{ lists }` (each server's names now, and whether it gained a tool:
 * the session connects that one again).
 */
export function keptTurnLists(before: KeptLists, now: ListReads, servers: readonly McpServerName[]): { fresh: string } | { lists: ToolListsNow } {
  const lists: ToolListsNow = {}
  for (const s of servers) {
    const read = now[s]
    const was = before[s]
    if (read === undefined || 'unread' in read) return { fresh: `${s}: list unread` }
    if (was === undefined) return { fresh: `${s}: no baseline` }
    for (const [name, hash] of Object.entries(was.tools)) {
      if (!(name in read.tools)) return { fresh: `${s}: a tool removed` }
      if (read.tools[name] !== hash) return { fresh: `${s}: a tool changed` }
    }
    const names = Object.keys(read.tools)
    lists[s] = { names, gained: names.length > Object.keys(was.tools).length }
  }
  return { lists }
}

/**
 * One run's reads of its tool servers' lists, with its token: a kept turn's (`kept`, before its message), or the
 * baseline of a run whose process may be kept (`baseline`, once its CLI has connected them: the reads wait on the CLI,
 * never the other way round, and come before the run's end closes the routes). `settled` is what the process keeps.
 */
export class RunLists {
  #reads: Promise<ListReads> | null = null
  readonly #cut = new AbortController()
  readonly #servers: McpServerName[]
  readonly #io: { fetch: PushFetch; egressUrl: string; tokenHeader: string }
  constructor(io: { fetch: PushFetch; egressUrl: string; tokenHeader: string }, actions: boolean) {
    this.#io = io
    this.#servers = mcpServerNames(actions)
  }

  #read(token: string): Promise<ListReads> {
    return readLists({ ...this.#io, token }, this.#servers, this.#cut.signal)
  }

  /** A kept turn: the lists now, against the ones the kept process's CLI was last given (`keptTurnLists`). */
  async kept(token: string, before: KeptLists): Promise<{ fresh: string } | { lists: ToolListsNow }> {
    const reads = await this.#read(token)
    this.#reads = Promise.resolve(reads)
    return keptTurnLists(before, reads, this.#servers)
  }

  /** Starts the baseline read, unless this run's lists were read (or are being read) for its process. */
  baseline(token: string): void {
    this.#reads ??= this.#read(token)
  }

  /** The run moved to a fresh process: its lists are that one's, read once its CLI is up. */
  forget(): void {
    this.#reads = null
  }

  /** The lists the run's process keeps (none read: none, and its next turn starts fresh). */
  async settled(): Promise<KeptLists> {
    return this.#reads === null ? {} : keptLists(await this.#reads)
  }

  /** A stop: the reads in flight end at once, unread. */
  cut(): void {
    this.#cut.abort()
  }
}
