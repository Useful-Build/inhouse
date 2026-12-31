// A limit an Admin sets that isn't the call's units against the ceiling (a discount code's uses and its days) is checked
// when the agent asks (`scope`), again when a person says yes and again at the send, since an Admin may have lowered it in
// between. SQL decides the yes and the send (sql.ts `discountKept`); here is the reason in words, with the limit as it is
// now, for the refusal and for the card.
import type { ResolveFacts } from '../permissions/types.ts'
import { stepsOfOne } from './group/read.ts'
import { operationEntry } from './operations/index.ts'
import { discountLimitsNow } from './sql.ts'
import type { OutboxActionRow } from './types.ts'

type Limited = Pick<OutboxActionRow, 'kind' | 'operation' | 'args_json'>
/** Whether an action has such a limit. */
export const hasOwnLimit = (r: Limited): boolean => r.kind === 'single' && operationEntry(r.operation)?.pastLimit !== undefined

/** Why this action is past such a limit, in the person's words; null when it isn't or has none. */
export function pastOwnLimit(r: Limited, now: Pick<ResolveFacts, 'discounts' | 'nowMs'>): string | null {
  const limit = hasOwnLimit(r) ? operationEntry(r.operation)!.pastLimit!(JSON.parse(r.args_json), now) : null
  return limit && `${limit.words}, so this can’t be approved as it is. Ask for one within the limit, or an Admin can change it on Shopify’s page in Plugins > Connectors.`
}

/** Why a yes to this card is past such a limit now; null when it isn't. A whole fix's: its first step that is. */
export async function pastLimitNow(db: D1Database, card: OutboxActionRow, nowMs: number): Promise<string | null> {
  const rows = (card.group_id === null ? [card] : await stepsOfOne(db, card.group_id)).filter(hasOwnLimit)
  if (rows.length === 0) return null
  const now = { discounts: await discountLimitsNow(db), nowMs }
  return rows.map(r => pastOwnLimit(r, now)).find(t => t !== null) ?? null
}
