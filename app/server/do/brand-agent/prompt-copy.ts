// The prompt's answers from the hub, kept in BrandAgent's own SQLite (`prompt_copy`), so a turn's prompt never waits on
// the hub (prompt/connected.ts `PromptHubReads`): the brand's accounts, and for each acting member whether the hub
// lists a connected write tool they may ask for. A slow hub used to cost a turn its prompt (past the read's deadline it
// got the fallback, whose different launch ended the chat's kept session, twice).
// - A turn reads the copy. Only a read with nothing kept yet asks the hub, under the prompt's own deadline as before,
//   and keeps what it got.
// - The copy is refreshed beside every turn's start, when a socket opens (with that person's answer) and when a list of
//   tools changes (a route's `tools` notice, or a connections sync that wrote). A refresh that fails or takes longer
//   than `REFRESH_READ_TIMEOUT_MS` keeps the last good answer (logged).
// - After a change a turn waits for that change's refresh, so a tool just connected or removed is in its prompt, for at
//   most `CHANGE_WAIT_MS`, under the prompt's deadline: a slow hub then gives the last good answer, never the fallback.
// The copy is never the authority: the hub decides every call and the `actions` server lists from the hub.
//
// The same refresh keeps, per member, a hash of the tool lists the hub answers for them (its read list and its write
// tools), so a turn's start can say what its tool servers list (`toolStamp`) and a kept process with the same stamp
// skips reading them again (runner/src/server/kept-tools.ts).
import type { AccountSummary, CallerScope, ConnectGateway } from '../../../hub/index/contract.ts'
import { PROMPT_READ_DEADLINE_MS, type PromptHubReads } from '../../prompt/connected.ts'
import { plainAnswer, settledAnswer } from '../../../shared/rpc-answer.ts'
import { canonicalJson } from '../../../shared/protocol/index.ts'
import { safeError } from '../../safe-error.ts'
import { sha256Hex } from '../../egress/http.ts'
import type { ReadGatewayLike } from '../../egress/hub.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { withTestShop } from '@test-shop'
import { readHubWriteTools } from './write-tools.ts'

/** `kind` is this module's own word for the row (`Kind`), so the table names none: a kind added later needs no new table. */
export const PROMPT_COPY_TABLE = `CREATE TABLE IF NOT EXISTS prompt_copy (kind TEXT NOT NULL, member_id TEXT NOT NULL, value_json TEXT NOT NULL,
  at_ms INTEGER NOT NULL, PRIMARY KEY (kind, member_id))`

/** The longest one refresh read may take (a read that never answers must not hold every later refresh). */
export const REFRESH_READ_TIMEOUT_MS = 10_000
/** The longest a turn waits for a change's refresh: under the prompt's deadline, so the copy still answers in time. */
export const CHANGE_WAIT_MS = PROMPT_READ_DEADLINE_MS - 500

type Kind = 'accounts' | 'writes' | 'lists'
type Values = { accounts: AccountSummary[]; writes: boolean; lists: string }
type Row = { [K in Kind]: [K, string, Values[K]] }[Kind]

/**
 * A member's tool lists as the hub answers them now, hashed, with the prompt's word on writes; null when unreadable.
 * `lists` is null when the hub said its read or write list is short (a connection it couldn't read now): no hash of it
 * is kept. `writes` is null when the write list is short and names no tool: the connection left out may hold one.
 */
export type MemberListsRead = (acting: string | null) => Promise<{ writes: boolean | null; lists: string | null } | null>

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
    // A short list's hash would change the stamp now and again when the connection answers, ending the kept session. So
    // would a short write list's "no writes": the Actions line and server would drop, then come back.
    if (tools.partial || writes.partial) return { writes: writes.partial && !anyWrites ? null : anyWrites, lists: null }
    return { writes: anyWrites, lists: await sha256Hex(canonicalJson({ tools: tools.value, writes: writes.connections })) }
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

/** Why a refresh ran, for its log line. */
export type RefreshWhy = 'run_start' | 'socket' | 'changed'
/** The accounts row is the brand's: no member. A run with no acting member is keyed `''` (a member id is never empty). */
const BRAND = ''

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
  /** A change came that no refresh has started on yet: the next one re-reads every kept member, whatever it was asked for. */
  #changeDue = false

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
          const r = plainAnswer(await gateway.listAccounts(scope))
          if (r.ok) this.#fill('accounts', BRAND, promptAccounts(r.value))
          return r
        },
      },
      writes: async acting => {
        await this.#afterChange()
        const key = acting ?? BRAND
        this.#members.add(key)
        const kept = this.#get('writes', key)
        if (kept !== undefined) return kept
        const read = await this.#hub.writes(acting)
        if (read !== null) this.#fill('writes', key, read)
        return read
      },
    }
  }

  /**
   * Reads the accounts from the hub again, with the writes of the members a turn read since the last refresh and
   * `member`'s (after a change, every kept member's). One runs at a time; asked while one runs, one more runs after it.
   * Never rejects: a read that fails keeps the last good answer.
   */
  refresh(why: RefreshWhy, member?: string | null): Promise<void> {
    if (member !== undefined) this.#members.add(member ?? BRAND)
    if (why === 'changed') this.#changeDue = true
    if (this.#queued !== null) return this.#queued
    if (this.#running === null) {
      this.#running = this.#refreshNow(why).finally(() => { this.#running = null })
      return this.#running
    }
    this.#queued = this.#running.then(() => {
      this.#queued = null
      return this.refresh(why)
    })
    return this.#queued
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
   * the brand's operations, the turn's switched-off connections and this Worker's version (its own servers' words). Every
   * change to any of them changes it. A person's turn acts as its owner; a routine's turn (owned by the routine principal)
   * acts as the member `acting` resolves, as the egress does (routines/acting.ts `actingMemberFor`), or as no one (the
   * brand's own lists). Undefined, so the runner reads the lists as before: a routine's turn with no `acting`, a copy
   * without them yet, a change whose refresh hasn't answered, or a read that failed (logged). A change the hub made with
   * no notice reaches the stamp one turn late; the hub still checks every call.
   */
  async toolStamp(
    run: { ownerId: string; connectionsOff?: readonly string[] }, version: string, operations: () => Promise<readonly string[]>,
    acting?: () => Promise<string | null>,
  ): Promise<string | undefined> {
    try {
      let member = run.ownerId
      if (run.ownerId === SYSTEM_MEMBER_ID) {
        if (acting === undefined) return undefined
        member = (await acting()) ?? BRAND
      }
      // The start's refresh reads this member again, so a change the hub made with no notice (a deploy) is in the next stamp.
      this.#members.add(member)
      if (!(await this.#afterChange())) return undefined
      const accounts = this.#get('accounts', BRAND)
      const lists = this.#get('lists', member)
      if (accounts === undefined || lists === undefined) return undefined
      return await sha256Hex(canonicalJson({ version, accounts, lists, operations: await operations(), off: [...(run.connectionsOff ?? [])].sort() }))
    } catch (err) {
      console.error({ event: 'tool_stamp_failed', error: safeError(err) })
      return undefined
    }
  }

  /** The last change's refresh, waited for at most `CHANGE_WAIT_MS`: true once it answered (or there was none). */
  async #afterChange(): Promise<boolean> {
    const changed = this.#changed
    if (changed === null) return true
    let timer: ReturnType<typeof setTimeout> | undefined
    const settled = await Promise.race([changed.then(() => true), new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), CHANGE_WAIT_MS) })])
    clearTimeout(timer)
    return settled
  }

  async #refreshNow(why: RefreshWhy): Promise<void> {
    // A change may touch anyone's writes; otherwise only the members read since the last refresh (each is a hub read).
    // The change may have come while another refresh was queued, and joined it: the flag, not `why`, says it's due.
    const changed = this.#changeDue
    this.#changeDue = false
    const kept = changed ? this.#sql.exec<{ member_id: string }>("SELECT member_id FROM prompt_copy WHERE kind = 'writes'").toArray().map(r => r.member_id) : []
    const members = new Set([...kept, ...this.#members])
    this.#members.clear()
    const gateway = this.#hub.gateway
    // A change's old lists can't vouch for a turn: no stamp until this refresh reads them again (a read that fails leaves
    // none, so the runner reads its lists, as with no stamp).
    if (changed) this.#sql.exec("DELETE FROM prompt_copy WHERE kind = 'lists'")
    await Promise.all([
      gateway === null ? null : this.#refreshOne('accounts', why, async () => {
        const r = plainAnswer(await gateway.listAccounts({ kind: 'server', job: 'prompt.copy', requestId: `prompt-copy-${crypto.randomUUID()}` }))
        return r.ok ? { rows: [['accounts', BRAND, promptAccounts(r.value)]] } : { code: r.error.code }
      }),
      // One read of a member's write tools gives the prompt's word and, with their read tools, the lists' hash.
      ...[...members].map(m => this.#refreshOne('writes', why, async () => {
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
        return { rows }
      })),
    ])
  }

  async #refreshOne(kind: Kind, why: RefreshWhy, read: () => Promise<{ rows: Row[] } | { code: string }>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const timeout = new Promise<{ code: string }>(resolve => { timer = setTimeout(() => resolve({ code: 'timeout' }), REFRESH_READ_TIMEOUT_MS) })
      const r = await Promise.race([read(), timeout])
      if ('rows' in r) for (const [k, member, value] of r.rows) this.#put(k, member, value)
      else console.error({ event: 'prompt_copy_refresh_failed', why, kind, code: r.code })
    } catch (err) {
      console.error({ event: 'prompt_copy_refresh_failed', why, kind, code: 'threw', error: safeError(err) })
    } finally {
      clearTimeout(timer)
    }
  }

  #get<K extends Kind>(kind: K, member: string): Values[K] | undefined {
    const row = this.#sql.exec<{ value_json: string }>('SELECT value_json FROM prompt_copy WHERE kind = ? AND member_id = ?', kind, member).toArray()[0]
    return row === undefined ? undefined : JSON.parse(row.value_json) as Values[K]
  }

  /**
   * A person's data delete (BrandAgent's `personData`), called before their rows go: they leave the next refresh, and no
   * answer read for them, even one already in flight, is kept again.
   */
  forget(member: string): void {
    this.#gone.add(member)
    this.#members.delete(member)
  }

  /** A refresh's answer, newer than any kept. */
  #put<K extends Kind>(kind: K, member: string, value: Values[K]): void {
    if (this.#gone.has(member)) return
    this.#sql.exec(
      'INSERT INTO prompt_copy (kind, member_id, value_json, at_ms) VALUES (?, ?, ?, ?) ON CONFLICT (kind, member_id) DO UPDATE SET value_json = excluded.value_json, at_ms = excluded.at_ms',
      kind, member, JSON.stringify(value), this.#now())
  }

  /** A turn's own read with nothing kept: kept only while still nothing is (a refresh that answered meanwhile is newer). */
  #fill<K extends Kind>(kind: K, member: string, value: Values[K]): void {
    if (this.#gone.has(member)) return
    this.#sql.exec('INSERT INTO prompt_copy (kind, member_id, value_json, at_ms) VALUES (?, ?, ?, ?) ON CONFLICT (kind, member_id) DO NOTHING', kind, member, JSON.stringify(value), this.#now())
  }
}
