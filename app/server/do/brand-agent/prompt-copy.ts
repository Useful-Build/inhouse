// The prompt's answers from the hub, kept in BrandAgent's own SQLite (`prompt_copy`), so a turn's prompt never waits on
// the hub (prompt/connected.ts `PromptHubReads`): the brand's accounts, and for each acting member whether the hub
// lists a connected write tool they may ask for. A slow hub used to cost a turn its prompt (past the read's deadline it
// got the fallback, whose different launch ended the chat's kept session, twice).
// - A turn reads the copy. Only a read with nothing kept yet asks the hub, under the prompt's own deadline as before,
//   and keeps what it got.
// - The copy is refreshed beside every turn's start, when a socket opens (with that person's answer) and when a list of
//   tools changes (a route's `tools` notice, or a connections sync that wrote). A refresh that fails or takes longer
//   than `REFRESH_READ_TIMEOUT_MS` keeps the last good answer (logged).
// - After a change a turn waits for that change's refresh, so an account just connected or removed is in its prompt, for
//   at most `CHANGE_WAIT_MS`, under the prompt's deadline: a slow hub then gives the last good answer, never the fallback.
// - A change makes every kept word on writes stale at once, and its refresh reads only the people whose answer matters
//   soon (`REFRESH_MEMBERS_MAX`): a brand can keep thousands. Anyone it skipped, or couldn't read, stays stale, and their
//   next turn asks the hub itself, for at most `CHANGE_WAIT_MS`. Past that a stale "has writes" still stands (the last
//   good answer), a stale "no writes" never does: it's unknown, and the turn after asks again.
// The copy is never the authority: the hub decides every call and the `actions` server lists from the hub.
//
// The same refresh keeps, per member, a hash of the tool lists the hub answers for them (its read list and its write
// tools), so a turn's start can say what its tool servers list (`toolStamp`) and a kept process with the same stamp
// skips reading them again (runner/src/server/kept-tools.ts). And it keeps the names of the tools that only read and
// still ask first, so their steps are worded as reads (`asksToRead`).
import type { AccountSummary, CallerScope, ConnectGateway } from '../../../hub/index/contract.ts'
import { enabledOperations, PROMPT_READ_DEADLINE_MS, type PromptHubReads, type TurnPromptDeps } from '../../prompt/connected.ts'
import type { Acting } from '../../routines/acting.ts'
import { plainAnswer, settledAnswer } from '../../../shared/rpc-answer.ts'
import { canonicalJson } from '../../../shared/protocol/index.ts'
import { safeError } from '../../safe-error.ts'
import { sha256Hex } from '../../egress/http.ts'
import type { ReadGatewayLike } from '../../egress/hub.ts'
import { imageSettings } from '../../egress/index.ts'
import { customerDetailsChosen } from '../../db/customer-reads.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { withTestShop } from '@test-shop'
import { ACTIONS_TOOL_PREFIX } from './invocations.ts'
import { readHubWriteTools } from './write-tools.ts'

/** `kind` is this module's own word for the row (`Kind`), so the table names none: a kind added later needs no new table. */
export const PROMPT_COPY_TABLE = `CREATE TABLE IF NOT EXISTS prompt_copy (kind TEXT NOT NULL, member_id TEXT NOT NULL, value_json TEXT NOT NULL,
  at_ms INTEGER NOT NULL, PRIMARY KEY (kind, member_id))`

/** The longest one refresh read may take (a read that never answers must not hold every later refresh). */
export const REFRESH_READ_TIMEOUT_MS = 10_000
/** The longest a turn waits for a change's refresh: under the prompt's deadline, so the copy still answers in time. */
export const CHANGE_WAIT_MS = PROMPT_READ_DEADLINE_MS - 500
/** The most members one refresh reads, side by side (each is two hub reads, over every connection). The rest wait for the next. */
export const REFRESH_MEMBERS_MAX = 8

type Kind = 'accounts' | 'writes' | 'lists' | 'reads'
type Values = { accounts: AccountSummary[]; writes: boolean; lists: string; reads: string[] }
type Row = { [K in Kind]: [K, string, Values[K]] }[Kind]

/**
 * A member's tool lists as the hub answers them now, hashed, with the prompt's word on writes; null when unreadable.
 * `lists` is null when the hub said its read or write list is short (a connection it couldn't read now): no hash of it
 * is kept. `writes` is null when the write list is short and names no tool: the connection left out may hold one. `reads`:
 * the write list's tools that only read and ask first, by the name the agent calls; null when that list is short.
 */
export type MemberListsRead = (acting: string | null) => Promise<{ writes: boolean | null; lists: string | null; reads: string[] | null } | null>

/**
 * The hub's two lists for a member, read side by side: its read tools (`ReadGateway.listTools`, as the server, which
 * sees every tool a run sees and the server's own, so a change to a run's list changes this one) and its write tools
 * (the `actions` server's source, write-tools.ts). Undefined without both bindings.
 */
export function hubMemberLists(env: { DB: D1Database; HUB?: unknown; HUB_CONNECT?: unknown; INHOUSE_TEST_BUILD?: string }): MemberListsRead | undefined {
  if (env.HUB === undefined || env.HUB_CONNECT === undefined) return undefined
  const hub = withTestShop(env.HUB as ReadGatewayLike, env.DB, env)
  const connect = env.HUB_CONNECT as Pick<ConnectGateway, 'listWriteTools'>
  return async acting => {
    const requestId = `prompt-copy-${crypto.randomUUID()}`
    const [tools, writes] = await Promise.all([
      settledAnswer(hub.listTools({ kind: 'server', job: 'prompt.copy', requestId, ...(acting === null ? {} : { actingMemberId: acting }) })),
      readHubWriteTools({ connect, db: env.DB, actingMemberId: acting, requestId, log: entry => console.warn(entry) }),
    ])
    if (!tools.ok || writes === null) return null
    const anyWrites = writes.connections.length > 0
    const reads = writes.partial ? null : writes.connections.flatMap(c => c.writeTools.filter(t => t.reads === true && t.mode === 'ask').map(t => t.hubName))
    // A short list's hash would change the stamp now and again when the connection answers, ending the kept session. So
    // would a short write list's "no writes": the Actions line and server would drop, then come back.
    if (tools.partial || writes.partial) return { writes: writes.partial && !anyWrites ? null : anyWrites, lists: null, reads }
    return { writes: anyWrites, lists: await sha256Hex(canonicalJson({ tools: tools.value, writes: writes.connections })), reads }
  }
}
/**
 * The accounts as the copy keeps them: only what the prompt reads (which apps, configured, live, paused, to reconnect).
 * Who connected an account, its keys, scopes and times are a person's data and the hub's, never kept here, so a person's
 * data delete has nothing of theirs to find in this row, and a re-grant doesn't change the stamp.
 */
export const promptAccounts = (accounts: readonly AccountSummary[]): AccountSummary[] => accounts.map(a => ({
  accountId: a.accountId,
  connector: a.connector,
  configured: a.configured,
  ...(a.shop === undefined ? {} : { shop: a.shop }),
  ...(a.currency === undefined ? {} : { currency: a.currency }),
  status: {
    accountId: a.status.accountId, state: a.status.state, paused: a.status.paused, kind: a.status.kind, needsReconnect: a.status.needsReconnect,
    kid: null, expiresAt: null, scopes: [], lastError: null, connectedBy: null, connectedAt: null, revokeFailedAt: null,
  },
}))

/**
 * What the brand's Admins chose that a turn's lists follow: the operations that are on (the write tools), the image
 * models, their default, quality and daily limit (`make_image`'s words), and whether customer details are on (the
 * egress lists the reads of them by it, egress/customer-details.ts). Read as it is now, at each stamp.
 */
export const chosenForLists = async (db: D1Database) => {
  const [operations, images, customerDetails] = await Promise.all([enabledOperations(db), imageSettings(db), customerDetailsChosen(db)])
  return { operations, images, customerDetails }
}

/**
 * A turn's prompt deps with the acting member's connections that are off for them (routines/acting.ts `off`) added to the
 * ones its message switched off, as the egress adds them (egress/hub.ts). Read beside the connections, so the prompt
 * waits for nothing more; a read that fails names no connection, as a failed read of the connections does.
 */
export function withOwnOff(deps: TurnPromptDeps, acting: Promise<Pick<Acting, 'off'>> | null): TurnPromptDeps {
  const { connections } = deps
  if (acting === null || connections === undefined) return deps
  const off = new Set(deps.off)
  return {
    ...deps, off,
    connections: async () => {
      const [named, own] = await Promise.all([connections(), acting])
      for (const id of own.off) off.add(id)
      return named
    },
  }
}

/** Why a refresh ran, for its log line. */
export type RefreshWhy = 'run_start' | 'socket' | 'changed'
/** The accounts row is the brand's: no member. A run with no acting member is keyed `''` (a member id is never empty). */
const BRAND = ''

/** The answer, or `'late'` once `ms` passes first. */
async function within<T>(ms: number, answer: Promise<T>): Promise<T | 'late'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([answer, new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), ms) })])
  } finally {
    clearTimeout(timer)
  }
}

export class PromptCopy {
  readonly #sql: SqlStorage
  readonly #now: () => number
  readonly #hub: PromptHubReads
  readonly #lists: MemberListsRead | undefined
  #running: Promise<void> | null = null
  #queued: Promise<void> | null = null
  /** Members whose answer the next refresh reads: those a turn read since the last one, and a socket's person. */
  readonly #members = new Set<string>()
  /** Members whose person data was deleted: nothing of theirs is kept again, by a refresh in flight or a later one. */
  readonly #gone = new Set<string>()
  /** The refresh the last change asked for, until it settles: a turn reads after it. */
  #changed: Promise<void> | null = null
  /** The tool changes heard so far: an answer asked for before the last one is never kept (`#put`, `#fill`). */
  #changes = 0

  /** `lists`: the members' tool lists; without it the copy keeps no stamp, and every start reads its lists. */
  constructor(d: { sql: SqlStorage; now: () => number; hub: PromptHubReads; lists?: MemberListsRead }) {
    this.#sql = d.sql
    this.#now = d.now
    this.#hub = d.hub
    this.#lists = d.lists
    d.sql.exec(PROMPT_COPY_TABLE)
  }

  /** What a turn's prompt reads in place of the hub (connected.ts `turnPromptDeps`'s `kept`). */
  reads(): PromptHubReads {
    const gateway = this.#hub.gateway
    return {
      gateway: gateway === null ? null : {
        listAccounts: async (scope: CallerScope) => {
          await this.#afterChange()
          const kept = this.#get('accounts', BRAND)
          if (kept !== undefined) return { ok: true as const, value: kept }
          // Copied and released at once (shared/rpc-answer.ts): the answer is kept, and BrandAgent must not hold the call.
          const asOf = this.#changes
          const r = plainAnswer(await gateway.listAccounts(scope))
          if (r.ok) this.#fill('accounts', BRAND, promptAccounts(r.value), asOf)
          return r
        },
      },
      writes: async acting => {
        const key = acting ?? BRAND
        this.#members.add(key)
        const kept = this.#get('writes', key)
        if (kept !== undefined && !this.#stale(key)) return kept
        const asOf = this.#changes
        // Kept even when it comes too late for this turn: the next one has it.
        const asked = this.#hub.writes(acting).then(read => {
          if (read !== null) this.#fill('writes', key, read, asOf)
          return read
        })
        if (kept === undefined) return asked
        const read = await within(CHANGE_WAIT_MS, asked)
        if (read === 'late') console.warn({ event: 'prompt_copy_read_late', kind: 'writes' })
        else if (read !== null) return read
        return kept ? true : null
      },
    }
  }

  /**
   * Reads the accounts from the hub again, with the writes of the members a turn read since the last refresh and
   * `member`'s (after a change, those kept most recently too), `REFRESH_MEMBERS_MAX` at most. One runs at a time; asked
   * while one runs, one more runs after it. Never rejects: a read that fails keeps the last good answer.
   */
  refresh(why: RefreshWhy, member?: string | null): Promise<void> {
    if (member !== undefined) this.#members.add(member ?? BRAND)
    if (why === 'changed') this.#toolsChanged()
    if (this.#queued !== null) return this.#queued
    if (this.#running === null) return this.#run(why)
    this.#queued = this.#running.then(() => {
      this.#queued = null
      return this.#run(why)
    })
    return this.#queued
  }

  #run(why: RefreshWhy): Promise<void> {
    this.#running = this.#refreshNow(why).finally(() => { this.#running = null })
    return this.#running
  }

  /**
   * A change may touch anyone's tools: from here no kept word on writes counts as current (`#stale`), and no list's hash
   * vouches for a turn (no stamp until it's read again, so the runner reads its lists). The members read most recently
   * are the ones the refresh asks for again.
   */
  #toolsChanged(): void {
    this.#changes++
    const recent = this.#sql.exec<{ member_id: string }>("SELECT member_id FROM prompt_copy WHERE kind = 'writes' AND at_ms > 0 ORDER BY at_ms DESC LIMIT ?", REFRESH_MEMBERS_MAX)
    for (const r of recent.toArray()) this.#members.add(r.member_id)
    this.#sql.exec("UPDATE prompt_copy SET at_ms = 0 WHERE kind = 'writes' AND at_ms > 0")
    this.#sql.exec("DELETE FROM prompt_copy WHERE kind IN ('lists', 'reads')")
  }

  /** The sockets' notice of changed lists: a change to the tools refreshes the copy, and the next turn reads after it. */
  listsChanged(lists: readonly string[]): void {
    if (!lists.includes('tools')) return
    const changed = this.refresh('changed')
    this.#changed = changed
    void changed.then(() => { if (this.#changed === changed) this.#changed = null })
  }

  /**
   * What a turn's tool servers list, hashed (`RunStart.toolStamp`): the copy's accounts and the acting member's lists,
   * what the brand's Admins chose that the lists follow (`chosenForLists`), the turn's switched-off connections and this Worker's version (its own servers' words). Every
   * change to any of them changes it. A turn acts as the member `acting` resolves (its owner without one), as the egress does (routines/acting.ts `actingMemberFor`), or as no one (the
   * brand's own lists). Undefined, so the runner reads the lists as before: a routine's turn with no `acting`, a copy
   * without them yet, a change whose refresh hasn't answered, or a read that failed (logged). A change the hub made with
   * no notice reaches the stamp one turn late; the hub still checks every call.
   */
  async toolStamp(
    run: { ownerId: string; connectionsOff?: readonly string[] }, version: string, chosen: () => Promise<unknown>,
    acting?: () => Promise<string | null>,
  ): Promise<string | undefined> {
    try {
      if (acting === undefined && run.ownerId === SYSTEM_MEMBER_ID) return undefined
      const member = acting === undefined ? run.ownerId : (await acting()) ?? BRAND
      // The start's refresh reads this member again, so a change the hub made with no notice (a deploy) is in the next stamp.
      this.#members.add(member)
      if (!(await this.#afterChange())) return undefined
      const accounts = this.#get('accounts', BRAND)
      const lists = this.#get('lists', member)
      if (accounts === undefined || lists === undefined) return undefined
      return await sha256Hex(canonicalJson({ version, accounts, lists, chosen: await chosen(), off: [...(run.connectionsOff ?? [])].sort() }))
    } catch (err) {
      console.error({ event: 'tool_stamp_failed', error: safeError(err) })
      return undefined
    }
  }

  /** Whether a call by this name is a connected tool that only reads and asks first; one name is one tool, whoever's list named it. */
  asksToRead(tool: string): boolean {
    return tool.startsWith(ACTIONS_TOOL_PREFIX)
      && this.#sql.exec("SELECT 1 FROM prompt_copy, json_each(value_json) WHERE kind = 'reads' AND json_each.value = ? LIMIT 1", tool.slice(ACTIONS_TOOL_PREFIX.length)).toArray().length > 0
  }

  /** The last change's refresh, waited for at most `CHANGE_WAIT_MS`: true once it answered (or there was none). */
  async #afterChange(): Promise<boolean> {
    const changed = this.#changed
    if (changed === null) return true
    return await within(CHANGE_WAIT_MS, changed) !== 'late'
  }

  async #refreshNow(why: RefreshWhy): Promise<void> {
    const asOf = this.#changes
    const members = [...this.#members].slice(0, REFRESH_MEMBERS_MAX)
    for (const m of members) this.#members.delete(m)
    const more = this.#members.size > 0
    const gateway = this.#hub.gateway
    await Promise.all([
      gateway === null ? null : this.#refreshOne('accounts', why, asOf, async () => {
        const r = plainAnswer(await gateway.listAccounts({ kind: 'server', job: 'prompt.copy', requestId: `prompt-copy-${crypto.randomUUID()}` }))
        return r.ok ? { rows: [['accounts', BRAND, promptAccounts(r.value)]] } : { code: r.error.code }
      }),
      // One read of a member's write tools gives the prompt's word and, with their read tools, the lists' hash.
      ...members.map(m => this.#refreshOne('writes', why, asOf, async () => {
        const acting = m === BRAND ? null : m
        if (this.#lists === undefined) {
          const w = await this.#hub.writes(acting)
          return w === null ? { code: 'unreadable' } : { rows: [['writes', m, w]] }
        }
        const r = await this.#lists(acting)
        if (r === null) return { code: 'unreadable' }
        // A short read list keeps the last good hash (none after a change: the runner then reads its lists itself). Until a
        // whole read comes, that hash also stands for any change the hub made with no notice; the hub still checks every call.
        if (r.lists === null) console.warn({ event: 'prompt_copy_lists_short', why })
        // A word on writes the short list couldn't give keeps the last good one too.
        const rows: Row[] = []
        if (r.writes !== null) rows.push(['writes', m, r.writes])
        if (r.lists !== null) rows.push(['lists', m, r.lists])
        if (r.reads !== null) rows.push(['reads', m, r.reads])
        return { rows }
      })),
    ])
    // A change came meanwhile, so nothing read here was kept: its own refresh, queued behind this one, asks for them again.
    if (asOf !== this.#changes) for (const m of members) if (!this.#gone.has(m)) this.#members.add(m)
    // The members past this refresh's room: the next one reads them, as a turn's start would ask.
    if (more) void this.refresh('run_start')
  }

  async #refreshOne(kind: Kind, why: RefreshWhy, asOf: number, read: () => Promise<{ rows: Row[] } | { code: string }>): Promise<void> {
    try {
      const r = await within(REFRESH_READ_TIMEOUT_MS, read())
      if (r === 'late') console.error({ event: 'prompt_copy_refresh_failed', why, kind, code: 'timeout' })
      else if ('rows' in r) for (const [k, member, value] of r.rows) this.#put(k, member, value, asOf)
      else console.error({ event: 'prompt_copy_refresh_failed', why, kind, code: r.code })
    } catch (err) {
      console.error({ event: 'prompt_copy_refresh_failed', why, kind, code: 'threw', error: safeError(err) })
    }
  }

  #get<K extends Kind>(kind: K, member: string): Values[K] | undefined {
    const row = this.#sql.exec<{ value_json: string }>('SELECT value_json FROM prompt_copy WHERE kind = ? AND member_id = ?', kind, member).toArray()[0]
    return row === undefined ? undefined : JSON.parse(row.value_json) as Values[K]
  }

  /** The member's kept word on writes is from before the last tool change (`#toolsChanged` cleared its time). */
  #stale(member: string): boolean {
    return this.#sql.exec("SELECT 1 FROM prompt_copy WHERE kind = 'writes' AND member_id = ? AND at_ms = 0", member).toArray().length > 0
  }

  /**
   * A person's data delete (BrandAgent's `personData`), called before their rows go: they leave the next refresh, and no
   * answer read for them, even one already in flight, is kept again.
   */
  forget(member: string): void {
    this.#gone.add(member)
    this.#members.delete(member)
  }

  /** A refresh's answer, newer than any kept. `asOf`: the changes heard when it was asked for. */
  #put<K extends Kind>(kind: K, member: string, value: Values[K], asOf: number): void {
    if (this.#gone.has(member) || asOf !== this.#changes) return
    this.#sql.exec(
      'INSERT INTO prompt_copy (kind, member_id, value_json, at_ms) VALUES (?, ?, ?, ?) ON CONFLICT (kind, member_id) DO UPDATE SET value_json = excluded.value_json, at_ms = excluded.at_ms',
      kind, member, JSON.stringify(value), this.#now())
  }

  /** A turn's own read with nothing current kept: kept only while still nothing is (a refresh that answered meanwhile is newer). */
  #fill<K extends Kind>(kind: K, member: string, value: Values[K], asOf: number): void {
    if (this.#gone.has(member) || asOf !== this.#changes) return
    this.#sql.exec(
      'INSERT INTO prompt_copy (kind, member_id, value_json, at_ms) VALUES (?, ?, ?, ?) ON CONFLICT (kind, member_id) DO UPDATE SET value_json = excluded.value_json, at_ms = excluded.at_ms WHERE prompt_copy.at_ms = 0',
      kind, member, JSON.stringify(value), this.#now())
  }
}
