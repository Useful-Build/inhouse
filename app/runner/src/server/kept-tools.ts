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
// lost a tool or changed one (or lacks one the CLI said it held at its `idle`) ends the kept process: the run starts a
// fresh one, whose model sees the list as it is. A list that can't be read (twice) can't show it did neither, so it
// ends it too. A list the egress marks short (`_meta` `inhouse/partial`: the hub left a connection out for now) is read
// once more; still short, it is still a list, but a tool it lacks is unknown rather than removed (the hub checks every
// call, so a tool kept listed grants nothing), and it is never a shortcut's baseline: the next turn reads its lists
// again (shared/list-cut.ts `PARTIAL_LIST_META`).
import { createHash } from 'node:crypto'
import { canonical } from '../session/keep.ts'
import { MCP_SERVER_PATHS, mcpServerNames, type McpServerName } from '../session/mcp-servers.ts'
import type { CliTools, ToolListsNow } from '../protocol/local.ts'
import { safeError } from '../safe-error.ts'
import { jsonDepth, type KeptFreshWhy } from '../../../shared/protocol/index.ts'
import type { PushFetch } from './pusher.ts'

/**
 * The `_meta` key on a `tools/list` answer the egress marks short (shared/list-cut.ts `PARTIAL_LIST_META`, which the
 * runner image doesn't carry; test/run/kept-lists.test.ts builds its answers with that one, so the two can't drift).
 */
const PARTIAL_LIST_META = 'inhouse/partial'

/** How long a list read may take: the CLI's own connect wait (`MCP_CONNECT_TIMEOUT_MS`, src/session/env.ts). */
export const LIST_READ_TIMEOUT_MS = 15_000
/** The most tool names one server's list may give (a brand's 20 connections of up to 500 tools each), and a name's length. */
export const LIST_NAMES_MAX = 10_000
const TOOL_NAME_MAX = 200
/** How deep one tool's entry may nest (its schema): far past any real schema, well inside the hash's recursion. */
export const TOOL_DEPTH_MAX = 256

/**
 * One server's list as read: each tool's name and a hash of its whole entry (words, schemas, marks); `partial` when the
 * egress said the list is short of a connection it couldn't read now.
 */
export type ListOk = { tools: Record<string, string>; partial?: true }
export type ListRead = ListOk | { unread: string }
export type ListReads = Partial<Record<McpServerName, ListRead>>
/**
 * The lists a kept process's CLI was last given (read once it had listed them), per server, with the names its CLI
 * said it held at its `idle` (`held`): a tool the CLI took before a read that no longer has it is still the CLI's.
 */
export type KeptLists = Partial<Record<McpServerName, ListOk & { held?: string[] }>>

/**
 * One `tools/list` on the egress with the run's token. Anything but a whole list is `unread`, a throw included (a
 * refused fetch, a body that won't cancel or parse): a read never rejects, as the root awaits some only at the run's end.
 */
async function readList(fetch: PushFetch, url: string, token: string, tokenHeader: string, signal: AbortSignal): Promise<ListRead> {
  try {
    return await listOf(fetch, url, token, tokenHeader, signal)
  } catch (e) {
    return { unread: safeError(e) }
  }
}

async function listOf(fetch: PushFetch, url: string, token: string, tokenHeader: string, signal: AbortSignal): Promise<ListRead> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', [tokenHeader]: token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    signal,
  })
  if (res.status !== 200 || !(res.headers.get('content-type') ?? '').startsWith('application/json')) {
    await res.body?.cancel()
    return { unread: `status ${res.status}` }
  }
  const result = ((await res.json()) as { result?: { tools?: unknown; nextCursor?: unknown; _meta?: Record<string, unknown> } } | null)?.result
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
    // Hashed by a recursive walk: a deeper entry (a connector's schema) is refused before it, counted without one.
    if (jsonDepth(t, TOOL_DEPTH_MAX) > TOOL_DEPTH_MAX) return { unread: 'a tool nested too deep' }
    tools[name] = createHash('sha256').update(canonical(t)).digest('hex')
  }
  return result?._meta?.[PARTIAL_LIST_META] === true ? { tools, partial: true } : { tools }
}

/**
 * Each server's list, read side by side, each try cut by `signal` or after `timeoutMs`. A list unread or short is read
 * once more at once (a single 503, timeout or slow connection shouldn't end a healthy kept process), unless `signal` cut
 * it; a short list beats a second read that failed.
 */
export async function readLists(io: { fetch: PushFetch; egressUrl: string; token: string; tokenHeader: string }, servers: readonly McpServerName[], signal: AbortSignal, timeoutMs = LIST_READ_TIMEOUT_MS): Promise<ListReads> {
  const base = io.egressUrl.replace(/\/$/, '')
  const read = async (s: McpServerName) => readList(io.fetch, `${base}${MCP_SERVER_PATHS[s]}`, io.token, io.tokenHeader, AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]))
  const reads = await Promise.all(
    servers.map(async (s) => {
      const first = await read(s)
      if (!('unread' in first || first.partial === true) || signal.aborted) return [s, first] as const
      const second = await read(s)
      return [s, 'unread' in second && !('unread' in first) ? first : second] as const
    }),
  )
  return Object.fromEntries(reads)
}

/** Whether any server's list was marked short: a stamp's shortcut can't take it as what the stamp lists. */
const anyShort = (lists: KeptLists): boolean => Object.values(lists).some((l) => l?.partial === true)

/** The lists read that can be a kept process's next baseline (a server whose read failed has none). */
export function keptLists(reads: ListReads): KeptLists {
  return Object.fromEntries(Object.entries(reads).filter((e): e is [McpServerName, ListOk] => !('unread' in e[1])))
}

/** A kept turn's word on its lists: start fresh (`fresh`: the server and why, for the log; `why`: the record's code), or go on. */
export type KeptTurn = { fresh: string; why: KeptFreshWhy } | { lists: ToolListsNow }

/**
 * What a kept turn does with its servers' lists now, against the ones the kept process's CLI was last given:
 * `{ fresh }` (why the kept process is ended and the run starts a fresh one: a server's list lost a tool or changed
 * one, couldn't be read, or has no baseline), else `{ lists }` (each server's names now, and whether it gained a tool:
 * the session connects that one again). A short list's missing tools are unknown, not lost: its names keep the ones
 * the CLI was given or held, so the session doesn't take them for removed either.
 */
export function keptTurnLists(before: KeptLists, now: ListReads, servers: readonly McpServerName[]): KeptTurn {
  const lists: ToolListsNow = {}
  const fresh = (s: McpServerName, why: KeptFreshWhy): KeptTurn => ({ fresh: `${s}: ${why}`, why })
  for (const s of servers) {
    const read = now[s]
    const was = before[s]
    if (read === undefined || 'unread' in read) return fresh(s, 'list_unread')
    if (was === undefined) return fresh(s, 'no_baseline')
    const short = read.partial === true
    if (!short && was.held?.some((n) => !(n in read.tools))) return fresh(s, 'tool_removed')
    for (const [name, hash] of Object.entries(was.tools)) {
      if (!(name in read.tools)) {
        if (short) continue
        return fresh(s, 'tool_removed')
      }
      if (read.tools[name] !== hash) return fresh(s, 'tool_changed')
    }
    const names = Object.keys(read.tools)
    const gained = names.some((n) => !(n in was.tools))
    lists[s] = { names: short ? [...new Set([...names, ...Object.keys(was.tools), ...(was.held ?? [])])] : names, gained }
  }
  return { lists }
}

/**
 * The lists a kept turn that goes on leaves its process: a short read keeps the baseline's entry for each tool it
 * lacks (the CLI was given it, and nothing says it went) and stays short, so the next turn reads again.
 */
function keptNext(before: KeptLists, reads: ListReads): ListReads {
  return Object.fromEntries(
    Object.entries(reads).map(([s, read]) => {
      const was = before[s as McpServerName]
      return [s, was === undefined || 'unread' in read || read.partial !== true ? read : { tools: Object.assign(Object.create(null) as Record<string, string>, was.tools, read.tools), partial: true }]
    }),
  )
}

/**
 * A spare's first turn (`SESSION_PRESTART`): its CLI connected its servers at its start-up under the spare's prestart
 * token, and the root read their lists then (`before`). Nothing has gone to the model yet, so a server whose list differs
 * now in any way (this turn's tools switched off, a connection gained, lost or changed, or no list read then) needs only
 * connecting again: `gained` says so, and the session reconnects it before the message goes in. A list that can't be
 * read now still starts the run fresh, as a kept turn's does.
 */
export function spareTurnLists(before: KeptLists, now: ListReads, servers: readonly McpServerName[]): KeptTurn {
  const lists: ToolListsNow = {}
  for (const s of servers) {
    const read = now[s]
    if (read === undefined || 'unread' in read) return { fresh: `${s}: list_unread`, why: 'list_unread' }
    const was = before[s]?.tools
    const names = Object.keys(read.tools)
    const same = was !== undefined && Object.keys(was).length === names.length && names.every((n) => was[n] === read.tools[n])
    lists[s] = { names, gained: !same }
  }
  return { lists }
}

/** A spare's lists read once under its prestart token: its first turn's baseline (`spareTurnLists`). Never rejects. */
export function prestartLists(io: { fetch: PushFetch; egressUrl: string; tokenHeader: string }, token: string, actions: boolean): Promise<KeptLists> {
  const lists = new RunLists(io, actions)
  lists.baseline(token)
  return lists.settled()
}

/**
 * One run's reads of its tool servers' lists, with its token: a kept turn's (`kept`, before its message), or the
 * baseline of a run whose process may be kept (`baseline`, once its CLI has connected them: the reads wait on the CLI,
 * never the other way round, and come before the run's end closes the routes). `settled` is what the process keeps.
 */
export class RunLists {
  #reads: Promise<ListReads> | null = null
  #held: CliTools | undefined
  readonly #cut = new AbortController()
  readonly #servers: McpServerName[]
  readonly #io: { fetch: PushFetch; egressUrl: string; tokenHeader: string }
  constructor(io: { fetch: PushFetch; egressUrl: string; tokenHeader: string }, actions: boolean) {
    this.#io = io
    this.#servers = mcpServerNames(actions)
  }

  /** Never rejects: whatever throws is every server's `unread` (a baseline read is awaited only at the run's end). */
  #read(token: string): Promise<ListReads> {
    return readLists({ ...this.#io, token }, this.#servers, this.#cut.signal).catch((e: unknown) => Object.fromEntries(this.#servers.map((s) => [s, { unread: safeError(e) }])))
  }

  /**
   * A kept turn: the lists now, against the ones the kept process's CLI was last given (`keptTurnLists`). A start whose
   * `toolStamp` is the kept process's (`stamp`, its last turn's) lists what that turn listed, so nothing is read: the
   * baseline is the lists now. Read as before when either stamp is missing, they differ, a baseline list was short, or
   * the baseline itself would end the process (a server with none, a tool its CLI held that the list lacks).
   */
  async kept(token: string, before: KeptLists, stamp: { was?: string; now?: string } = {}): Promise<KeptTurn> {
    if (stamp.now !== undefined && stamp.now === stamp.was && !anyShort(before)) {
      const same: ListReads = Object.fromEntries(Object.entries(before).map(([s, l]) => [s, { tools: l.tools }]))
      const turn = keptTurnLists(before, same, this.#servers)
      if ('lists' in turn) {
        this.#reads = Promise.resolve(same)
        return turn
      }
    }
    const reads = await this.#read(token)
    this.#reads = Promise.resolve(keptNext(before, reads))
    return keptTurnLists(before, reads, this.#servers)
  }

  /**
   * A spare's first turn: the lists now, against the ones read when its CLI connected them (`spareTurnLists`). A start
   * whose `toolStamp` is the spare's (`stamp`: the Worker's when it asked for the spare) lists what the prestart token
   * listed, so nothing is read: the lists now are the ones read then. Read as before when either stamp is missing, they
   * differ, or a server's list wasn't read then or was short.
   */
  async spare(token: string, before: KeptLists, stamp: { was?: string; now?: string } = {}): Promise<KeptTurn> {
    if (stamp.now !== undefined && stamp.now === stamp.was && this.#servers.every((s) => before[s] !== undefined) && !anyShort(before)) {
      const same: ListReads = Object.fromEntries(Object.entries(before).map(([s, l]) => [s, { tools: l.tools }]))
      this.#reads = Promise.resolve(same)
      return spareTurnLists(before, same, this.#servers)
    }
    const reads = await this.#read(token)
    this.#reads = Promise.resolve(reads)
    return spareTurnLists(before, reads, this.#servers)
  }

  /** Starts the baseline read, unless this run's lists were read (or are being read) for its process. */
  baseline(token: string): void {
    this.#reads ??= this.#read(token)
  }

  /** The CLI's tool names its process said with its `idle`. */
  held(tools: CliTools | undefined): void {
    this.#held = tools
  }

  /** The run moved to a fresh process: its lists are that one's, read once its CLI is up. */
  forget(): void {
    this.#reads = null
    this.#held = undefined
  }

  /** The lists the run's process keeps (none read: none, and its next turn starts fresh). */
  async settled(): Promise<KeptLists> {
    const lists = this.#reads === null ? {} : keptLists(await this.#reads)
    return Object.fromEntries(Object.entries(lists).map(([s, l]) => [s, this.#held?.[s as McpServerName] === undefined ? l : { ...l, held: this.#held[s as McpServerName] }]))
  }

  /** A stop: the reads in flight end at once, unread. */
  cut(): void {
    this.#cut.abort()
  }
}
