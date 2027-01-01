// The Usage page's API (P3, p3-design sections 3 and 9): route 42, `GET /api/usage?month=YYYY-MM`, baseline (member,
// admin, inhouse). From D1 only. `capReached` and `alertCrossed` are computed on every read from the cap as Settings
// holds it now and the month's spend, so a raised cap clears them at once. Money is shown in USD cents (`Money.minor`):
// the ledger is micro-USD, rounded half up to the cent here and only here.
import { z } from 'zod'
import { modelName } from '../../shared/model-name.ts'
import type { UsageData, UsageRow } from '../../shared/contract/usage.ts'
import { readQuery, storesOf } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { apiError, apiJson } from '../http.ts'
import { imageModelName } from '../model/image-models.ts'
import { START_HOLD_MICRO } from './ledger.ts'
import { MONTH_KEY, monthName } from './month.ts'
import type { UsageGroupRow, UsageMonthView } from './store.ts'

const QuerySchema = z.object({ month: z.string().regex(MONTH_KEY).optional() }).strict()

// Each amount is rounded on its own, so rows and days may not sum to the total by a cent or so.
const money = (micro: number) => ({ minor: Math.round(micro / 10_000), currency: 'USD' })
const questions = (n: number) => `${n} ${n === 1 ? 'question' : 'questions'}`

const personRow = (r: UsageGroupRow): UsageRow => ({
  name: r.name ?? 'Former member', sub: questions(r.questions), spent: money(r.micro), conversations: r.conversations,
})
const runs = (n: number) => `${n} ${n === 1 ? 'run' : 'runs'}`
const jobRow = (r: UsageGroupRow): UsageRow => ({
  name: r.name ?? 'Other routines', sub: runs(r.questions), spent: money(r.micro), conversations: r.conversations,
})
// A model's row never names a mode: two modes may run one model, and an Admin may change which. One only routines ran on
// has spend and no question, so it gives no count.
const modelRow = (r: UsageGroupRow): UsageRow => ({
  name: modelName(r.key) ?? imageModelName(r.key) ?? r.key, sub: r.questions === 0 ? '' : questions(r.questions), spent: money(r.micro), conversations: r.conversations,
})

/** The view as the shared contract's `UsageData`. */
export function toUsageData(v: UsageMonthView): UsageData {
  return {
    month: monthName(v.month),
    monthKey: v.month,
    cap: money(v.capMicro),
    alertAt: v.alertPct,
    total: money(v.spentMicro),
    conversations: v.conversations,
    questionsAsked: v.questions,
    jobsRun: v.jobsRun,
    daily: v.dailyMicro.map(money),
    // A routine's turns are jobs: `jobsRun` and the Job rows (by routine). They are not questions and not a person's row, so
    // spend by person plus spend by job is the month's total, as is spend by model. `tool` stays empty: the ledger holds no
    // per-tool spend, and the product's Usage page doesn't offer the tab.
    breakdown: { person: v.people.map(personRow), job: v.jobs.map(jobRow), model: v.models.map(modelRow), tool: [] },
    // This month: "new chats are refused", the ledger's own reserve rule (cap − spent < the start hold), so the page and
    // the ledger never disagree (no cap reads as reached). A finished month: the same rule on the cap its ledger recorded,
    // since holds stop the spend just under the cap, never at it (no cap recorded reads as not reached).
    capReached: v.capMicro - v.spentMicro < START_HOLD_MICRO && (v.current || v.capMicro > 0),
    alertCrossed: v.capMicro > 0 && v.spentMicro * 100 >= v.capMicro * v.alertPct,
    months: v.months,
    alertsChannel: v.alertsChannel,
  }
}

/** Route 42, `GET /api/usage?month`. W4. */
export async function getUsage(c: ApiCtx): Promise<Response> {
  const query = readQuery(c.request, QuerySchema)
  if ('error' in query) return query.error
  const view = await storesOf(c).usage.month({ month: query.ok.month ?? null, nowMs: c.nowMs })
  if (!view) return apiError('invalid')
  return apiJson(toUsageData(view))
}
