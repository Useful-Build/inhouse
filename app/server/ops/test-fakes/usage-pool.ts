// The `usagePool` op (Stage 1 M5-L, N58): sets what the proactive pool has spent, so a spec can show the pool full, or a
// day at its pace or stop, without running background work. Body `{ op: 'usagePool', month, spentMicro, day? }`: the pool's
// month row for `month` (`YYYY-MM`, the brand's month) gets `spent_micro = spentMicro` (made with a cap of 0 if missing:
// the next reserve refreshes the cap from the gate), and `day` (`{ day: 'YYYY-MM-DD', spentMicro }`) the same on that day
// row. Holds are never set here: a hold with no turn or call behind it could never be given back. Answers the rows as
// written. The hook's `reset` puts every pool row's spend back to what its settled turns and calls add up to.
import { z } from 'zod'
import { isCalendarMonthSql, poolKeyOf } from '../../usage/pool.ts'
import { defineFakesOp, ok } from './registry.ts'

const MICRO = z.number().int().min(0).max(1_000_000_000_000)
const UsagePoolSchema = z.strictObject({
  op: z.literal('usagePool'),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  spentMicro: MICRO,
  day: z.strictObject({ day: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/), spentMicro: MICRO }).optional(),
})

export const usagePoolOp = defineFakesOp({
  name: 'usagePool',
  schema: UsagePoolSchema,
  async run(op, env) {
    const key = poolKeyOf(op.month)
    const stmts = [env.DB.prepare(`INSERT INTO usage_months (month, cap_micro, spent_micro) VALUES (?, 0, ?)
      ON CONFLICT (month) DO UPDATE SET spent_micro = excluded.spent_micro`).bind(key, op.spentMicro)]
    if (op.day) {
      stmts.push(env.DB.prepare(`INSERT INTO usage_pool_days (day, spent_micro) VALUES (?, ?)
        ON CONFLICT (day) DO UPDATE SET spent_micro = excluded.spent_micro`).bind(op.day.day, op.day.spentMicro))
    }
    await env.DB.batch(stmts)
    const month = await env.DB.prepare('SELECT cap_micro, reserved_micro, spent_micro FROM usage_months WHERE month = ?').bind(key).first()
    const day = op.day ? await env.DB.prepare('SELECT reserved_micro, spent_micro FROM usage_pool_days WHERE day = ?').bind(op.day.day).first() : null
    return ok({ month, day })
  },
  async reset(env) {
    const settled = (where: string) => `(SELECT COALESCE(SUM(settled_micro), 0) FROM usage_turns WHERE final = 1 AND ${where})
      + (SELECT COALESCE(SUM(settled_micro), 0) FROM usage_calls WHERE state <> 'held' AND ${where})`
    await env.DB.batch([
      env.DB.prepare(`UPDATE usage_months SET spent_micro = ${settled('month = usage_months.month')}
        WHERE NOT ${isCalendarMonthSql('month')}`),
      env.DB.prepare(`UPDATE usage_pool_days SET spent_micro = ${settled('pool_day = usage_pool_days.day')}`),
    ])
  },
})
