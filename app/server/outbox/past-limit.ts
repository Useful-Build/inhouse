// A limit an Admin sets that isn't the call's units against the ceiling (a discount code's uses and its days) is checked
// when the agent asks (`scope`) and again here when a person says yes, since an Admin may have lowered it while the card
// waited. The refusal says the limit as it is now.
import { discountLimitsNow } from './facts.ts'
import { stepsOfOne } from './group/read.ts'
import { operationEntry } from './operations/index.ts'
import type { OutboxActionRow } from './types.ts'

/** Why a yes to this card is past such a limit now, in the person's words; null when it isn't. A whole fix's: its first step that is. */
export async function pastLimitNow(db: D1Database, card: OutboxActionRow, nowMs: number): Promise<string | null> {
  const rows = card.group_id === null ? [card] : await stepsOfOne(db, card.group_id)
  const limited = rows.filter(r => r.kind === 'single' && operationEntry(r.operation)?.pastLimit !== undefined)
  if (limited.length === 0) return null
  const now = { discounts: await discountLimitsNow(db), nowMs }
  for (const r of limited) {
    const limit = operationEntry(r.operation)!.pastLimit!(JSON.parse(r.args_json), now)
    if (limit !== null) return `${limit.words}, so this can’t be approved as it is. Ask for one within the limit, or an Admin can change it on Shopify’s page in Plugins > Connectors.`
  }
  return null
}
