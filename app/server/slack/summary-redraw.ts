// The day's morning summary, kept true after it's posted: a line whose card is handled is ticked and loses its button, one
// that comes back (an Undo, a later check) has it again, and the title counts. The day after, its buttons go for good.
//
// Every edit is the whole message, worked out from Today as it is then, so two changes at once can't undo each other. One
// task a day does it (`slack-summary:<date>`). It's made once the post went out, stays due at the day's end, and is only
// brought forward when Today's cards change: a day with no summary costs nothing. It never posts, and it edits only what
// the bot posted, as Slack lets no one else (https://docs.slack.dev/reference/methods/chat.update, read 2026-12-26: about
// 50 edits a minute; `edit_window_closed` is the workspace's own setting, and an edit refused for good).
import { z } from 'zod'
import type { TodayAnswer } from '../../shared/contract/today.ts'
import { all, first, stmt } from '../db/sql.ts'
import { openStores } from '../db/stores.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import type { Scheduler, TaskHandler } from '../do/brand-agent/scheduler.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { instantOf, intlZone, nextDate } from '../routines/slots.ts'
import { safeError } from '../safe-error.ts'
import { foundSince } from '../today/fixes.ts'
import type { FixTasks } from '../today/fixes.ts'
import { MORNING_CHECK_ROUTINE, SUMMARY_CHAT } from '../today/ids.ts'
import { brandZone, VALID_SLOT } from '../today/result.ts'
import { todayStore } from '../today/store.ts'
import { LINE_MARK, OPEN_FIXES_LINE, openFixesAmong, openFixesLine } from '../today/summary.ts'
import { slackBotOf } from './bot.ts'
import { must, Refused } from './outcome.ts'
import { mayWrite } from './room.ts'
import { POST_AGAIN_MS } from './say.ts'
import type { SayDeps } from './say.ts'
import { summaryLines, summaryMessage } from './summary.ts'
import type { SummaryLine } from './summary.ts'

const PostSchema = z.object({ ts: z.string(), bot: z.boolean(), items: z.array(z.object({ id: z.string(), fix: z.boolean() }).nullable()) })

/** The title once `n` of the `of` problems are handled. */
export const handledTitle = (n: number, of: number): string =>
  (n < of ? `${n} of ${of} handled today` : of === 1 ? 'Handled today' : of === 2 ? 'Both handled today' : `All ${of} handled today`)

interface CardRow { line: string; id: string; key: string; found_claimed_at_ms: number | null; reason: string | null; checked: number }

/**
 * How each line's card was handled, by the line's item; none while it's still to do. The same test as a press on its button
 * (fix.ts). A card is followed by its kind, as Today has one of a kind: found again on a later day it has a new id.
 */
async function handledOf(db: D1Database, ids: readonly string[], now: TodayAnswer, date: string): Promise<Map<string, string>> {
  const rows = await all<CardRow>(db, stmt(
    `SELECT l.id AS line, i.id, i.key, i.found_claimed_at_ms, a.reason,
       EXISTS (SELECT 1 FROM routine_slots WHERE routine_id = ? AND local_date = ? AND ${VALID_SLOT} AND claimed_at_ms > i.claimed_at_ms) AS checked
     FROM today_items l JOIN today_items i ON i.key = l.key AND i.claimed_at_ms >= l.claimed_at_ms AND i.local_date <= ? LEFT JOIN today_aside a ON a.item_id = i.id
     WHERE l.id IN (SELECT value FROM json_each(?)) ORDER BY i.claimed_at_ms, i.local_date`, MORNING_CHECK_ROUTINE, date, date, JSON.stringify(ids)))
  const out = new Map<string, string>()
  for (const [line, card] of new Map(rows.map(r => [r.line, r]))) {
    const covers = now.fixed?.find(f => f.cardId === card.id)
    // Only a fix whose every change went through may be called fixed.
    if (covers !== undefined) out.set(line, covers.result.verdict === 'done' ? 'Fixed' : 'Closed')
    else if (now.items.some(i => i.id === card.id)) continue
    // A later check has no card for what was fixed, so the fix covers none.
    else if (now.fixed?.some(f => f.kind === card.key && f.cardId === null && f.result.verdict === 'done' && !foundSince(card, f.closedAt.ms))) out.set(line, 'Fixed')
    else if (card.reason !== null) out.set(line, card.reason === 'done' ? 'Done' : 'Set aside')
    // Not only off Today, where nothing is listed while the store check is off or its store is gone: a check looked again.
    else if (card.checked === 1) out.set(line, 'No longer found')
  }
  return out
}

export type RedrawDeps = Omit<SayDeps, 'store'> & { db: D1Database; store: Pick<SayDeps['store'], 'setup'>; tasks: FixTasks }

/**
 * Shows the summary of `date` as Today is now. `shown`: what it showed last (null: as it was posted), so one that would look
 * the same isn't edited. Answers what it shows now and when its day ends, or null once there's nothing more to do.
 */
export async function redrawSummary(d: RedrawDeps, date: string, shown: string | null): Promise<{ shown: string | null; endsAtMs: number } | null> {
  const row = await first<Pick<OutboxActionRow, 'state' | 'args_json' | 'scope_json' | 'result_json'>>(d.db, stmt('SELECT state, args_json, scope_json, result_json FROM outbox_actions WHERE chat_id = ? AND tool_use_id = ?', SUMMARY_CHAT, date))
  if (row === null || row.state !== 'sent' || row.result_json === null) return null
  const post = PostSchema.optional().parse((JSON.parse(row.result_json) as { post?: unknown }).post)
  if (post?.bot !== true) return null
  const args = JSON.parse(row.args_json) as { title: string; text: string }
  const posted = summaryLines(args, post.items)
  const isProblem = (l: SummaryLine) => l.text.startsWith(LINE_MARK)
  const of = posted.filter(isProblem).length
  if (of === 0) return null

  const endsAtMs = instantOf(intlZone(await brandZone(d.db)), nextDate(date), '00:00')
  const over = d.now() >= endsAtMs
  // Once the day is over, as it stood at its end: the next day's Today is about other cards.
  const now = await todayStore({ db: d.db, tasks: d.tasks }).read(Math.min(d.now(), endsAtMs - 1))
  const handled = await handledOf(d.db, posted.flatMap(l => l.item?.id ?? []), now, date)
  const lines: SummaryLine[] = []
  for (const l of posted) {
    if (!OPEN_FIXES_LINE.test(l.text)) lines.push({ ...l, handled: l.item === null ? null : handled.get(l.item.id) ?? null })
    else {
      const cards = await all<{ id: string; local_date: string; claimed_at_ms: number; found_claimed_at_ms: number | null }>(d.db, stmt(
        'SELECT id, local_date, claimed_at_ms, found_claimed_at_ms FROM today_items WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(now.items.map(i => i.id))))
      const text = openFixesLine(openFixesAmong(cards, date, now.fixes))
      if (text !== null) lines.push({ ...l, text })
    }
  }
  const n = lines.filter(l => l.handled !== null).length
  const title = n === 0 ? args.title : handledTitle(n, of)
  const looks = (t: string, ls: readonly SummaryLine[], ended: boolean) => JSON.stringify([t, ls.map(l => [l.text, l.handled]), ended])
  const look = looks(title, lines, over)
  if (look === (shown ?? looks(args.title, posted, false))) return { shown, endsAtMs }

  const { on, channels } = await d.store.setup()
  const { channelId } = JSON.parse(row.scope_json) as { channelId: string }
  // Off, or not in this channel any more: it's shown if Inhouse is back there the same day.
  if (on === null || !await mayWrite(d, channels, { channelId, shared: true })) return over ? null : { shown, endsAtMs }
  must(await d.bot('edit', { channelId, ts: post.ts, ...summaryMessage(title, lines, over ? null : on.origin) }))
  return over ? null : { shown: look, endsAtMs }
}

// ---------- the task ----------

export const SLACK_SUMMARY_KIND = 'slack-summary'
export const slackSummaryTask = (date: string) => `${SLACK_SUMMARY_KIND}:${date}`
/** Cards are often handled a few at a time: one edit shows them all. */
const SOON_MS = 2000
/** With the wait below, tried for most of a day: a summary left as it is keeps buttons for what's handled. */
const TRIES_MAX = 30
const TRY_WAIT_MAX_MS = 3_600_000
/** `shown`: what the message shows (`redrawSummary`), or '' while that isn't known, which no message looks like. */
interface Kept { tries: number; shown: string | null }

/** The day's summary went out. */
export const followSummary = (scheduler: Pick<Scheduler, 'schedule'>, date: string, nowMs: number): void =>
  scheduler.schedule({ id: slackSummaryTask(date), kind: SLACK_SUMMARY_KIND, dueAtMs: nowMs, payload: { tries: 0, shown: null } satisfies Kept })

/** Today's cards changed: a summary that's followed is looked at soon. */
export function summaryMayDiffer(sql: SqlStorage, scheduler: Pick<Scheduler, 'schedule'>, nowMs: number): void {
  const dueAtMs = nowMs + SOON_MS
  for (const t of sql.exec<{ id: string; payload_json: string }>('SELECT id, payload_json FROM due_tasks WHERE kind = ? AND due_at_ms > ?', SLACK_SUMMARY_KIND, dueAtMs).toArray()) {
    scheduler.schedule({ id: t.id, kind: SLACK_SUMMARY_KIND, dueAtMs, payload: { ...JSON.parse(t.payload_json) as Kept, tries: 0 } satisfies Kept })
  }
}

/** The days being drawn now. This object is the only one that draws them, and two edits at once could land in the wrong order. */
const drawing = new Set<string>()

/** Draws beside the scheduler, which runs one task at a time, and stays due as its own backstop meanwhile. */
export const slackSummary: TaskHandler = async (task, ctx) => {
  const date = task.id.slice(SLACK_SUMMARY_KIND.length + 1)
  const { tries, shown } = task.payload as Kept
  const at = (dueAtMs: number, payload: Kept) => ctx.scheduler.schedule({ id: task.id, kind: SLACK_SUMMARY_KIND, dueAtMs, payload })
  if (tries >= TRIES_MAX) {
    console.error({ event: 'slack_summary_dropped', date })
    return { done: true }
  }
  if (drawing.has(date)) {
    at(Date.now() + 1000, { tries, shown })
    return { done: true }
  }
  drawing.add(date)
  // An edit cut off part way may have landed or not.
  at(Date.now() + POST_AGAIN_MS, { tries: tries + 1, shown: '' })
  const due = () => ctx.sql.exec<{ gen: number; due_at_ms: number }>('SELECT gen, due_at_ms FROM due_tasks WHERE id = ?', task.id).toArray()[0]
  const mine = due()!.gen
  /** `dueAtMs`, or sooner where a card changed while this was drawn. */
  const unlessSooner = (dueAtMs: number) => { const t = due(); return t === undefined || t.gen === mine ? dueAtMs : t.due_at_ms }
  const d: RedrawDeps = { db: ctx.env.DB, store: openStores(ctx.env).slack, bot: slackBotOf(ctx.env, `slack-summary-${date}`), tasks: brandAgent(ctx.env), now: Date.now }
  ctx.waitUntil(redrawSummary(d, date, shown).then(
    r => { if (r === null) ctx.scheduler.cancel(task.id); else at(unlessSooner(r.endsAtMs), { tries: 0, shown: r.shown }) },
    (err: unknown) => {
      console.error({ event: 'slack_summary_failed', date, error: safeError(err) })
      if (err instanceof Refused) ctx.scheduler.cancel(task.id)
      else at(unlessSooner(Date.now() + Math.min(500 * 2 ** tries, TRY_WAIT_MAX_MS)), { tries: tries + 1, shown: '' })
    },
  ).finally(() => drawing.delete(date)))
  return { done: true }
}
