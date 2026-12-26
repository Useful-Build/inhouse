// Helpers for the tests of a whole fix on one card (server/outbox/group/*.test.ts, in the Workers runtime). Never imported by the Worker.
import type { SettingRefusal } from '../../../shared/setting-refusal.ts'
import type { WriteGateway, WriteRequest, WriteResult } from '../../../hub/index/contract.ts'
import type { ConnectionWriteTools } from '../../do/brand-agent/write-tools.ts'
import { ceiling, membersApproveSetting } from '../../permissions/test-support.ts'
import type { Proposed } from '../../permissions/types.ts'
import { sendAction } from '../dispatch.ts'
import type { DispatchDeps } from '../dispatch.ts'
import { outboxFacts } from '../facts.ts'
import { openOutbox } from '../store.ts'
import { ASKER, fresh, HUB_FACTS, notices, PART_HELD, requestCtx, world } from '../test-support.ts'
import type { OutboxActionRow, OutboxRequestCtx } from '../types.ts'

export const FIX = 'c_fix_group'
export const ME = { memberId: ASKER, role: 'member' as const }

export const NOTES: ConnectionWriteTools = {
  accountId: 'mcp:notes', label: 'Notes desk', generation: 7, policyRev: 3, paused: false, live: true, trusted: true,
  writeTools: [{ name: 'notes_write', mode: 'ask', hubName: 'notes_notes_write', defHash: 'b'.repeat(64), description: 'Add a note.', inputSchema: { type: 'object' } }],
}

/** A brand where `FIX` is a fix's task, over 3 records in one call is a batch, and no member approves a connected tool's write. */
export async function fixWorld(db: D1Database, o: { batchMax?: number } = {}): Promise<void> {
  await world(db)
  await membersApproveSetting(db, null)
  await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 50, bulkThreshold: 3, batchMax: o.batchMax ?? 100 })
  for (const op of ['shopify.order.hold', 'shopify.order.release_hold'] as const) await ceiling(db, op, { enabled: true, perDayMax: 50, loweredRev: 1 })
  await db.batch([
    db.prepare('DELETE FROM today_fixes'),
    db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES ('fx_g', 'late-orders', 'p_1', ?, ?, 1)").bind(FIX, ASKER),
    db.prepare('DELETE FROM chats WHERE id = ?').bind(FIX),
    db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms, opened_at_ms, req_id) VALUES (?, ?, 'Fix', 1, 1, 1, 'req')").bind(FIX, ASKER),
  ])
}

/** "Tag these orders": one record is a single action, over 3 are a batch. */
export const tag = (orders: readonly number[], name = 'vip'): Proposed =>
  ({ operation: 'shopify.order.tag_add', args: { orderIds: orders.map(o => `gid://shopify/Order/${o}`), tags: [name] } })
export const hold = (order: number, reason: 'oversold' | 'bad_batch' | 'fraud_warning' = 'bad_batch'): Proposed =>
  ({ operation: 'shopify.order.hold', args: { orderId: `gid://shopify/Order/${order}`, reason } })
export const release = (order: number): Proposed => ({ operation: 'shopify.order.release_hold', args: { orderId: `gid://shopify/Order/${order}` } })
export const note = (text: string): Proposed => ({ operation: 'mcp.tool.call', args: { connection: 'mcp:notes', tool: 'notes_write', arguments: { text } } })

export const port = (db: D1Database, now: () => number, scheduled: { id: string; atMs: number }[] = []) => openOutbox({
  db, now, requestId: fresh('req'),
  facts: outboxFacts({ db, hubAccounts: async () => HUB_FACTS, connections: async () => [NOTES] }),
  turnLive: async () => true, schedule: async (id, atMs) => { scheduled.push({ id, atMs }) },
})

export const askSteps = (db: D1Database, now: () => number, proposed: readonly Proposed[], ctx: Partial<OutboxRequestCtx> = {}) =>
  port(db, now).requestSteps(requestCtx({ nowMs: now(), chatId: FIX, ...ctx }), proposed)

/** The card these steps wait on. */
export async function cardWith(db: D1Database, now: () => number, proposed: readonly Proposed[], ctx: Partial<OutboxRequestCtx> = {}): Promise<OutboxActionRow> {
  const r = await askSteps(db, now, proposed, ctx)
  if (r.outcome !== 'waiting' || r.existing) throw new Error(r.outcome === 'refused' ? `${r.reason}: ${r.text}` : r.outcome)
  return r.action
}

export const rowsOf = async (db: D1Database, groupId: string): Promise<OutboxActionRow[]> =>
  (await db.prepare('SELECT * FROM outbox_actions WHERE group_id = ? ORDER BY group_step').bind(groupId).all<OutboxActionRow>()).results
export const statesOf = async (db: D1Database, groupId: string): Promise<string[]> => (await rowsOf(db, groupId)).map(r => r.state)

/** The same database, with `before` and `after` run around each D1 batch: something else changing between a read and a write. */
export const aroundBatch = (db: D1Database, o: { before?: () => Promise<void>; after?: () => Promise<void> }): D1Database => new Proxy(db, {
  get(t, key) {
    if (key === 'batch') return async (stmts: D1PreparedStatement[]) => {
      await o.before?.()
      const r = await t.batch(stmts)
      await o.after?.()
      return r
    }
    const v = Reflect.get(t, key) as unknown
    return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v
  },
})

/** How the fake tool answers a step's call, or one item of it. `toolError`: it went out, and the tool answered with an error of its own. `part`: only part of it was done. A refusal's name: the store said that, and nothing was sent. */
export type StepMode = SettingRefusal | 'part' | 'ok' | 'no' | 'toolError' | 'unknown' | 'throw' | 'hang'

/**
 * A fake WriteGateway for a fix's steps. It records every call, and at call time reads the group: a call is a violation
 * when its own step isn't `sending` at this attempt, or an earlier step hasn't done what was approved.
 */
export function stepHub(db: D1Database, next: (req: WriteRequest, step: number) => StepMode, onCall: (req: WriteRequest) => Promise<void> | void = () => {}) {
  const calls: { step: number; item?: number; actionId: string; mode: StepMode }[] = []
  const violations: string[] = []
  const hanging: ((r: WriteResult) => void)[] = []
  const gateway: WriteGateway = {
    async runAction(req) {
      const row = await db.prepare('SELECT * FROM outbox_actions WHERE id = ?').bind(req.actionId).first<OutboxActionRow>()
      if (!row || row.group_step === null || row.group_id === null) throw new Error('stepHub: a call for no step')
      const mode = next(req, row.group_step)
      calls.push({ step: row.group_step, actionId: req.actionId, mode, ...(req.item ? { item: req.item.n } : {}) })
      if (row.state !== 'sending' || (!req.item && row.attempt !== req.attempt)) violations.push(`step ${row.group_step} called while ${row.state}`)
      if (row.approved_by === null) violations.push(`step ${row.group_step} called with no approval`)
      for (const e of await rowsOf(db, row.group_id)) {
        if (e.group_step! >= row.group_step) continue
        const said = e.result_json === null ? {} : JSON.parse(e.result_json) as { already?: true; already_held?: true; toolError?: true; part?: object }
        // A batch's items are read by the batch tests; its step is done when none of them is left undone.
        const undone = e.kind === 'batch' && (await db.prepare("SELECT 1 FROM outbox_items WHERE action_id = ? AND (state <> 'sent' OR json_extract(result_json, '$.part') IS NOT NULL) AND COALESCE(json_extract(result_json, '$.already'), json_extract(result_json, '$.already_held'), 0) = 0").bind(e.id).first()) !== null
        if (!(e.state === 'sent' && !said.toolError && !said.part && !undone) && !(e.state === 'failed' && (said.already === true || said.already_held === true || (e.kind === 'batch' && !undone)))) violations.push(`step ${row.group_step} called while step ${e.group_step} is ${e.state}`)
      }
      await onCall(req)
      switch (mode) {
        case 'ok': return { ok: true, value: { ref: `done-${row.group_step}` } }
        case 'toolError': return { ok: true, value: { ref: 'Notes desk', result: 'No such note.', isError: true } }
        case 'no': return { ok: false, error: { code: 'upstream_rejected', message: 'refused' }, sent: 'no' }
        case 'part': return PART_HELD
        case 'unknown': return { ok: false, error: { code: 'upstream_unavailable', message: 'unclear' }, sent: 'unknown' }
        case 'throw': throw new Error('binding broke')
        case 'hang': return new Promise<WriteResult>(r => { hanging.push(r) })
        default: return { ok: false, error: { code: 'upstream_rejected', message: `upstream rejected the request: ${mode}` }, sent: 'no' }
      }
    },
  }
  return { gateway, calls, violations, release: (r: WriteResult) => { for (const h of hanging.splice(0)) h(r) } }
}

/** Runs the card's one send task until it asks for no other run (its `again`s), as BrandAgent's scheduler does. */
export async function drain(db: D1Database, cardId: string, hub: WriteGateway | null, now: () => number, o: Partial<DispatchDeps> = {}) {
  const note = notices()
  const outcomes: string[] = []
  for (let more = true, n = 0; more; n++) {
    if (n > 60) throw new Error('drain: the send task never ends')
    more = false
    const r = await sendAction(cardId, {
      db, nowMs: now(), hub, notify: note.notify, requestId: fresh('send'), again: () => { more = true }, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000, ...o,
    })
    outcomes.push(r.kind)
  }
  return { outcomes, notices: note.list }
}
