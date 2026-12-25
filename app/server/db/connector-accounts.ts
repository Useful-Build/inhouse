// Connector accounts: the product's lifecycle record of each hub connector account, for the
// Tools page. The hub's SignIn object is the truth for the token, its state, `paused` and `needsReconnect`; this table
// only says who connected or disconnected it and when, and that a connect is under way. Rows are created on first use
// (an upsert). Every change and its audit line go in one batch, the line guarded on the row this write stamped (the
// audit writer's rule), so a line is written exactly when its change applied. No token, code or verifier is stored.
// The ToolsAccounts adapter reads `list` and calls `recordPause` and `recordDisconnect` with its own audit lines.
import { parseStoredAuditArgs } from '../../shared/contract/audit.ts'
import type { AuditArgs, ConnectOutcome } from '../../shared/contract/audit.ts'
import { auditInsert } from './audit.ts'
import type { AuditHook } from './audit.ts'
import { writeStamp } from './ids.ts'
import type { At } from './members.ts'
import { all, first, runBatch, stmt } from './sql.ts'
import type { Stmt } from './sql.ts'
import { revokeAccountGrantsStmts } from '../permissions/grants.ts'
import { STORE_READS } from '../routines/run-tools.ts'

/** How many of the newest tool calls are looked through for a store read: several days of a busy brand's. */
const NEWEST_CALLS = 5000

export type ConnectorLastState = 'never' | 'connecting' | 'connected' | 'failed' | 'disconnected'

export interface ConnectorAccountRow {
  account_id: string
  connector: string
  last_state: ConnectorLastState
  last_state_at_ms: number
  connected_by: string | null
  connected_at_ms: number | null
  disconnected_by: string | null
  disconnected_at_ms: number | null
  /** The Shopify write store's handle, copied from the hub (null for every other account). */
  shop: string | null
  /** The Shopify write store's currency (ISO 4217), copied from the hub (null for every other account, 0790). */
  currency: string | null
  rev: number
}

/** A row as the server hands it on (merged with the hub's AccountStatus). Member ids only. */
export interface ConnectorAccount {
  accountId: string
  connector: string
  lastState: ConnectorLastState
  lastStateAtMs: number
  connectedBy: string | null
  connectedAtMs: number | null
  disconnectedBy: string | null
  disconnectedAtMs: number | null
  rev: number
}

const record = (r: ConnectorAccountRow): ConnectorAccount => ({
  accountId: r.account_id,
  connector: r.connector,
  lastState: r.last_state,
  lastStateAtMs: r.last_state_at_ms,
  connectedBy: r.connected_by,
  connectedAtMs: r.connected_at_ms,
  disconnectedBy: r.disconnected_by,
  disconnectedAtMs: r.disconnected_at_ms,
  rev: r.rev,
})

export interface ConnectorAccountStoreDeps {
  db: D1Database
  hook?: AuditHook
}

/** The upsert's columns besides the key; each call sets the ones it changes, the rest keep their stored values. */
type Change = { last_state: ConnectorLastState } & Partial<Pick<ConnectorAccountRow, 'connected_by' | 'connected_at_ms' | 'disconnected_by' | 'disconnected_at_ms' | 'shop' | 'currency'>>

export function connectorAccountStore({ db, hook = s => s }: ConnectorAccountStoreDeps) {
  /** One upsert (rev + 1 on an existing row) and its audit line, in one batch. */
  /**
   * `lapses`: the grants this change ends, written in the same batch and only where the change
   * applied (given the condition that this write's row is stamped).
   */
  const change = async (accountId: string, connector: string, c: Change, line: AuditArgs, at: At, lapses?: (applied: { sql: string; params: string[] }) => Stmt[]): Promise<void> => {
    const stamp = writeStamp(at.requestId)
    const extra = Object.keys(c).filter(k => k !== 'last_state') as (keyof Change)[]
    const cols = ['account_id', 'connector', 'last_state', 'last_state_at_ms', ...extra, 'req_id']
    const values = [accountId, connector, c.last_state, at.nowMs, ...extra.map(k => c[k] ?? null), stamp]
    const updates = ['last_state = excluded.last_state', 'last_state_at_ms = excluded.last_state_at_ms', ...extra.map(k => `${k} = excluded.${k}`), 'rev = connector_accounts.rev + 1', 'req_id = excluded.req_id']
    await runBatch(db, [
      stmt(
        `INSERT INTO connector_accounts (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
         ON CONFLICT (account_id) DO UPDATE SET ${updates.join(', ')}`,
        ...values,
      ),
      hook(auditInsert(
        { atMs: at.nowMs, actorId: at.actorId, args: line, target: { kind: 'connector', id: accountId }, requestId: at.requestId },
        { table: 'connector_accounts', where: 'account_id = ?', params: [accountId], stamp },
      )),
      ...(lapses ? lapses({ sql: 'SELECT 1 FROM connector_accounts WHERE account_id = ? AND req_id = ?', params: [accountId, stamp] }) : []),
    ])
  }

  return {
    /** Every row, by account id. */
    async list(): Promise<ConnectorAccount[]> {
      return (await all<ConnectorAccountRow>(db, stmt('SELECT * FROM connector_accounts ORDER BY account_id'))).map(record)
    },

    async get(accountId: string): Promise<ConnectorAccount | null> {
      const r = await first<ConnectorAccountRow>(db, stmt('SELECT * FROM connector_accounts WHERE account_id = ?', accountId))
      return r && record(r)
    },

    /** Route A: a connect started. `last_state = 'connecting'`, with its `tools.connect_start` line. */
    connectStarted(accountId: string, connector: string, at: At): Promise<void> {
      return change(accountId, connector, { last_state: 'connecting' }, { action: 'tools.connect_start', accountId }, at)
    },

    /**
     * Route B: how a connect ended, with its `tools.connect` line. On `ok`, `connected` with who and when; otherwise
     * `lastState` is what the hub says now (`connected` if still active, else `failed`, `disconnected` or `never`), so
     * an abandoned or refused connect never sticks on `connecting`.
     */
    connectEnded(accountId: string, connector: string, outcome: ConnectOutcome, lastState: Exclude<ConnectorLastState, 'connecting'>, at: At): Promise<void> {
      const c: Change = outcome === 'ok' ? { last_state: 'connected', connected_by: at.actorId, connected_at_ms: at.nowMs } : { last_state: lastState }
      // A connect that succeeded is a new generation (`connected_at_ms`): grants on any other generation end.
      return change(accountId, connector, c, { action: 'tools.connect', accountId, outcome }, at,
        outcome === 'ok' ? applied => revokeAccountGrantsStmts(accountId, at.nowMs, at, applied) : undefined)
    },

    /** A pause or resume is the hub's (SignIn `paused`); here only its audit line, unguarded (no row changes). */
    async recordPause(accountId: string, line: AuditArgs, at: At): Promise<void> {
      await runBatch(db, [hook(auditInsert({ atMs: at.nowMs, actorId: at.actorId, args: line, target: { kind: 'connector', id: accountId }, requestId: at.requestId }, null))])
    },

    /**
     * Who paused each connector account and when, from its newest `tools.pause` audit line, for accounts whose newest line
     * is a pause. A later resume leaves the account out.
     */
    async lastPauses(): Promise<Record<string, { by: string; atMs: number }>> {
      const rows = await all<{ target_id: string; actor_id: string; at_ms: number; args_json: string }>(db, stmt(
        `SELECT target_id, actor_id, at_ms, args_json FROM audit_log
         WHERE id IN (SELECT MAX(id) FROM audit_log WHERE action = 'tools.pause' AND target_kind = 'connector' GROUP BY target_id)`,
      ))
      const out: Record<string, { by: string; atMs: number }> = {}
      for (const r of rows) {
        const { args, unreadable } = parseStoredAuditArgs('tools.pause', r.args_json)
        if (unreadable) { console.error({ event: 'audit_line_unreadable', id: r.target_id, action: 'tools.pause' }); continue }
        if (args.action !== 'tools.pause' || !args.paused) continue
        out[r.target_id] = { by: r.actor_id, atMs: r.at_ms }
      }
      return out
    },

    /**
     * When the agent last made an allowed read of the store, in a check or a task: null when none of its newest calls
     * was one. Rows are only ever added, so `rowid` is their order and the newest are found without an index on time.
     */
    async lastStoreRead(): Promise<number | null> {
      const r = await first<{ at_ms: number | null }>(db, stmt(
        `SELECT MAX(at_ms) AS at_ms FROM (SELECT at_ms, hook, tool, decision FROM tool_calls ORDER BY rowid DESC LIMIT ${NEWEST_CALLS})
          WHERE hook = 'PreToolUse' AND decision = 'allow' AND tool IN (SELECT value FROM json_each(?))`, JSON.stringify([...STORE_READS])))
      return r?.at_ms ?? null
    },

    /**
     * The hub's word on a connected account, copied in. The hub owns the sign-in, so its `connectedAt`
     * is the account's generation (the hub refuses a send whose `expect.connectedAtMs` differs), and its write store's
     * handle is the Shopify scope's `{ shop }`. Writes only when the row says something else (it was never recorded,
     * dated by the product's own clock, disconnected, or another handle); then it's one batch: `connected` with the hub's
     * date and handle, rev + 1, a `tools.connect` line by the system, and, when the generation moved, the grants on any
     * other generation revoked. Returns whether it wrote. Nothing is written for an account the hub doesn't call
     * active: a write on it is refused at `resolve` instead.
     *
     * The write store's currency too, as the hub read it. A read that failed (`currency: null`) keeps
     * the stored currency while the store is the same one, so a passing outage doesn't flip refunds off and on; another
     * store, or a new generation, takes the hub's word as it is (none, until the hub reads it).
     */
    async syncFromHub(accountId: string, connector: string, hub: { connectedAtMs: number; shop: string | null; currency: string | null }, at: At): Promise<boolean> {
      const r = await first<ConnectorAccountRow>(db, stmt('SELECT * FROM connector_accounts WHERE account_id = ?', accountId))
      // A disconnect at or after the connection date being written would read as disconnected (the claim's and `resolve`'s
      // rule), so it is cleared: the hub, which owns the sign-in, says the account is active since `connectedAtMs`.
      const disconnected = r !== null && r.disconnected_at_ms !== null && r.disconnected_at_ms >= hub.connectedAtMs
      const sameStore = r !== null && r.shop === hub.shop && r.connected_at_ms === hub.connectedAtMs
      const currency = hub.currency ?? (sameStore ? r.currency : null)
      if (r && r.last_state === 'connected' && !disconnected && r.connected_at_ms === hub.connectedAtMs && r.shop === hub.shop && r.currency === currency) return false
      const moved = r?.connected_at_ms !== hub.connectedAtMs
      await change(accountId, connector, { last_state: 'connected', connected_at_ms: hub.connectedAtMs, shop: hub.shop, currency, ...(disconnected ? { disconnected_at_ms: null } : {}) },
        { action: 'tools.connect', accountId, outcome: 'ok' }, at,
        moved ? applied => revokeAccountGrantsStmts(accountId, hub.connectedAtMs, at, applied) : undefined)
      return true
    },

    /** A disconnect, as one batch: `disconnected`, who and when, rev + 1, and its audit line. */
    recordDisconnect(accountId: string, connector: string, line: AuditArgs, at: At): Promise<void> {
      return change(accountId, connector, { last_state: 'disconnected', disconnected_by: at.actorId, disconnected_at_ms: at.nowMs }, line, at,
        applied => revokeAccountGrantsStmts(accountId, null, at, applied))
    },
  }
}

export type ConnectorAccountStore = ReturnType<typeof connectorAccountStore>
