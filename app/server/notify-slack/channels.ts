// The channel list's store (p5-w4.md sections 7 and 10): read the listed channels, and save a whole new list in one
// batch with its audit line. The save is guarded on the rev it was read at: every statement checks the list's rev and
// the rev bump runs last, so a stale save changes nothing and answers `conflict`. Member ids only; no notice text.
// Stage 1 M2-N (Q3 = A): moving the alerts mark onto a channel gives the brand's grant to post there, and moving it off
// takes that grant back, in the same batch (./alerts-grant.ts says when a grant is made). `post` turns the grant off and
// on again where the mark stays. The list shows the alerts
// channel's live grant with its scope and daily limit. Stage 1 M3-C: and whether posting is on, with the limit a mark gives.
import type { AuditArgs } from '../../shared/contract/audit.ts'
import type { NotifyChannelList } from '../../shared/contract/notify-slack.ts'
import { auditInsert } from '../db/audit.ts'
import type { AuditHook } from '../db/audit.ts'
import { writeStamp } from '../db/ids.ts'
import type { At } from '../db/members.ts'
import { all, first, runBatch, stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'
import { revokeChannelGrantsStmts } from '../permissions/grants.ts'
import { ALERTS_GRANT, alertsGrantOf, alertsPosting, markGrantStmts, summaryGrant, summaryGrantOf, unmarkGrantStmts } from './alerts-grant.ts'

const REV = 'COALESCE((SELECT rev FROM notify_channel_list WHERE id = 1), 0)'

/**
 * `slackAccountId`: the brand's Slack account as the hub names it now (`mcp:<slug>`), which a new alerts mark's grant
 * is made on, as the morning summary's is; null (Slack not connected, or the hub not read) makes no grant.
 */
export type ChannelSave = { channels: { channelId: string; name: string }[]; alertsChannelId: string | null; /** Undefined: left where it is. */ summaryChannelId?: string | null | undefined; /** Undefined: moving the alerts mark gives the grant to post there, anything else leaves it. */ post?: boolean | undefined; ifRev: number; slackAccountId: string | null }

export function notifyChannelStore({ db, hook = s => s }: { db: D1Database; hook?: AuditHook }) {
  async function list(): Promise<NotifyChannelList> {
    const rev = (await first<{ rev: number }>(db, stmt(`SELECT ${REV} AS rev`)))!.rev
    const rows = await all<{ channel_id: string; name: string; alerts: number; summary: number }>(db, stmt(
      'SELECT channel_id, name, alerts, summary FROM notify_channels WHERE removed_at_ms IS NULL ORDER BY lower(name), channel_id',
    ))
    const channels = await Promise.all(rows.map(async r => {
      const c = {
        channelId: r.channel_id, name: r.name, alerts: r.alerts === 1,
        ...(r.summary === 1 ? { summary: { on: await summaryGrantOf(db, r.channel_id) !== null } } : {}),
      }
      // Only the alerts channel can hold the brand's grant (the mark is what gives it).
      const permission = c.alerts ? await alertsGrantOf(db, c) : null
      return permission ? { ...c, permission } : c
    }))
    return { rev, channels, posting: await alertsPosting(db) }
  }

  return {
    list,
    /** The new list, or `conflict` with the current one when `ifRev` is stale. */
    async save(input: ChannelSave, at: At): Promise<{ ok: NotifyChannelList } | { conflict: NotifyChannelList }> {
      const current = await list()
      if (current.rev !== input.ifRev) return { conflict: current }
      const stamp = writeStamp(at.requestId)
      const before = new Map(current.channels.map(c => [c.channelId, c]))
      const after = new Map(input.channels.map(c => [c.channelId, c]))
      const added = input.channels.filter(c => !before.has(c.channelId))
      const removed = current.channels.filter(c => !after.has(c.channelId))
      const kept = input.channels.filter(c => before.has(c.channelId))
      const guard = `AND ${REV} = ?`
      const stmts: Stmt[] = []
      for (const c of removed) {
        stmts.push(stmt(`UPDATE notify_channels SET removed_by = ?, removed_at_ms = ?, alerts = 0, summary = 0, req_id = ? WHERE channel_id = ? AND removed_at_ms IS NULL ${guard}`,
          at.actorId, at.nowMs, stamp, c.channelId, input.ifRev))
        // The grants to post there end with the listing, only where this removal applied.
        stmts.push(...revokeChannelGrantsStmts(c.channelId, at, {
          sql: 'SELECT 1 FROM notify_channels WHERE channel_id = ? AND req_id = ? AND removed_at_ms IS NOT NULL', params: [c.channelId, stamp],
        }))
      }
      // A kept row whose name changed at Slack first takes a placeholder no Slack name can be (`~` + its id), so two
      // channels swapping or chaining names never meet the lowercase-name index mid-batch (review round 1).
      for (const c of kept.filter(k => before.get(k.channelId)!.name !== k.name)) {
        stmts.push(stmt(`UPDATE notify_channels SET name = '~' || channel_id, req_id = ? WHERE channel_id = ? AND removed_at_ms IS NULL ${guard}`,
          stamp, c.channelId, input.ifRev))
      }
      // Rows losing the alerts mark first, so the one-alerts-channel index never sees two at once.
      const alertsOf = (id: string) => (id === input.alertsChannelId ? 1 : 0)
      for (const c of [...kept].sort((a, b) => alertsOf(a.channelId) - alertsOf(b.channelId))) {
        const a = alertsOf(c.channelId)
        stmts.push(stmt(`UPDATE notify_channels SET name = ?, alerts = ?, req_id = ? WHERE channel_id = ? AND removed_at_ms IS NULL AND (name <> ? OR alerts <> ?) ${guard}`,
          c.name, a, stamp, c.channelId, c.name, a, input.ifRev))
      }
      for (const c of [...added].sort((x, y) => alertsOf(x.channelId) - alertsOf(y.channelId))) {
        stmts.push(stmt(
          `INSERT INTO notify_channels (channel_id, name, alerts, added_by, added_at_ms, removed_by, removed_at_ms, req_id)
           SELECT ?, ?, ?, ?, ?, NULL, NULL, ? WHERE ${REV} = ?
           ON CONFLICT (channel_id) DO UPDATE SET name = excluded.name, alerts = excluded.alerts, added_by = excluded.added_by,
             added_at_ms = excluded.added_at_ms, removed_by = NULL, removed_at_ms = NULL, req_id = excluded.req_id
           WHERE notify_channels.removed_at_ms IS NOT NULL`,
          c.channelId, c.name, alertsOf(c.channelId), at.actorId, at.nowMs, stamp, input.ifRev,
        ))
      }
      const prevSummary = current.channels.find(c => c.summary)?.channelId ?? null
      const summary = input.summaryChannelId !== undefined ? input.summaryChannelId : prevSummary !== null && after.has(prevSummary) ? prevSummary : null
      // The summary's mark moves on its own, after the rows above and off the old channel first: it has its own
      // one-channel index, and swapping both marks between two channels has no order of rows that suits both.
      if (prevSummary !== summary) {
        const grant = await summaryGrant()
        if (prevSummary !== null) {
          stmts.push(stmt(`UPDATE notify_channels SET summary = 0, req_id = ? WHERE channel_id = ? AND summary = 1 ${guard}`, stamp, prevSummary, input.ifRev))
          stmts.push(...unmarkGrantStmts(prevSummary, grant, at, { sql: 'SELECT 1 FROM notify_channels WHERE channel_id = ? AND req_id = ? AND summary = 0', params: [prevSummary, stamp] }))
        }
        if (summary !== null) {
          stmts.push(stmt(`UPDATE notify_channels SET summary = 1, req_id = ? WHERE channel_id = ? AND removed_at_ms IS NULL ${guard}`, stamp, summary, input.ifRev))
          if (input.slackAccountId !== null) {
            stmts.push(...markGrantStmts(summary, grant, {
              sql: 'SELECT 1 FROM notify_channels WHERE channel_id = ? AND req_id = ? AND summary = 1 AND removed_at_ms IS NULL', params: [summary, stamp],
            }, at, input.slackAccountId))
          }
        }
      }
      const prevAlerts = current.channels.find(c => c.alerts)?.channelId ?? null
      const moved = prevAlerts !== input.alertsChannelId
      // The brand's grant follows the mark, only where this write changed the rows (they carry its stamp).
      if (moved && prevAlerts !== null) {
        stmts.push(...unmarkGrantStmts(prevAlerts, ALERTS_GRANT, at, { sql: 'SELECT 1 FROM notify_channels WHERE channel_id = ? AND req_id = ?', params: [prevAlerts, stamp] }))
      }
      if (input.alertsChannelId !== null) {
        // Turning posting on or off alone changes no row, so nothing carries this write's stamp: the list's rev, bumped
        // last, says whether this save is the one that applies.
        const marked = { sql: `SELECT 1 FROM notify_channels WHERE channel_id = ? AND alerts = 1 AND removed_at_ms IS NULL ${guard}`, params: [input.alertsChannelId, input.ifRev] }
        if (input.post === false) stmts.push(...unmarkGrantStmts(input.alertsChannelId, ALERTS_GRANT, at, marked))
        else if ((moved || input.post) && input.slackAccountId !== null) stmts.push(...markGrantStmts(input.alertsChannelId, ALERTS_GRANT, marked, at, input.slackAccountId))
      }
      const args: AuditArgs = {
        action: 'notify.channels',
        added: added.map(c => c.channelId),
        removed: removed.map(c => c.channelId),
        ...(moved ? { alerts: input.alertsChannelId } : {}),
        ...(prevSummary !== summary ? { summary } : {}),
      }
      // Written only when a row carries this write's stamp (a save that changed nothing writes no line).
      stmts.push(hook(auditInsert({ atMs: at.nowMs, actorId: at.actorId, args, target: null, requestId: at.requestId }, { table: 'notify_channels', where: '1 = 1', params: [], stamp })))
      stmts.push(stmt(
        `INSERT INTO notify_channel_list (id, rev, updated_at_ms) SELECT 1, ?, ? WHERE ${REV} = ?
         ON CONFLICT (id) DO UPDATE SET rev = excluded.rev, updated_at_ms = excluded.updated_at_ms`,
        input.ifRev + 1, at.nowMs, input.ifRev,
      ))
      const results = await runBatch(db, stmts)
      const bumped = results.at(-1)!.meta.changes === 1
      return bumped ? { ok: await list() } : { conflict: await list() }
    },
  }
}

export type NotifyChannelStore = ReturnType<typeof notifyChannelStore>
