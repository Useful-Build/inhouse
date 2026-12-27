// The day's morning summary, kept true after it's posted: a line whose card is handled is ticked and loses its button, one
// that comes back (an Undo, a later check) has it again, and the title counts. The day after, its buttons go for good.
//
// Every edit is the whole message, worked out from Today as it is then, so two changes at once can't undo each other, and
// a line is ticked only where Today itself says its problem is handled or gone. One task a day does it
// (`slack-summary:<date>`). It's made once the post went out, stays due at the day's end, and is only brought forward when
// Today's cards change: a day with no summary costs nothing. It never posts, and it edits only what
// the bot posted, as Slack lets no one else (https://docs.slack.dev/reference/methods/chat.update, read 2026-12-26: about
// 50 edits a minute; `edit_window_closed` is the workspace's own setting, and an edit refused for good).
import { z } from 'zod'
import type { TodayAnswer, TodayFixed } from '../../shared/contract/today.ts'
import { all, first, stmt } from '../db/sql.ts'
import { openStores } from '../db/stores.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import type { Scheduler, TaskHandler } from '../do/brand-agent/scheduler.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { instantOf, intlZone, nextDate } from '../routines/slots.ts'
import type { ZoneFn } from '../routines/slots.ts'
import { safeError } from '../safe-error.ts'
import { closedKey, finishedFixes } from '../today/fix-close.ts'
import { FIXED_SHOWN_MS, foundSince } from '../today/fixes.ts'
import type { FixTasks } from '../today/fixes.ts'
import { MORNING_CHECK_ROUTINE, SUMMARY_CHAT } from '../today/ids.ts'
import { brandZone, VALID_SLOT } from '../today/result.ts'
import { hides, todayStore } from '../today/store.ts'
import { foundPastCap } from '../today/words.ts'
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

const DONE = 'Done', SET_ASIDE = 'Set aside'

/** What the message says: its title and its lines. */
interface View { title: string; lines: SummaryLine[] }
/** A line's card, with when its kind was last found, and the set-aside record of the kind's newest card with when that card turned red. */
interface CardRow {
  id: string; key: string; local_date: string; claimed_at_ms: number; found_claimed_at_ms: number | null; last_found_ms: number | null
  aside: 'snoozed' | 'dismissed' | 'declined' | 'done' | null; aside_at_ms: number | null; red_at_ms: number | null
}

/**
 * The summary as Today is `now`. A line follows its kind, as Today has one card of a kind, whose id may change with the day
 * it was found. Only Today's own word ticks one: a fix that covers the card, its handled cards, or its receipt's word that the
 * newest check read the kind in full and found none. Where Today says nothing of the kind (its tool is off, a rule leaves it
 * out), a set-aside is read from its own record, which an Undo empties, and what a fix or a check came to stays as it was in
 * `last`. A line that was never handled stays open with no button: a press would only be told it isn't on Today any more.
 */
async function viewOf(db: D1Database, posted: View, last: View | null, now: TodayAnswer, date: string, nowMs: number, zone: ZoneFn): Promise<View> {
  const ids = [...posted.lines.flatMap(l => l.item?.id ?? []), ...now.items.map(i => i.id), ...(now.handled ?? []).map(h => h.item.id)]
  const cards = new Map((await all<CardRow>(db, stmt(
    `SELECT i.id, i.key, i.local_date, i.claimed_at_ms, i.found_claimed_at_ms, (SELECT MAX(k.found_claimed_at_ms) FROM today_items k WHERE k.key = i.key) AS last_found_ms,
       a.reason AS aside, a.at_ms AS aside_at_ms, json_extract(n.item_json, '$.redAtMs') AS red_at_ms
     FROM today_items i JOIN today_items n ON n.id = (SELECT k.id FROM today_items k WHERE k.key = i.key ORDER BY k.local_date DESC LIMIT 1)
       LEFT JOIN today_aside a ON a.item_id = n.id
     WHERE i.id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids)))).map(c => [c.id, c]))
  const check = await first<{ result_text: string | null }>(db, stmt(
    `SELECT result_text FROM routine_slots WHERE routine_id = ? AND local_date = ? AND ${VALID_SLOT} ORDER BY claimed_at_ms DESC LIMIT 1`, MORNING_CHECK_ROUTINE, date))
  const finished = now.fixed === undefined || now.fixed.length === 0 ? new Set<string>() : await finishedFixes(db, nowMs - FIXED_SHOWN_MS, nowMs)
  // A kind found past the cards a check may have is only counted, never named, so none can be called clear.
  const clear = new Set<string>(check === null || foundPastCap(check.result_text) ? [] : now.receipt?.flatMap(r => (r.state === 'clear' ? [r.key] : [])))

  const drawn = (l: SummaryLine): SummaryLine => {
    if (l.item === null) return l
    const before = last?.lines.find(b => b.text === l.text)?.handled ?? null
    const silent = { ...l, item: { ...l.item, fix: false } }
    const card = cards.get(l.item.id)
    if (card === undefined) return { ...silent, handled: before }
    const { key } = card
    const fixes = (now.fixed ?? []).filter(f => f.kind === key)
    const covers = fixes.find(f => f.cardId !== null)
    // Only a finished fix may be called fixed: not one that put orders on hold, or whose stock is still on its way.
    const cameTo = (f: TodayFixed) => (finished.has(closedKey(f.kind, f.closedAt.ms)) ? 'Fixed' : 'Closed')
    if (covers !== undefined) return { ...l, handled: cameTo(covers) }
    const listed = now.items.find(i => cards.get(i.id)?.key === key)
    if (listed !== undefined) return l.item.fix ? { ...l, item: { ...l.item, id: listed.id } } : l
    const aside = now.handled?.find(h => cards.get(h.item.id)?.key === key)
    if (aside !== undefined) return { ...l, handled: aside.aside.reason === 'done' ? DONE : SET_ASIDE }
    // The next check has no card for what was fixed, so the fix covers none.
    const over = fixes.find(f => f.result.verdict === 'done' && !foundSince({ found_claimed_at_ms: card.last_found_ms }, f.closedAt.ms))
    if (over !== undefined) return { ...l, handled: cameTo(over) }
    // A card set aside and then dropped by a check is on no list of Today's. Its record still says what Today's handled
    // list would: set aside that day, and not undone or found red since.
    if (card.aside_at_ms !== null && zone(card.aside_at_ms).date === date && hides({ reason: card.aside, at_ms: card.aside_at_ms }, nowMs, zone, card.red_at_ms ?? undefined)) {
      return { ...l, handled: card.aside === 'done' ? DONE : SET_ASIDE }
    }
    // The rest is kept from the last look. A fix that isn't done any more can't go on saying it was.
    if (before !== null && before !== DONE && before !== SET_ASIDE) return { ...l, handled: before === 'Fixed' && fixes.length > 0 ? 'Closed' : before }
    return clear.has(key) ? { ...l, handled: 'No longer found' } : silent
  }
  const stillOpen = openFixesLine(openFixesAmong(now.items.flatMap(i => cards.get(i.id) ?? []), date, now.fixes))
  const lines = posted.lines.flatMap(l => (!OPEN_FIXES_LINE.test(l.text) ? [drawn(l)] : stillOpen === null ? [] : [{ ...l, text: stillOpen }]))
  const n = lines.filter(l => l.handled !== null).length
  return { title: n === 0 ? posted.title : handledTitle(n, lines.filter(isProblem).length), lines }
}
const isProblem = (l: SummaryLine) => l.text.startsWith(LINE_MARK)

/**
 * What the task keeps. `view`: the summary as Today last was on its own day (null: not looked at yet). `shown`: what the
 * message looks like (null: as it was posted), or '' while an edit may have landed or not, which nothing looks like.
 * `idle`: nothing to do before the day's end. `again`: Today changed while it wasn't idle.
 */
interface Kept { tries: number; view: View | null; shown: string | null; idle: boolean; again: boolean }
export type RedrawDeps = Omit<SayDeps, 'store'> & { db: D1Database; store: Pick<SayDeps['store'], 'setup' | 'dropChannel'>; tasks: FixTasks; keep: (p: Partial<Kept>) => void }

/**
 * Edits the summary of `date` where it would look different. While its day lasts it's as Today is now. After that Today is
 * about another day, so it isn't read: the last view of the day stands, without its buttons. Answers what the message looks
 * like and when its day ends, or null once there's nothing more to do.
 */
export async function redrawSummary(d: RedrawDeps, date: string, kept: Pick<Kept, 'view' | 'shown'>): Promise<{ shown: string | null; endsAtMs: number } | null> {
  const row = await first<Pick<OutboxActionRow, 'state' | 'args_json' | 'scope_json' | 'result_json'>>(d.db, stmt('SELECT state, args_json, scope_json, result_json FROM outbox_actions WHERE chat_id = ? AND tool_use_id = ?', SUMMARY_CHAT, date))
  if (row === null || row.state !== 'sent' || row.result_json === null) return null
  const post = PostSchema.optional().parse((JSON.parse(row.result_json) as { post?: unknown }).post)
  if (post?.bot !== true) return null
  const args = JSON.parse(row.args_json) as { title: string; text: string }
  const posted: View = { title: args.title, lines: summaryLines(args, post.items) }
  if (!posted.lines.some(isProblem)) return null

  const zone = intlZone(await brandZone(d.db))
  const endsAtMs = instantOf(zone, nextDate(date), '00:00')
  const nowMs = d.now()
  const read = nowMs >= endsAtMs ? null : await viewOf(d.db, posted, kept.view, await todayStore({ db: d.db, tasks: d.tasks }).read(nowMs), date, nowMs, zone)
  // Asked again: a read that went past the day's end may hold the next day's work.
  const over = d.now() >= endsAtMs
  const view = over || read === null ? kept.view ?? posted : read
  d.keep({ view })
  const looks = (v: View, ended: boolean) => JSON.stringify([v, ended])
  const look = looks(view, over)
  if (look === (kept.shown ?? looks(posted, false))) return { shown: kept.shown, endsAtMs }

  const { on, channels } = await d.store.setup()
  const { channelId } = JSON.parse(row.scope_json) as { channelId: string }
  // Off, or not in this channel any more: it's shown if Inhouse is back there the same day.
  if (on === null || !await mayWrite(d, channels, { channelId, shared: true })) return over ? null : { shown: kept.shown, endsAtMs }
  d.keep({ shown: '' })
  must(await d.bot('edit', { channelId, ts: post.ts, ...summaryMessage(view.title, view.lines, over ? null : on.origin) }))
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

/** The day's summary went out. */
export const followSummary = (scheduler: Pick<Scheduler, 'ensure'>, date: string, nowMs: number): void =>
  scheduler.ensure({ id: slackSummaryTask(date), kind: SLACK_SUMMARY_KIND, dueAtMs: nowMs, payload: { tries: 0, view: null, shown: null, idle: false, again: false } satisfies Kept })

/**
 * Today's cards changed: a followed summary with nothing to do is looked at soon. One being drawn is only told, and looks
 * again after. One waiting out a failure keeps its wait and its count of tries: it reads Today anew when it's tried. A
 * quarantined one is left as it is, for whoever clears it. Never throws: it's told where every list's change is, and the
 * work that follows there (an approval's card, a report) must not be lost with it.
 */
export function summaryMayDiffer(sql: SqlStorage, scheduler: Pick<Scheduler, 'schedule'>, nowMs: number): void {
  try {
    for (const t of sql.exec<{ id: string; due_at_ms: number; payload_json: string }>("SELECT id, due_at_ms, payload_json FROM due_tasks WHERE kind = ? AND state = 'ready'", SLACK_SUMMARY_KIND).toArray()) {
      const kept = JSON.parse(t.payload_json) as Kept
      if (kept.again) continue
      scheduler.schedule({
        id: t.id, kind: SLACK_SUMMARY_KIND, dueAtMs: kept.idle ? Math.min(t.due_at_ms, nowMs + SOON_MS) : t.due_at_ms,
        payload: { ...kept, idle: false, again: !kept.idle } satisfies Kept,
      })
    }
  } catch (err) {
    console.error({ event: 'slack_summary_not_told', error: safeError(err) })
  }
}

/** The days being drawn now. This object is the only one that draws them, and two edits at once could land in the wrong order. */
const drawing = new Set<string>()

/** Draws beside the scheduler, which runs one task at a time, and stays due as its own backstop meanwhile. */
export const slackSummary: TaskHandler = async (task, ctx) => {
  const date = task.id.slice(SLACK_SUMMARY_KIND.length + 1)
  const start = task.payload as Kept
  if (start.tries >= TRIES_MAX) {
    console.error({ event: 'slack_summary_dropped', date })
    return { done: true }
  }
  /** The task as it's stored now: `summaryMayDiffer` may have written to it since. */
  const stored = () => {
    const t = ctx.sql.exec<{ due_at_ms: number; payload_json: string }>('SELECT due_at_ms, payload_json FROM due_tasks WHERE id = ?', task.id).one()
    return { dueAtMs: t.due_at_ms, kept: JSON.parse(t.payload_json) as Kept }
  }
  const keep = (p: Partial<Kept>, dueAtMs?: number) => {
    const now = stored()
    ctx.scheduler.schedule({ id: task.id, kind: SLACK_SUMMARY_KIND, dueAtMs: dueAtMs ?? now.dueAtMs, payload: { ...now.kept, ...p } satisfies Kept })
  }
  if (drawing.has(date)) {
    keep({}, Date.now() + 1000)
    return { done: true }
  }
  drawing.add(date)
  keep({ tries: start.tries + 1, idle: false, again: false }, Date.now() + POST_AGAIN_MS)
  const d: RedrawDeps = { db: ctx.env.DB, store: openStores(ctx.env).slack, bot: slackBotOf(ctx.env, `slack-summary-${date}`), tasks: brandAgent(ctx.env), now: Date.now, keep }
  ctx.waitUntil(redrawSummary(d, date, start).then(
    r => {
      if (r === null) return ctx.scheduler.cancel(task.id)
      const { again } = stored().kept
      keep({ tries: 0, shown: r.shown, idle: !again, again: false }, again ? Date.now() + SOON_MS : r.endsAtMs)
    },
    (err: unknown) => {
      console.error({ event: 'slack_summary_failed', date, error: safeError(err) })
      if (err instanceof Refused) ctx.scheduler.cancel(task.id)
      else keep({}, Date.now() + Math.min(500 * 2 ** start.tries, TRY_WAIT_MAX_MS))
    },
  ).finally(() => drawing.delete(date)))
  return { done: true }
}
