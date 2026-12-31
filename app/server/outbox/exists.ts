// Small things the outbox's writes share: whether a condition holds now, to say why nothing changed, the refusal a route
// answers with, and whether an answer fits a purchase order's own record.
import { OWN_OPERATION } from '../../shared/packs/installed.ts'
import { first, stmt } from '../db/sql.ts'
import { FIX_SET_ASIDE } from './sql.ts'
import type { Exists } from './sql.ts'
import type { OutboxActionRow, OutboxRefusal, OutboxRequestCtx } from './types.ts'

export const existsNow = async (db: D1Database, e: Exists): Promise<boolean> =>
  (await first<{ one: number }>(db, stmt(`SELECT 1 AS one WHERE EXISTS (${e.sql})`, ...e.params))) !== null

/** Why a chat takes no new action (sql.ts `CHAT_TAKES_ACTIONS`), or null when it does. */
export const chatClosed = async (db: D1Database, chatId: string): Promise<'chat_deleted' | 'fix_set_aside' | null> =>
  (await first<{ why: 'chat_deleted' | 'fix_set_aside' | null }>(db, stmt(
    `SELECT CASE WHEN EXISTS (SELECT 1 FROM chats WHERE id = c.id AND deleted_at_ms IS NOT NULL) THEN 'chat_deleted' WHEN ${FIX_SET_ASIDE('c.id')} THEN 'fix_set_aside' END AS why FROM (SELECT ? AS id) c`, chatId)))!.why

/**
 * Whether the asking turn stopped running since its call was admitted. Asked right before a change that needs no card is
 * stored: the reads in between take up to 5 s, a Stop may land in them, and nobody says yes to it after that. When it can't
 * be answered this throws, so nothing is stored: the call fails and the agent may make it again.
 */
export async function turnOver(turnLive: ((turnId: string) => Promise<boolean>) | undefined, ctx: Pick<OutboxRequestCtx, 'invocation'>): Promise<boolean> {
  if (ctx.invocation === null) return false
  if (!turnLive) throw new Error('outbox: a change that runs with no card needs `turnLive`')
  return !(await turnLive(ctx.invocation.turnId))
}

export const refusal = (code: OutboxRefusal['refused']['code'], reason?: OutboxRefusal['refused']['reason'], detail?: string): OutboxRefusal =>
  ({ refused: { code, ...(reason ? { reason } : {}), ...(detail === undefined ? {} : { detail }) } })

/** A purchase order is Inhouse's own: its record says whether it was made, and its units count as on their way only then. */
export const matchesOrderRecord = async (db: D1Database, row: Pick<OutboxActionRow, 'id' | 'operation'>, outcome: 'sent' | 'failed'): Promise<boolean> =>
  row.operation !== OWN_OPERATION
  || (await existsNow(db, { sql: 'SELECT 1 FROM purchase_orders WHERE action_id = ?', params: [row.id] })) === (outcome === 'sent')
