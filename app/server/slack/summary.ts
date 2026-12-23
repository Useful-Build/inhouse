// The morning summary as Inhouse's own bot says it, once it's on in the summary's channel: the same words, a line at a time,
// each problem with a button that starts its fix (fix.ts). It's still the outbox's one post a day (today/summary.ts); only
// who says it, and how it's laid out, are different.
import { StoredTodayItemSchema } from '../../shared/contract/today.ts'
import { PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import { all, stmt } from '../db/sql.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { LINE_MARK, problemLine } from '../today/summary.ts'
import { openToday, plain, section } from './messages.ts'
import type { SlackMessage } from './messages.ts'
import { slackStore } from './store.ts'

export const FIX_BUTTON = 'fix'
/** The most the hub's bot takes (hub/connectors/slack/bot.ts). */
const BOT_TEXT_MAX = 4000

/** Null where Inhouse isn't on: the brand's Slack connection posts it, as it does without the app. */
export async function summaryAsBot(db: D1Database, row: Pick<OutboxActionRow, 'args_json' | 'scope_json' | 'tool_use_id'>): Promise<SlackMessage | null> {
  const { on, channels } = await slackStore({ db }).setup()
  const { channelId } = JSON.parse(row.scope_json) as { channelId: string }
  if (on === null || !channels.some(c => c.id === channelId)) return null
  const { title, text } = JSON.parse(row.args_json) as { title: string; text: string }
  const items = await all<{ id: string; item_json: string }>(db, stmt('SELECT id, item_json FROM today_items WHERE local_date = ?', row.tool_use_id))
  // The post's own words say which problems it's about. One whose card has changed since has only the link to Today.
  const idOf = new Map(items.map(i => [i.id, StoredTodayItemSchema.parse(JSON.parse(i.item_json))] as const)
    .filter(([, item]) => Object.hasOwn(PROBLEM_KINDS, item.key)).map(([id, item]) => [LINE_MARK + problemLine(item), id]))
  const lines = text === title ? [] : text.split('\n')
  return {
    // Read by notifications, and by the task of someone who asks under the summary.
    text: plain(text === title ? title : `${title}\n${text}`).slice(0, BOT_TEXT_MAX),
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: title } },
      ...lines.map(line => {
        const id = idOf.get(line)
        return { ...section(line.startsWith(LINE_MARK) ? line.slice(LINE_MARK.length) : line), ...(id === undefined ? {} : { accessory: { type: 'button', text: { type: 'plain_text', text: 'Fix this' }, action_id: FIX_BUTTON, value: id } }) }
      }),
      openToday(on.origin),
    ],
  }
}
