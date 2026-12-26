// The morning summary as Inhouse's own bot says it, once it's on in the summary's channel: the same words, a line at a time,
// each problem with a button that starts its fix (fix.ts). It's still the outbox's one post a day (today/summary.ts); only
// who says it, and how it's laid out, are different. It's edited in place as its cards are handled (summary-redraw.ts).
import type { SlackPosted } from '../../hub/index/contract.ts'
import { StoredTodayItemSchema } from '../../shared/contract/today.ts'
import { PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import { all, stmt } from '../db/sql.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { intlZone } from '../routines/slots.ts'
import { MORNING_CHECK_ROUTINE } from '../today/ids.ts'
import { brandZone, isKept } from '../today/result.ts'
import { keptLine, LINE_MARK, problemLine } from '../today/summary.ts'
import { openToday, plain, section } from './messages.ts'
import type { SlackMessage } from './messages.ts'
import { slackStore } from './store.ts'

export const FIX_BUTTON = 'fix'
/** The most the hub's bot takes (hub/connectors/slack/bot.ts). */
const BOT_TEXT_MAX = 4000

/** The Today item a line is about. `fix`: the line has a button that starts its fix. */
export interface SummaryItem { id: string; fix: boolean }
/** The post as its outbox row keeps it: the message, and the item of each line of the action's text. */
export type SummaryPost = SlackPosted & { items: (SummaryItem | null)[] }

/** `handled`: how its card was handled, in a word or two; null while it's still to do. */
export interface SummaryLine { text: string; item: SummaryItem | null; handled: string | null }
export const summaryLines = (args: { title: string; text: string }, items: SummaryPost['items']): SummaryLine[] =>
  (args.text === args.title ? [] : args.text.split('\n').map((text, i) => ({ text, item: items[i] ?? null, handled: null })))

/** `origin`: the app's own address, or null for a message with no buttons. */
export function summaryMessage(title: string, lines: readonly SummaryLine[], origin: string | null): SlackMessage {
  const wordsOf = ({ text, handled }: SummaryLine) => {
    const words = text.startsWith(LINE_MARK) ? text.slice(LINE_MARK.length) : text
    return handled === null ? words : `✓ ${words} · ${handled}`
  }
  return {
    // Read by notifications, and by the task of someone who asks under the summary.
    text: plain([title, ...lines.map(l => (l.handled === null ? l.text : wordsOf(l)))].join('\n')).slice(0, BOT_TEXT_MAX),
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: title } },
      ...lines.map(l => ({
        ...section(wordsOf(l)),
        ...(origin !== null && l.handled === null && l.item?.fix ? { accessory: { type: 'button', text: { type: 'plain_text', text: 'Fix this' }, action_id: FIX_BUTTON, value: l.item.id } } : {}),
      })),
      ...(origin === null ? [] : [openToday(origin)]),
    ],
  }
}

/** Null where Inhouse isn't on: the brand's Slack connection posts it, as it does without the app. */
export async function summaryAsBot(db: D1Database, row: Pick<OutboxActionRow, 'args_json' | 'scope_json' | 'tool_use_id'>): Promise<{ message: SlackMessage; items: SummaryPost['items'] } | null> {
  const { on, channels } = await slackStore({ db }).setup()
  const { channelId } = JSON.parse(row.scope_json) as { channelId: string }
  if (on === null || !channels.some(c => c.id === channelId)) return null
  const args = JSON.parse(row.args_json) as { title: string; text: string }
  // The summary's own call is named by its day (today/summary.ts).
  const date = row.tool_use_id!
  const zone = intlZone(await brandZone(db))
  const stored = await all<{ id: string; local_date: string; item_json: string; claimed_at_ms: number; found_claimed_at_ms: number | null }>(db, stmt(
    `SELECT id, local_date, item_json, claimed_at_ms, found_claimed_at_ms FROM today_items
     WHERE local_date = ? OR slot_key IN (SELECT slot_key FROM routine_slots WHERE routine_id = ? AND local_date = ?) ORDER BY claimed_at_ms, local_date`, date, MORNING_CHECK_ROUTINE, date))
  // The post's own words say which problems it's about. One whose card has changed since has only the link to Today, and
  // so has one found on an earlier day.
  const itemOf = new Map(stored.flatMap(r => {
    const item = StoredTodayItemSchema.parse(JSON.parse(r.item_json))
    if (!Object.hasOwn(PROBLEM_KINDS, item.key)) return []
    const kept = isKept(r)
    return [[LINE_MARK + (kept ? keptLine(item.key, r.found_claimed_at_ms!, date, zone) : problemLine(item)), { id: r.id, fix: !kept && r.local_date === date }] as const]
  }))
  const items = summaryLines(args, []).map(l => itemOf.get(l.text) ?? null)
  return { message: summaryMessage(args.title, summaryLines(args, items), on.origin), items }
}
