// Two small things every write of the outbox needs after its batch: whether a condition holds now, to say why nothing
// changed, and the refusal a route answers with.
import { first, stmt } from '../db/sql.ts'
import type { Exists } from './sql.ts'
import type { OutboxRefusal } from './types.ts'

export const existsNow = async (db: D1Database, e: Exists): Promise<boolean> =>
  (await first<{ one: number }>(db, stmt(`SELECT 1 AS one WHERE EXISTS (${e.sql})`, ...e.params))) !== null

export const refusal = (code: OutboxRefusal['refused']['code'], reason?: OutboxRefusal['refused']['reason']): OutboxRefusal =>
  ({ refused: { code, ...(reason ? { reason } : {}) } })
