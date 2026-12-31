// Customer details at the egress: whether a turn may read a customer's name and email from the brand's store, and the
// access log of each time it did. The hub lists and runs a read that answers them only for a scope carrying this word
// (hub/index/contract.ts `customerDetails`), so everything else reads as blocked: an Admin's block
// (`t:customer_details`), a routine's or a job's run, the turn that resumes after an approval or a question, and a task
// in a Slack thread, where the answer would be posted. Read from D1 on every call, never kept for the turn, so a block
// holds from the next call on.
import { CUSTOMER_DETAILS_SETTING, customerDetailsOn } from '../../shared/contract/settings-table.ts'
import { CUSTOMER_DETAIL_READS } from '../../shared/packs/installed.ts'
import { customerIdOf, recordCustomerRead } from '../db/customer-reads.ts'
import { first, stmt } from '../db/sql.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'

export interface CustomerDetailsGate {
  /** Whether this turn may read customer details now. Throws when it can't tell: the call then fails, nothing is read. */
  allowed(grant: RunGrant): Promise<boolean>
  /** Writes the access log's line for a read that answered a customer. Throws when it can't: the answer then isn't given. */
  record(grant: RunGrant, tool: string, customerId: string, nowMs: number): Promise<void>
}

/** Whether a hub tool, by name, answers customer details. */
export const readsCustomerDetails = (tool: string): boolean => CUSTOMER_DETAIL_READS.has(tool)

/**
 * The customer a read's answer names (Shopify's id, digits), or null when it says it found none. Throws on any other
 * answer: one that may name a customer this can't identify gets no line in the log, so it isn't given.
 */
export function customerOf(data: unknown): string | null {
  if (typeof data !== 'object' || data === null || !('customer' in data)) throw new Error('customer read: an answer with no customer field')
  if (data.customer === null) return null
  const id = typeof data.customer === 'object' && 'id' in data.customer ? customerIdOf(data.customer.id) : null
  if (id === null) throw new Error('customer read: a customer with no id this can read')
  return id
}

export function customerDetailsGate(db: D1Database): CustomerDetailsGate {
  return {
    async allowed(grant) {
      // Only a person's own message in their own task: the one place the answer goes to the person who asked and no further.
      if (grant.personAsking !== true) return false
      const row = await first<{ value_json: string | null; in_slack: number; person: number }>(db, stmt(
        `SELECT (SELECT value_json FROM settings WHERE owner = 'brand' AND key = ?) AS value_json,
                EXISTS (SELECT 1 FROM slack_threads WHERE chat_id = ?) AS in_slack,
                EXISTS (SELECT 1 FROM members WHERE id = ? AND kind = 'person') AS person`,
        CUSTOMER_DETAILS_SETTING, grant.chatId, grant.memberId,
      ))
      if (row === null || row.in_slack !== 0 || row.person !== 1) return false
      return customerDetailsOn(row.value_json === null ? undefined : (JSON.parse(row.value_json) as unknown))
    },
    record: (grant, tool, customerId, nowMs) =>
      recordCustomerRead(db, { atMs: nowMs, memberId: grant.memberId, chatId: grant.chatId, turnId: grant.turnId, requestId: grant.requestId, tool, customerId }),
  }
}
