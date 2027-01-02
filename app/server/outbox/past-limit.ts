// A limit an Admin sets that isn't the call's units against the ceiling (a discount code's uses and its days) is checked
// when the agent asks (`scope`), again when a person says yes and again at the send, since an Admin may have lowered it in
// between. SQL decides the yes and the send (sql.ts `discountKept`); here is the reason in words, with the limit as it is
// now, for the refusal and for the card.
// An action switched off since, which the claim would send straight back to wait, is refused at the yes the same way.
import { all, stmt } from '../db/sql.ts'
import type { ResolveFacts } from '../permissions/types.ts'
import { stepsOfOne } from './group/read.ts'
import { operationEntry } from './operations/index.ts'
import { onCeiling } from './operations/types.ts'
import { discountLimitsNow } from './sql.ts'
import type { OutboxActionRow } from './types.ts'
import { ACTION_OFF_TEXT, STEP_OFF_TEXT } from './words.ts'

type Limited = Pick<OutboxActionRow, 'kind' | 'operation' | 'args_json'>
/** Whether an action has such a limit. */
export const hasOwnLimit = (r: Limited): boolean => r.kind === 'single' && operationEntry(r.operation)?.pastLimit !== undefined

/** Why this action is past such a limit, in the person's words; null when it isn't or has none. */
export function pastOwnLimit(r: Limited, now: Pick<ResolveFacts, 'discounts' | 'nowMs'>): string | null {
  const limit = hasOwnLimit(r) ? operationEntry(r.operation)!.pastLimit!(JSON.parse(r.args_json), now) : null
  return limit && `${limit.words}, so this can’t be approved as it is. ${limit.ask ?? 'Ask for one within the limit, or an Admin can change it on Shopify’s page in Plugins > Connectors.'}`
}

/** Why an action can't be approved while it's switched off, by the operations switched on now; null when it's on or has no switch. */
export function offText(r: Pick<OutboxActionRow, 'operation' | 'group_id'>, isOn: (operation: string) => boolean): string | null {
  const entry = operationEntry(r.operation)
  if (!entry || !onCeiling(entry) || isOn(r.operation)) return null
  return r.group_id === null ? ACTION_OFF_TEXT : STEP_OFF_TEXT
}

/** Why a yes to this card can't stand now: past such a limit, or switched off; null when it can. A whole fix's: its first step that can't. */
export async function pastLimitNow(db: D1Database, card: OutboxActionRow, nowMs: number): Promise<string | null> {
  const rows = card.group_id === null ? [card] : await stepsOfOne(db, card.group_id)
  const on = new Set((await all<{ operation: string }>(db, stmt('SELECT operation FROM permission_ceiling WHERE enabled = 1'))).map(c => c.operation))
  const now = rows.some(hasOwnLimit) ? { discounts: await discountLimitsNow(db), nowMs } : null
  return rows.map(r => (now && pastOwnLimit(r, now)) ?? offText(r, o => on.has(o))).find(t => t !== null) ?? null
}
