// The morning summary: one post a day to the Slack channel an Admin picked, after the day's first store check ends. Built
// here from Today's cards with no model call, and proposed through the outbox like any other Slack post, under the grant
// the pick gave (notify-slack/alerts-grant.ts), its daily limits and the brand's pause.
//
// Once a day: the action's id is the day's (`SUMMARY_CHAT`), and the outbox takes one action per id for good. So a check
// run again, a restart or a retried task finds the day's action and stops, and what became of its send (failed, or
// unclear and waiting for a person) never makes a second.
//
// A check the model service ended may get a second try (routines/retry.ts). The post waits for it, and says the store
// wasn't checked only once nothing more is coming: the second try failed too, never came, or was lost.
//
// No customer's name, email or order reaches the channel: only the stock kinds use the check's own title, which names a
// product; every other kind has fixed words. The hub escapes the text once, so a product title can't tag or link.
import type { ConnectGateway } from '../../hub/index/contract.ts'
import type { MemberRole } from '../../shared/contract/members.ts'
import { PROBLEM_KINDS, gapWords, unitOf, unitParts } from '../../shared/contract/today-kinds.ts'
import type { ProblemKey } from '../../shared/contract/today-kinds.ts'
import { StoredTodayItemSchema } from '../../shared/contract/today.ts'
import type { StoredTodayItem } from '../../shared/contract/today.ts'
import { TEXT_MAX, boundBody } from '../../shared/notify/bound.ts'
import { headlineOf } from '../../shared/today-headline.ts'
import { all, first, stmt } from '../db/sql.ts'
import { hubAccountFacts } from '../do/brand-agent/hub-accounts.ts'
import type { DueTask, TaskContext, TaskResult } from '../do/brand-agent/scheduler.ts'
import { summaryGrantOf, summaryRoutine } from '../notify-slack/alerts-grant.ts'
import { alertApprovalWaiting } from '../notify-slack/alerts-notices.ts'
import { outboxFacts } from '../outbox/facts.ts'
import { activeAdmins } from '../outbox/notify.ts'
import { SEND_KIND, sendTaskId } from '../outbox/send-task.ts'
import { GATE_OPEN } from '../outbox/sql.ts'
import { openOutbox } from '../outbox/store.ts'
import { pendingRetry } from '../routines/retry.ts'
import { intlZone } from '../routines/slots.ts'
import { MORNING_CHECK_ROUTINE, SUMMARY_CHAT } from './ids.ts'
import { brandZone } from './result.ts'
import { todayStore } from './store.ts'
import { storedSkippedTools } from './view.ts'
import { gapsOfSummary } from './words.ts'

export const SUMMARY_TASK = 'today-summary'
export const summaryTaskId = (localDate: string): string => `${SUMMARY_TASK}:${localDate}`
/** While Slack or the brand is paused, or the hub doesn't answer, it's tried again this often. */
const AGAIN_MS = 10 * 60_000
/** Past this after the check it's about ended, it's no morning summary: a channel picked at noon starts tomorrow. */
const LATE_MS = 2 * 3_600_000

// ---------- the words ----------

/** The kinds whose card title names a product. Any other's could carry a customer's or an order's words. */
const TITLED: readonly ProblemKey[] = ['low-stock', 'out-of-stock', 'oversold']
/** An email address or an order number: the check is told to leave them out, and a title that has one isn't used. */
const PRIVATE = /@|#\s*\d/

/** One problem in one line. */
export function problemLine(item: Pick<StoredTodayItem, 'key' | 'title' | 'number'>): string {
  // A kind a newer build stored, read after a rollback.
  if (!Object.hasOwn(PROBLEM_KINDS, item.key)) return 'Another problem on Today'
  const kind = item.key as ProblemKey
  if (TITLED.includes(kind) && !PRIVATE.test(item.title)) return item.title.replace(/\s+/g, ' ').trim()
  const headline = headlineOf(kind, item.number)
  const label = PROBLEM_KINDS[kind].label
  return headline?.figure === undefined ? label : `${label}: ${headline.figure} ${headline.words}`
}

/** How a check ended: what it couldn't read, in words, or that it gave no result at all. */
export type CheckEnd = { state: 'read'; unread: readonly string[]; partial: boolean } | { state: 'failed' } | { state: 'not_connected' }

/** The post: the count as its bold line and a line each; a quiet day is one plain line (its title and text are the same). */
export function summaryPost(lines: readonly string[], end: CheckEnd): { title: string; text: string } {
  const note = end.state === 'failed' ? "The store check didn't finish, so there may be problems it hasn't found."
    : end.state === 'not_connected' ? "Shopify isn't connected, so the store wasn't checked."
      : end.unread.length > 0 ? `Not checked: ${end.unread.join(', ')}.`
        : end.partial ? "The store check couldn't read everything." : null
  if (lines.length === 0) {
    const quiet = 'Nothing needs the team today.'
    if (note === null) return { title: quiet, text: quiet }
    return end.state === 'read'
      ? { title: "The store check couldn't read everything", text: `It found no problems in what it read. ${end.unread.length > 0 ? note : 'Some may be missing.'}` }
      : { title: "The store wasn't checked today", text: note }
  }
  const title = lines.length === 1 ? '1 thing needs the team today' : `${lines.length} things need the team today`
  const textOf = (shown: number) => [
    ...lines.slice(0, shown).map(l => `• ${l}`), ...(shown < lines.length ? [`And ${lines.length - shown} more on Today`] : []), ...(note === null ? [] : [note]),
  ].join('\n')
  // Slack's limit counts the text once cleaned and escaped, and a post over it is refused whole.
  let shown = lines.length
  while (shown > 0 && !boundBody(textOf(shown), { escape: false, max: TEXT_MAX }).ok) shown--
  return { title, text: textOf(shown) }
}

interface EndedSlot { slot_key: string; failure: string | null; result_text: string | null; ended_at_ms: number; run_id: string | null; turn_id: string | null; skipped_tools_json: string | null }

function checkEnd(s: EndedSlot): CheckEnd {
  if (s.failure === 'not_connected') return { state: 'not_connected' }
  if (s.failure !== null && s.failure !== 'incomplete') return { state: 'failed' }
  // A tool that went unread altogether is named once, by its name, and its parts aren't.
  const skipped = storedSkippedTools(s.skipped_tools_json, s.ended_at_ms) ?? []
  const parts = gapsOfSummary(s.result_text).areas.filter(g => !skipped.some(t => t.tool === unitParts(unitOf(g)!).tool)).map(gapWords)
  return { state: 'read', unread: [...skipped.map(t => t.name), ...parts], partial: s.failure === 'incomplete' }
}

// ---------- the task ----------

export type SummaryContext = Pick<TaskContext, 'nowMs' | 'env' | 'scheduler'>

/** The task's payload once it has waited for another check: until when, at least. */
interface Waited { waitedToMs: number }

const log = (outcome: string, more: Record<string, unknown> = {}) => console.log({ event: 'today_summary', outcome, ...more })

export async function todaySummary(task: DueTask, ctx: SummaryContext): Promise<TaskResult> {
  const db = ctx.env.DB
  const { nowMs } = ctx
  const date = task.id.slice(SUMMARY_TASK.length + 1)
  const channel = await first<{ channel_id: string }>(db, stmt('SELECT channel_id FROM notify_channels WHERE summary = 1 AND removed_at_ms IS NULL'))
  if (channel === null) return { done: true }
  if (await first(db, stmt('SELECT 1 AS one FROM outbox_actions WHERE chat_id = ? AND tool_use_id = ?', SUMMARY_CHAT, date))) return { done: true }
  const ended = await all<EndedSlot>(db, stmt(
    `SELECT slot_key, failure, result_text, ended_at_ms, run_id, turn_id, skipped_tools_json FROM routine_slots
     WHERE routine_id = ? AND local_date = ? AND state = 'ended' ORDER BY ended_at_ms, slot_key`, MORNING_CHECK_ROUTINE, date))
  const newest = ended.at(-1)
  if (newest === undefined) throw new Error(`today-summary: no store check has ended on ${date}`)
  const late = (): TaskResult => {
    log('too_late')
    return { done: true }
  }
  if (intlZone(await brandZone(db))(nowMs).date !== date) return late()
  const again = (why: string, waitedToMs: number | undefined): TaskResult => {
    log('waiting', { why })
    ctx.scheduler.schedule({ id: task.id, kind: SUMMARY_TASK, dueAtMs: Math.max(nowMs, waitedToMs ?? 0) + AGAIN_MS, ...(waitedToMs === undefined ? {} : { payload: { waitedToMs } satisfies Waited }) })
    return { done: true }
  }
  // A check with a result stands: a later one that failed takes nothing back, and is waited on for nothing.
  const read = ended.filter(s => checkEnd(s).state === 'read')
  const check = read.at(-1) ?? newest
  const end = checkEnd(check)
  if (end.state === 'failed') {
    // Another check's end runs this task at once. Looking again by itself is for one that never comes, or never ends.
    const retry = await pendingRetry(db, MORNING_CHECK_ROUTINE, nowMs)
    if (retry !== null) return again('second_try', Math.max(nowMs, retry.at_ms))
    if (await first(db, stmt("SELECT 1 AS one FROM routine_slots WHERE routine_id = ? AND local_date = ? AND state IN ('claimed', 'started')", MORNING_CHECK_ROUTINE, date))) return again('check_running', nowMs)
  }
  // From the day's first check with a result. While none has one, from the newest end, or from the end of the wait above.
  const waited = (task.payload as Waited | null)?.waitedToMs
  const fromMs = read[0]?.ended_at_ms ?? Math.max(newest.ended_at_ms, waited ?? 0)
  if (nowMs - fromMs > LATE_MS) return late()
  if (!(await first(db, stmt(GATE_OPEN)))) return again('paused', waited)

  // Asked for by the Admin who picked the channel, or by another once they've left: whoever it is hears if the send is unclear.
  const admins = await activeAdmins(db)
  const grant = await summaryGrantOf(db, channel.channel_id)
  if (grant === null || admins.length === 0) {
    // The setting says it isn't posting. Never a card: the pick was the approval, and it's over.
    log('no_permission')
    return { done: true }
  }
  const asker = { memberId: admins.includes(grant.grantedBy) ? grant.grantedBy : admins[0]!, role: 'admin' as const satisfies MemberRole }

  // Which cards are on Today is Today's own answer. What each fix is doing isn't part of it, so nobody is asked.
  const today = await todayStore({ db, tasks: { busyChats: async () => [] } }).read(nowMs)
  const stored = await all<{ id: string; item_json: string }>(db, stmt('SELECT id, item_json FROM today_items WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(today.items.map(i => i.id))))
  const byId = new Map(stored.map(r => [r.id, StoredTodayItemSchema.parse(JSON.parse(r.item_json))]))
  // A status card has no stored item: `checkEnd` says what it says.
  const lines = today.items.flatMap(i => { const item = byId.get(i.id); return item === undefined ? [] : [problemLine(item)] })
  const post = summaryPost(lines, end)

  const requestId = `today-summary-${crypto.randomUUID()}`
  const connect = ctx.env.HUB_CONNECT as unknown as Pick<ConnectGateway, 'listAccounts'>
  const r = await openOutbox({
    db, requestId, now: () => nowMs,
    facts: outboxFacts({ db, hubAccounts: () => hubAccountFacts({ connect, db, nowMs, requestId, log: entry => console.log(entry) }) }),
    schedule: async (actionId, atMs) => { ctx.scheduler.schedule({ id: sendTaskId(actionId), kind: SEND_KIND, dueAtMs: atMs }) },
  }).request(
    {
      asker, origin: 'routine', routine: await summaryRoutine(), chatId: SUMMARY_CHAT, nowMs, jobId: null,
      invocation: { runId: check.run_id ?? check.slot_key, turnId: check.turn_id ?? check.slot_key, toolUseId: date },
    },
    { operation: 'slack.channel.post', args: { channel: channel.channel_id, ...post } },
    { mode: 'tool' },
  )
  // Slack paused or signed out, or a hub that didn't answer.
  if (r.outcome === 'refused' && r.reason === 'account_unavailable') return again(r.reason, waited)
  if (r.outcome === 'refused') console.error({ event: 'today_summary_refused', reason: r.reason })
  else log(r.outcome, { actionId: r.action.id })
  // Past the day's limit of Slack posts it's a card, as for any post.
  if (r.outcome === 'waiting') await alertApprovalWaiting(ctx.env, r.action.id, { nowMs })
  return { done: true }
}
