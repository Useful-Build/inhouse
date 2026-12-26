// The connections' sync from inside BrandAgent: at a turn's start and on the asks sweep, beside the
// Tools page's own (route 70). db/tool-connections.ts does the work (the hub's list into the copy, the tool rows, their
// lines and notices, once each); this file only says when, and never lets it hold anything else up:
// - At a turn's start it runs beside the start (the object's `waitUntil`), never in its way: the copy is for screens,
//   audit and the prompt, and nothing the start decides reads it (the hub decides every call itself).
// - On the asks sweep (every minute) it runs at most every `CONNECTIONS_SYNC_EVERY_MS`, the last run's time kept in the
//   object's `flags`; a failure is logged by its code and never fails the sweep (the asks it delivers come first).
// - A sync that wrote anything sends the sockets' `tools` and `notifications` notice (its batch may add a bell notice),
//   so an open Tools page and the bell read again.
// - When the hub refused an approved change as no tool it knows, for that one connection (`isReadNow`), so the card can say
//   its tool runs without asking now.
import type { ConnectGateway } from '../../../hub/index/contract.ts'
import { syncConnections } from '../../db/tool-connections.ts'
import { first, stmt } from '../../db/sql.ts'
import type { OutboxActionRow } from '../../outbox/types.ts'
import { safeError } from '../../safe-error.ts'
import type { LiveList } from '../../../shared/contract/keys.ts'

/** The sweep's own period for the sync (the asks sweep itself runs every minute). */
export const CONNECTIONS_SYNC_EVERY_MS = 5 * 60_000

export type ConnectionsSyncEnv = { DB: D1Database; HUB_CONNECT: unknown }

/** One sync, as the system. Resolves either way: a failure is logged by name and code, never thrown. */
export async function syncToolConnections(env: ConnectionsSyncEnv, why: 'run_start' | 'sweep' | 'send_refused', changed: (lists: readonly LiveList[]) => void, only?: string): Promise<'synced' | 'failed'> {
  const requestId = `connections-sync-${crypto.randomUUID()}`
  try {
    const r = await syncConnections({
      db: env.DB, hub: env.HUB_CONNECT as Pick<ConnectGateway, 'listConnections'>, requestId, now: () => Date.now(), ...(only === undefined ? {} : { only }),
      log: e => console.error({ ...e, requestId }),
    })
    if (r.ok) {
      // A write can change a tool and add its bell notice (a confirmed tool now hidden) in the same batch.
      if (r.writes > 0) changed(['tools', 'notifications'])
      return 'synced'
    }
    console.error({ event: 'tool_connections_sync_failed', why, requestId, code: r.code })
  } catch (err) {
    console.error({ event: 'tool_connections_sync_failed', why, requestId, error: safeError(err) })
  }
  return 'failed'
}

/**
 * Whether the connected tool this action calls is a read now. The hub just refused the change, so its connection is copied
 * first: the level may have moved a moment ago. A failure is logged and answers no, so the action's own result is still stored.
 */
export async function isReadNow(env: ConnectionsSyncEnv, row: Pick<OutboxActionRow, 'account_id' | 'scope_json'>, changed: (lists: readonly LiveList[]) => void): Promise<boolean> {
  await syncToolConnections(env, 'send_refused', changed, row.account_id)
  try {
    const { tool } = JSON.parse(row.scope_json) as { tool: string }
    return (await first(env.DB, stmt("SELECT 1 FROM tool_connection_tools WHERE account_id = ? AND name = ? AND mode = 'read' AND hidden IS NULL", row.account_id, tool))) !== null
  } catch (err) {
    console.error({ event: 'tool_level_unread', accountId: row.account_id, error: safeError(err) })
    return false
  }
}

const FLAG = 'connections_sync_ms'

/** The sweep's turn: a sync when the last one is `CONNECTIONS_SYNC_EVERY_MS` old (or there was none). */
export async function sweepToolConnections(sql: SqlStorage, env: ConnectionsSyncEnv, nowMs: number, changed: (lists: readonly LiveList[]) => void): Promise<'synced' | 'failed' | 'not_due'> {
  const last = sql.exec<{ value: number | string }>('SELECT value FROM flags WHERE key = ?', FLAG).toArray()[0]?.value
  if (last !== undefined && nowMs < Number(last) + CONNECTIONS_SYNC_EVERY_MS) return 'not_due'
  // Marked first: a sync that hangs or fails isn't tried again until the next period (each pass would otherwise retry).
  sql.exec('INSERT INTO flags (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', FLAG, nowMs)
  return syncToolConnections(env, 'sweep', changed)
}
