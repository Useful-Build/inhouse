// The first store check: one Run now the server makes itself as soon as the store's connection is live, so a new brand
// doesn't wait for the next scheduled time. Nothing tells the product that Shopify connected (its credentials are the
// deployment's, and the hub signs in on the first read), so the routine tick looks: every minute until the brand has had
// its first check, then on every heartbeat for a store connected later.
// The claim is the slot's own key, which names the connection's generation (`connected_at_ms`): two passes, a retry or a
// crash before the start all meet the same row, and the tick submits it like any slot.
import type { ConnectGateway, ReadGateway } from '../../hub/index/contract.ts'
import { settledAnswer } from '../../shared/rpc-answer.ts'
import { hubAccountFacts } from '../do/brand-agent/hub-accounts.ts'
import { ACCOUNT_IDS } from '../outbox/facts.ts'
import { MORNING_CHECK_ROUTINE } from '../today/ids.ts'
import { capReached } from '../usage/store.ts'
import { submitSettings } from './brand.ts'
import { hashId } from './keys.ts'
import { BACKSTOP_MS } from './limits.ts'
import { renderSlot, slotPins } from './render.ts'
import type { CheckedStore } from './render.ts'
import { slotInsert } from './rows.ts'
import type { RoutineRow } from './rows.ts'
import { intlZone } from './slots.ts'

/** How soon a pass looks again while the brand's first check hasn't started. */
export const FIRST_LOOK_MS = 60_000

const KEY = `first|${MORNING_CHECK_ROUTINE}|`
export const firstCheckKey = (connectedAtMs: number): string => `${KEY}${connectedAtMs}`
export const isFirstCheck = (slotKey: string): boolean => slotKey.startsWith(KEY)

/** Gives a first check's claim back when it can't start now (paused, or switched off since): a later pass claims it again. */
export const releaseFirstCheck = (db: D1Database, slotKey: string): D1PreparedStatement =>
  db.prepare("DELETE FROM routine_slots WHERE slot_key = ? AND state = 'claimed'").bind(slotKey)

/**
 * The store as the hub says it is now, copied into `connector_accounts` on the way: null when it isn't live (never
 * signed in, disconnected or paused), undefined when the hub couldn't say.
 */
export async function storeNow(db: D1Database, connect: Pick<ConnectGateway, 'listAccounts'>, nowMs: number, requestId: string): Promise<CheckedStore | null | undefined> {
  const facts = await hubAccountFacts({ connect, db, nowMs, requestId, log: entry => console.error(entry) })
  const store = facts.find(f => f.accountId === ACCOUNT_IDS.shopify)
  if (store === undefined) return undefined
  if (store.paused) return null
  const row = await db.prepare('SELECT connected_at_ms AS connectedAtMs, shop FROM connector_accounts WHERE account_id = ?').bind(ACCOUNT_IDS.shopify).first<CheckedStore>()
  if (row === null) throw new Error('first check: the live store has no row after its sync')
  return row
}

const VALID = "s.routine_id = ? AND s.state = 'ended' AND (s.failure IS NULL OR s.failure = 'incomplete')"
/** A valid check that doesn't say which store it read: one from before the slots said so. It counts for any store. */
const UNSAID = `EXISTS (SELECT 1 FROM routine_slots s WHERE ${VALID} AND json_type(s.submit_json, '$.store') IS NULL)`
/**
 * A valid check of this store: of this connection, or of the same shop under an earlier one. A store the hub names no
 * shop for can't be told from another such store, so it counts as the same. A check made with no store connected
 * (`store` null) counts for none.
 */
const CHECKED = `EXISTS (SELECT 1 FROM routine_slots s WHERE ${VALID} AND (json_type(s.submit_json, '$.store') IS NULL
    OR json_extract(s.submit_json, '$.store.connectedAtMs') = ? OR (json_type(s.submit_json, '$.store') = 'object' AND json_extract(s.submit_json, '$.store.shop') IS ?)))`

/**
 * One look. Claims the first check when the store is live, has had no valid check, none is open, and the check may start:
 * it is on and the month's budget has room (past the cap a turn is made and ends at once, which would spend the claim).
 * `lookAt`: when to look again, while the brand still waits for its first check.
 */
export async function decideFirstCheck(
  db: D1Database, hub: { connect: Pick<ConnectGateway, 'listAccounts'>; read: Pick<ReadGateway, 'callTool'>; changed: () => void }, tz: string, now: number,
): Promise<{ moved: number; lookAt: number | null }> {
  const none = { moved: 0, lookAt: null }
  const r = await db.prepare(
    `SELECT r.*, ${UNSAID} AS unsaid, EXISTS (SELECT 1 FROM routine_slots s WHERE ${VALID}) AS checked,
        EXISTS (SELECT 1 FROM connector_accounts WHERE account_id = ? AND connected_at_ms IS NOT NULL) AS signed_in
      FROM routines r WHERE r.id = ? AND r.enabled = 1 AND r.deleted_at_ms IS NULL`,
  ).bind(MORNING_CHECK_ROUTINE, MORNING_CHECK_ROUTINE, ACCOUNT_IDS.shopify, MORNING_CHECK_ROUTINE).first<RoutineRow & { unsaid: 0 | 1; checked: 0 | 1; signed_in: 0 | 1 }>()
  if (r === null || r.unsaid === 1) return none
  const requestId = await hashId('rfc_', `${MORNING_CHECK_ROUTINE}|${now}`)
  const waiting = { moved: 0, lookAt: r.checked === 1 ? null : now + FIRST_LOOK_MS }
  let store = await storeNow(db, hub.connect, now, requestId)
  if (store === null && r.signed_in === 0) {
    // The hub signs in on the first read, so one is made: the smallest the server has. Its answer isn't used; whether the
    // store is live is the account's own word. A store with no credentials, or a paused one, is refused before any request.
    await settledAnswer(hub.read.callTool({ kind: 'server', job: 'first-check', requestId }, 'figures_waiting_page', {}))
    store = await storeNow(db, hub.connect, now, requestId)
    if (store) hub.changed()
  }
  if (!store) return waiting
  const key = firstCheckKey(store.connectedAtMs)
  if (await db.prepare('SELECT 1 FROM routine_slots WHERE slot_key = ?').bind(key).first() !== null) return none
  if (await capReached(db, tz, now)) return waiting
  const settings = await submitSettings(db, r.origin)
  if ('refused' in settings) {
    console.error({ event: 'routine_settings_refused', code: settings.refused.code, reason: settings.refused.reason ?? null })
    return waiting
  }
  const slot = await renderSlot(r, settings, {
    // Worth running whenever it can, so its deadline is the backstop's: after an outage the same turn is sent again.
    slot_key: key, kind: 'manual', local_date: intlZone(tz)(now).date, local_time: null, tz, due_at_ms: now, deadline_ms: now + BACKSTOP_MS,
    state: 'claimed', reason: null, requested_by: null, claimed_at_ms: now,
  }, await slotPins(db, r.kind))
  const res = await slotInsert(db, slot, {
    sql: `EXISTS (SELECT 1 FROM routines WHERE id = ? AND rev = ? AND enabled = 1 AND deleted_at_ms IS NULL)
      AND NOT EXISTS (SELECT 1 FROM routine_slots WHERE routine_id = ? AND state IN ('claimed', 'started')) AND NOT ${CHECKED}`,
    params: [r.id, r.rev, r.id, r.id, store.connectedAtMs, store.shop],
  }).run()
  // Looked at once more after a claim too: one a paused brand gave back is made again soon after the resume.
  return { ...waiting, moved: res.meta.changes }
}
