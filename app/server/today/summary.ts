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
// Nothing a person, a store or the model wrote reaches the channel: a line is the card's kind in fixed words and its
// number, never the card's title.
import type { ConnectGateway } from '../../hub/index/contract.ts'
import type { MemberRole } from '../../shared/contract/members.ts'
import { PROBLEM_KINDS, gapWords, unitOf, unitParts } from '../../shared/contract/today-kinds.ts'
import type { ProblemKey } from '../../shared/contract/today-kinds.ts'
import { StoredTodayItemSchema } from '../../shared/contract/today.ts'
import type { StoredTodayItem } from '../../shared/contract/today.ts'
import { leftOutLine } from '../../shared/contract/today-reasons.ts'
import type { LeftOutCount } from '../../shared/contract/today-reasons.ts'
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
import type { ZoneFn } from '../routines/slots.ts'
import { MORNING_CHECK_ROUTINE, SUMMARY_CHAT } from './ids.ts'
import { brandZone, isKept, keptWords } from './result.ts'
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

/** Before each problem's line. */
export const LINE_MARK = '• '
/** One problem in one line. */
export function problemLine(item: Pick<StoredTodayItem, 'key' | 'number' | 'measure'>): string {
  // A kind a newer build stored, read after a rollback.
  if (!Object.hasOwn(PROBLEM_KINDS, item.key)) return 'Another problem on Today'
  const kind = item.key as ProblemKey
  const headline = headlineOf(kind, item.number, item.measure)
  const label = PROBLEM_KINDS[kind].label
  return headline?.figure === undefined ? label : `${label}: ${headline.figure} ${headline.words}`
}

/** A card kept because its tool couldn't be read still needs the team: it says from when, and leaves out its old number. */
export const keptLine = (key: string, foundMs: number, date: string, zone: ZoneFn): string => `${problemLine({ key, number: null })} (${keptWords(foundMs, date, zone)})`

/** The line about fixes still open from earlier days, or null for none. */
export const openFixesLine = (n: number): string | null => (n === 0 ? null : n === 1 ? '1 fix from an earlier day is still open.' : `${n} fixes from earlier days are still open.`)
export const OPEN_FIXES_LINE = /^(?:1 fix from an earlier day is|\d+ fixes from earlier days are) still open\.$/
/** The fixes it counts. Today keeps an earlier day's card for as long as its fix is open. A card found again today is today's, fix or not. */
export const openFixesAmong = (cards: readonly { id: string; local_date: string; claimed_at_ms: number; found_claimed_at_ms: number | null }[], date: string, fixes: Readonly<Record<string, unknown>> | undefined): number =>
  cards.filter(c => c.local_date !== date && !isKept(c) && fixes?.[c.id] !== undefined).length

/** How a check ended: what it couldn't read, in words, or that it gave no result at all. */
export type CheckEnd = { state: 'read'; unread: readonly string[]; partial: boolean } | { state: 'failed' } | { state: 'not_connected' }

/**
 * The post: the count as its bold line and a line each; a quiet day is one plain line (its title and text are the same).
 * `lines` are what the day's check found and the cards it kept unread. A fix still open from an earlier day (`openFixes`) isn't, so it's only counted
 * at the end, and a check with no result has no lines. What the team's rules left out of the check (`leftOut`) is the last
 * line, and a day a rule left out something urgent never reads as a quiet one.
 */
export function summaryPost(lines: readonly string[], end: CheckEnd, openFixes = 0, leftOut: readonly LeftOutCount[] = []): { title: string; text: string } {
  const still = [openFixesLine(openFixes)].filter(l => l !== null)
  const post = (title: string, text: readonly string[]) => ({ title, text: [...text, ...still].join('\n') || title })
  if (end.state !== 'read') {
    return post("The store wasn't checked today", [end.state === 'failed'
      ? "The store check didn't finish, so there may be problems it hasn't found."
      : "Shopify isn't connected, so the store wasn't checked."])
  }
  const out = end.state === 'read' ? leftOutLine(leftOut) : null
  if (out !== null) still.push(`${out.text}.`)
  const unread = end.unread.length > 0 ? `Not checked: ${end.unread.join(', ')}.` : null
  if (lines.length === 0) {
    return unread === null && !end.partial
      ? post(out?.urgent ? 'Your rules left out something urgent today' : 'Nothing needs the team today.', [])
      : post("The store check couldn't read everything", [`It found ${out === null ? 'no problems' : 'nothing outside your rules'} in what it read. ${unread ?? 'Some may be missing.'}`])
  }
  const note = unread ?? (end.partial ? "The store check couldn't read everything." : null)
  return post(lines.length === 1 ? '1 thing needs the team today' : `${lines.length} things need the team today`, [...lines.map(l => LINE_MARK + l), ...(note === null ? [] : [note])])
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
  const zone = intlZone(await brandZone(db))
  if (zone(nowMs).date !== date) return late()
  const again = (why: string, waitedToMs: number | undefined): TaskResult => {
    log('waiting', { why })
    ctx.scheduler.schedule({ id: task.id, kind: SUMMARY_TASK, dueAtMs: Math.max(nowMs, waitedToMs ?? 0) + AGAIN_MS, ...(waitedToMs === undefined ? {} : { payload: { waitedToMs } satisfies Waited }) }, task)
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
  const stored = await all<{ id: string; local_date: string; item_json: string; claimed_at_ms: number; found_claimed_at_ms: number | null }>(db, stmt('SELECT id, local_date, item_json, claimed_at_ms, found_claimed_at_ms FROM today_items WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(today.items.map(i => i.id))))
  const byId = new Map(stored.map(r => [r.id, r]))
  // A status card has no stored item: `checkEnd` says what it says.
  const cards = today.items.flatMap(i => byId.get(i.id) ?? [])
  const itemOf = (c: (typeof cards)[number]) => StoredTodayItemSchema.parse(JSON.parse(c.item_json))
  const kept = cards.filter(isKept)
  const lines = [
    ...cards.filter(c => !isKept(c) && (c.local_date === date || today.fixes?.[c.id] === undefined)).map(c => problemLine(itemOf(c))),
    ...kept.map(c => keptLine(itemOf(c).key, c.found_claimed_at_ms!, date, zone)),
  ]
  const post = summaryPost(lines, end, openFixesAmong(cards, date, today.fixes), today.leftOut)

  const requestId = `today-summary-${crypto.randomUUID()}`
  const connect = ctx.env.HUB_CONNECT as unknown as Pick<ConnectGateway, 'listAccounts'>
  const r = await openOutbox({
    db, requestId, now: () => nowMs,
    facts: outboxFacts({ db, hubAccounts: () => hubAccountFacts({ connect, db, nowMs, requestId, log: entry => console.log(entry) }) }),
    turnLive: async () => true, // The check's own post, made once its turn is over: no Stop ends it.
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
