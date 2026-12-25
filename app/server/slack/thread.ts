// The thread Inhouse is about to write in. A fix started from the summary has none until its first message is up, and
// whatever is said in it first puts that up: the start, or an answer or a card when the fix was started again in the app.
import { PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import type { ProblemKey } from '../../shared/contract/today-kinds.ts'
import { first, stmt } from '../db/sql.ts'
import { fixText } from './messages.ts'
import { must } from './outcome.ts'
import { mayWrite } from './room.ts'
import { once } from './say.ts'
import type { SayDeps } from './say.ts'
import type { SlackThread } from './store.ts'

/** The task's thread, up and Inhouse's to write in now; null when it isn't. */
export async function writable(d: SayDeps & { db: D1Database }, channels: readonly { id: string }[], t: SlackThread): Promise<SlackThread | null> {
  if (!await mayWrite(d, channels, t)) return null
  if (!t.opening) return t
  const fix = await first<{ kind: ProblemKey; name: string }>(d.db, stmt('SELECT f.kind, m.name FROM today_fixes f JOIN members m ON m.id = f.started_by WHERE f.chat_id = ?', t.chatId))
  if (fix === null) throw new Error('slack: a thread to open, and no fix to open it for')
  const key = `opener:${t.chatId}`
  await once(d, { key, chatId: t.chatId, turnId: null }, async () => must(await d.bot('post', { channelId: t.channelId, ...fixText(fix.name, PROBLEM_KINDS[fix.kind].name) })).ts)
  await d.store.opened(t.chatId, key)
  return d.store.threadOf(t.chatId)
}
