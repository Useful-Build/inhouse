// The access log of customer details (migration 0964) and the one question every sink asks of it: did this task read a
// customer's details? A row is written by the egress each time a read that answers them (shared/packs/installed.ts
// `CUSTOMER_DETAIL_READS`) answered a customer, before the model gets the answer. From then on the task's traces carry
// no content (trace/generation.ts, do/brand-agent/trace-export.ts), and it saves no memory and sends no Slack post.
import { CUSTOMER_DETAILS_SETTING, customerDetailsOn } from '../../shared/contract/settings-table.ts'
import { first, stmt, storage } from './sql.ts'

/** As an SQL condition, with one `?`: the chat's id. */
export const READ_CUSTOMER_DETAILS = 'EXISTS (SELECT 1 FROM customer_data_reads WHERE chat_id = ?)'

export const readCustomerDetails = async (db: D1Database, chatId: string): Promise<boolean> =>
  (await first<{ one: number }>(db, stmt(`SELECT ${READ_CUSTOMER_DETAILS} AS one`, chatId)))!.one === 1

/** Whether the brand's Admins have customer details on (`t:customer_details`: on until one of them blocks them). */
export const customerDetailsChosen = async (db: D1Database): Promise<boolean> => {
  const row = await first<{ value_json: string }>(db, stmt("SELECT value_json FROM settings WHERE owner = 'brand' AND key = ?", CUSTOMER_DETAILS_SETTING))
  return customerDetailsOn(row === null ? undefined : (JSON.parse(row.value_json) as unknown))
}

/** What a sink says in place of content it leaves out for such a task. */
export const CUSTOMER_DETAILS_LEFT_OUT = '[left out: this task read customer details]'

export interface CustomerRead {
  atMs: number
  memberId: string
  chatId: string
  turnId: string
  requestId?: string | undefined
  /** The hub tool's name. */
  tool: string
  /** Shopify's id of the customer, digits only (as its privacy requests name one). */
  customerId: string
}

/** Shopify's numeric id from a customer's global id, or null for anything else. */
export const customerIdOf = (gid: unknown): string | null => (typeof gid === 'string' ? /^gid:\/\/shopify\/Customer\/([0-9]{1,32})$/.exec(gid)?.[1] ?? null : null)

/** One line of the log. Throws when it can't be written: the caller then answers nothing of the read. */
export async function recordCustomerRead(db: D1Database, r: CustomerRead): Promise<void> {
  const s = stmt('INSERT INTO customer_data_reads (at_ms, member_id, chat_id, turn_id, req_id, tool, customer_id) VALUES (?, ?, ?, ?, ?, ?, ?)', r.atMs, r.memberId, r.chatId, r.turnId, r.requestId ?? null, r.tool, r.customerId)
  await storage('D1', () => db.prepare(s.sql).bind(...s.params).run())
}
