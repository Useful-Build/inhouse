// The spending alert (`s:alert`): when this month's spend reaches that share of the cap, every active admin's bell rings
// and the alerts channel gets a post, once per month, limit and level (a raised limit is a new warning to give). It also
// goes out once work pauses, which is a start hold short of the limit: at the 100% level spend stops before the level.
// Asked after every settled turn (index.ts) and by the
// hourly sweep, which is also the retry: the sends themselves (`notify_sends`, by key) say who was already told, so a
// repeat costs two reads and a failed one is made up for later. This month only: a turn settled into a finished month
// can't pause any work.
import { all, stmt } from '../db/sql.ts'
import { listedChannels, sendSystemNotice } from '../notify-slack/send.ts'
import { activeAdmins, chunks, MEMBERS_PER_NOTICE } from '../outbox/notify.ts'
import { START_HOLD_MICRO } from './ledger.ts'
import { monthOf } from './month.ts'
import { spendSettings } from './store.ts'

/** True when it told anyone. Throws when it couldn't: the next settle or sweep tries again. */
export async function alertSpend(env: { DB: D1Database; HUB_DELIVERY?: unknown }, opts: { nowMs: number }): Promise<boolean> {
  const db = env.DB
  const { tz, capMicro, alertPct } = await spendSettings(db)
  const month = monthOf(opts.nowMs, tz)
  const key = `spend-alert:${month}:${capMicro}:${alertPct}`
  const [row] = await all<{ spent_micro: number }>(db, stmt('SELECT spent_micro FROM usage_months WHERE month = ?', month))
  if (row === undefined || capMicro === 0) return false
  // The ledger's own rule for refusing a new turn.
  const paused = capMicro - row.spent_micro < START_HOLD_MICRO
  if (!paused && row.spent_micro * 100 < capMicro * alertPct) return false

  // A bell still `reserved` was cut before its notice: sent again, and finished (send.ts). A post is never sent twice.
  // `approvals` because `notify_sends.source` is a closed list (a CHECK) with no word for spending: the kind and key name it.
  const told = await all<{ kind: string; target: string }>(db, stmt(
    "SELECT kind, target FROM notify_sends WHERE source <> 'agent' AND source = 'approvals' AND system_key = ? AND notice_kind = 'spend_alert' AND (kind = 'slack' OR outcome <> 'reserved')", key,
  ))
  const members = (await activeAdmins(db)).filter(id => !told.some(t => t.kind === 'bell' && t.target === id))
  const post = !told.some(t => t.kind === 'slack') && (await listedChannels(db)).some(c => c.alerts)
  // With no delivery binding a post leaves no row, only an audit line: tried beside the bells, never again by itself.
  if (members.length === 0 && !(post && env.HUB_DELIVERY)) return false

  const groups = members.length > 0 ? chunks(members, MEMBERS_PER_NOTICE) : [[]]
  for (const [i, group] of groups.entries()) {
    const r = await sendSystemNotice(env, {
      key, source: 'approvals', kind: 'spend_alert',
      to: { ...(group.length > 0 ? { members: group } : {}), ...(post && i === 0 ? { alertsChannel: true as const } : {}) },
      body: paused
        ? 'Spending this month has reached your limit. Tasks, routines and jobs are paused until next month or until an admin raises it. See Usage for the details.'
        : `Spending this month has reached ${alertPct}% of your limit. See Usage for the details. Tasks, routines and jobs pause at the limit.`,
      link: { kind: 'today' },
    }, { nowMs: opts.nowMs })
    if (!r.ok) throw new Error(`spend alert: the notice was refused (${r.error})`)
  }
  return true
}
