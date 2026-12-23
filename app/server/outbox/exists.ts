// Small things the outbox's writes share: whether a condition holds now, to say why nothing changed, the refusal a route
// answers with, and whether an answer fits a purchase order's own record.
import { OWN_OPERATION } from '../../shared/packs/installed.ts'
import { first, stmt } from '../db/sql.ts'
import type { Exists } from './sql.ts'
import type { OutboxActionRow, OutboxRefusal } from './types.ts'

export const existsNow = async (db: D1Database, e: Exists): Promise<boolean> =>
  (await first<{ one: number }>(db, stmt(`SELECT 1 AS one WHERE EXISTS (${e.sql})`, ...e.params))) !== null

export const refusal = (code: OutboxRefusal['refused']['code'], reason?: OutboxRefusal['refused']['reason']): OutboxRefusal =>
  ({ refused: { code, ...(reason ? { reason } : {}) } })

/** A purchase order is Inhouse's own: its record says whether it was made, and its units count as on their way only then. */
export const matchesOrderRecord = async (db: D1Database, row: Pick<OutboxActionRow, 'id' | 'operation'>, outcome: 'sent' | 'failed'): Promise<boolean> =>
  row.operation !== OWN_OPERATION
  || (await existsNow(db, { sql: 'SELECT 1 FROM purchase_orders WHERE action_id = ?', params: [row.id] })) === (outcome === 'sent')
