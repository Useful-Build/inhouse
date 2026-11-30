// Stage 1 M5-K (N64): the public Slack channels background work may read (`proactive_slack_channels`, migration 0840).
// Separate from the notices list (`notify_channels`): listing a channel to read never lets the agent post there.
//
// Revision and concurrency: a removed channel keeps its row with `removed_at_ms`, so `COALESCE(MAX(rev), 0)` never goes
// backwards and a stale `ifRev` save can never pass. Every write runs in one atomic D1 batch:
// - At `ifRev = 0` (table empty), the audit line and multi-row `json_each` insert are both guarded by
//   `NOT EXISTS (SELECT 1 FROM proactive_slack_channels)`, avoiding D1's 100-parameter cap even at 50 channels.
// - At `ifRev >= 1`, every row mutation keeps `rev = ifRev` and checks `MAX(rev) = ifRev`; the audit line (when added
//   or removed is non-empty) also checks `MAX(rev) = ifRev`; the final statement bumps `rev` to `ifRev + 1` on one row,
//   checked on `MAX(rev) = ifRev`. A race loser changes 0 rows and writes 0 audit lines.
import type { AuditArgs } from '../../shared/contract/audit.ts'
import type { ProactiveSlackChannel, ProactiveSlackChannels } from '../../shared/contract/proactive.ts'
import { auditInsert } from '../db/audit.ts'
import type { AuditHook } from '../db/audit.ts'
import type { At } from '../db/members.ts'
import { all, first, runBatch, stmt } from '../db/sql.ts'
import type { SqlValue, Stmt } from '../db/sql.ts'

const REV = 'COALESCE((SELECT MAX(rev) FROM proactive_slack_channels), 0)'
const AUDIT_COLUMNS = 'INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)'

export type ProactiveSlackSave = { channels: readonly ProactiveSlackChannel[]; ifRev: number }

/** Standalone reader for unattended egress and polls (N64): every currently listed public channel id, sorted. */
export async function listProactiveSlackChannelIds(db: D1Database): Promise<string[]> {
  const rows = await all<{ channel_id: string }>(
    db,
    stmt('SELECT channel_id FROM proactive_slack_channels WHERE removed_at_ms IS NULL ORDER BY channel_id'),
  )
  return rows.map(r => r.channel_id)
}

/** Validated `slack_scope.changed` audit statement guarded by an arbitrary SQL predicate in the same batch. */
function guardedAudit(
  args: Extract<AuditArgs, { action: 'slack_scope.changed' }>,
  at: At,
  whereSql: string,
  whereParams: readonly SqlValue[],
): Stmt {
  // Run through `auditInsert` so `AuditArgsSchema` validates the args before any SQL executes.
  const plain = auditInsert({ atMs: at.nowMs, actorId: at.actorId, args, target: null, requestId: at.requestId }, null)
  return stmt(`${AUDIT_COLUMNS} SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${whereSql}`, ...plain.params, ...whereParams)
}

export function proactiveSlackStore({ db, hook = s => s }: { db: D1Database; hook?: AuditHook }) {
  async function list(): Promise<ProactiveSlackChannels> {
    const rev = (await first<{ rev: number }>(db, stmt(`SELECT ${REV} AS rev`)))!.rev
    const rows = await all<{ channel_id: string; name: string }>(
      db,
      stmt('SELECT channel_id, name FROM proactive_slack_channels WHERE removed_at_ms IS NULL ORDER BY lower(name), channel_id'),
    )
    return { rev, channels: rows.map(r => ({ channelId: r.channel_id, name: r.name })) }
  }

  return {
    list,
    listedChannelIds: () => listProactiveSlackChannelIds(db),
    /** Replaces the listed public channels at `ifRev`, or returns `conflict` with the current list if stale. */
    async save(input: ProactiveSlackSave, at: At): Promise<{ ok: ProactiveSlackChannels } | { conflict: ProactiveSlackChannels }> {
      const current = await list()
      if (current.rev !== input.ifRev) return { conflict: current }

      const before = new Map(current.channels.map(c => [c.channelId, c]))
      const after = new Map(input.channels.map(c => [c.channelId, c]))
      const added = input.channels.filter(c => !before.has(c.channelId))
      const removed = current.channels.filter(c => !after.has(c.channelId))
      const kept = input.channels.filter(c => before.has(c.channelId))
      const renamed = kept.filter(c => before.get(c.channelId)!.name !== c.name)

      const hasMembershipChange = added.length > 0 || removed.length > 0
      const auditArgs: Extract<AuditArgs, { action: 'slack_scope.changed' }> = {
        action: 'slack_scope.changed',
        added: added.map(c => c.channelId),
        removed: removed.map(c => c.channelId),
      }

      if (input.ifRev === 0) {
        // Table was empty when read; saving an empty list has no row to stamp, so confirm it is still empty.
        if (added.length === 0) {
          const recheck = await list()
          return recheck.rev === 0 ? { ok: recheck } : { conflict: recheck }
        }
        const stmts: Stmt[] = [
          hook(guardedAudit(auditArgs, at, 'NOT EXISTS (SELECT 1 FROM proactive_slack_channels)', [])),
          stmt(
            `INSERT INTO proactive_slack_channels (channel_id, name, added_by, added_at_ms, removed_at_ms, rev)
             SELECT json_extract(j.value, '$.channelId'), json_extract(j.value, '$.name'), ?, ?, NULL, 1
             FROM json_each(?) AS j
             WHERE NOT EXISTS (SELECT 1 FROM proactive_slack_channels)`,
            at.actorId, at.nowMs, JSON.stringify(added),
          ),
        ]
        const results = await runBatch(db, stmts)
        const inserted = results.at(-1)!.meta.changes
        return inserted === added.length ? { ok: await list() } : { conflict: await list() }
      }

      // `ifRev >= 1`: at least one row exists in `proactive_slack_channels` (removed rows stay).
      // Keep `MAX(rev) = ifRev` through all mutations and the audit insert, then bump `rev` to `ifRev + 1` last.
      const stmts: Stmt[] = []
      for (const c of removed) {
        stmts.push(stmt(
          `UPDATE proactive_slack_channels SET removed_at_ms = ? WHERE channel_id = ? AND removed_at_ms IS NULL AND ${REV} = ?`,
          at.nowMs, c.channelId, input.ifRev,
        ))
      }
      for (const c of renamed) {
        stmts.push(stmt(
          `UPDATE proactive_slack_channels SET name = ? WHERE channel_id = ? AND removed_at_ms IS NULL AND name <> ? AND ${REV} = ?`,
          c.name, c.channelId, c.name, input.ifRev,
        ))
      }
      for (const c of added) {
        stmts.push(stmt(
          `INSERT INTO proactive_slack_channels (channel_id, name, added_by, added_at_ms, removed_at_ms, rev)
           SELECT ?, ?, ?, ?, NULL, ? WHERE ${REV} = ?
           ON CONFLICT (channel_id) DO UPDATE SET
             name = excluded.name,
             added_by = excluded.added_by,
             added_at_ms = excluded.added_at_ms,
             removed_at_ms = NULL,
             rev = excluded.rev
           WHERE proactive_slack_channels.removed_at_ms IS NOT NULL`,
          c.channelId, c.name, at.actorId, at.nowMs, input.ifRev, input.ifRev,
        ))
      }
      if (hasMembershipChange) {
        stmts.push(hook(guardedAudit(auditArgs, at, `${REV} = ?`, [input.ifRev])))
      }
      stmts.push(stmt(
        `UPDATE proactive_slack_channels
         SET rev = ?
         WHERE rowid = (SELECT MIN(rowid) FROM proactive_slack_channels)
           AND ${REV} = ?`,
        input.ifRev + 1, input.ifRev,
      ))

      const results = await runBatch(db, stmts)
      const bumped = results.at(-1)!.meta.changes === 1
      return bumped ? { ok: await list() } : { conflict: await list() }
    },
  }
}

export type ProactiveSlackStore = ReturnType<typeof proactiveSlackStore>
