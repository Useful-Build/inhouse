// A task whose Slack thread is in a channel is read by everyone there. Nothing of its owner's own may be used in one: not
// their connections, their skills, what Inhouse remembers about them, or their other tasks. Every gate asks this one question.
import type { BrandSkillFile } from '../../shared/protocol/brand-skills.ts'
import { skillFiles } from '../brand-skills/store.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { all, first, stmt } from '../db/sql.ts'

/** As an SQL condition, with one `?`: the chat's id. */
export const OTHERS_READ = 'EXISTS (SELECT 1 FROM slack_threads WHERE chat_id = ? AND shared = 1)'
export const othersRead = async (db: D1Database, chatId: string): Promise<boolean> =>
  (await first<{ one: number }>(db, stmt(`SELECT ${OTHERS_READ} AS one`, chatId)))!.one === 1

/** The task is a Slack thread, in a channel or in direct messages: its person reads it there, where not every card of the app shows. */
export const readInSlack = async (db: D1Database, chatId: string): Promise<boolean> =>
  (await first<{ one: number }>(db, stmt('SELECT EXISTS (SELECT 1 FROM slack_threads WHERE chat_id = ?) AS one', chatId)))!.one === 1

/** Of these tasks, the ones others read. */
export async function readByOthers(db: D1Database, chatIds: readonly string[]): Promise<ReadonlySet<string>> {
  if (chatIds.length === 0) return new Set()
  const rows = await all<{ chat_id: string }>(db, stmt('SELECT chat_id FROM slack_threads WHERE shared = 1 AND chat_id IN (SELECT value FROM json_each(?))', JSON.stringify([...new Set(chatIds)])))
  return new Set(rows.map(r => r.chat_id))
}

/** The skills a task's run has: its owner's with the team's, and the team's alone where others read it. */
export const taskSkillFiles = async (db: D1Database, ownerId: string, chatId: string): Promise<BrandSkillFile[]> =>
  skillFiles(db, await othersRead(db, chatId) ? SYSTEM_MEMBER_ID : ownerId)

/** Whether the task may work in a Slack thread, known to the BrandAgent without asking D1. A fix may have been started in either place. */
export const inSlack = (sql: SqlStorage, chatId: string) => sql.exec("SELECT 1 FROM turns WHERE chat_id = ? AND (substr(client_key, 1, 6) = 'slack_' OR source = 'fix') LIMIT 1", chatId).toArray().length > 0
