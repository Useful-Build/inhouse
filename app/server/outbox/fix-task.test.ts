// In a fix started from Today every change waits for a card, on the real D1. Ways it can fail, written first:
//  1. a write a grant covers, a connected tool switched On, a multi-record call or a script's proposals go out with no
//     card: each is asserted approved in an ordinary task first, so the case would really have run;
//  2. a fix that closed runs them again in the same task;
//  3. Off and role rules change: a refused operation becomes a card, or a member's card stops being the admins';
//  4. the card offers "Always allow this tool", which wouldn't stop the next card in this task;
//  5. a change asked for on a card doesn't reach the agent, or the changed draft goes out on the grant or the switch.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { POLICY_REV } from '../permissions/policy.ts'
import { ceiling, insertGrant, membersApproveSetting } from '../permissions/test-support.ts'
import type { Proposed } from '../permissions/types.ts'
import { resumeFacts } from '../do/brand-agent/asks.ts'
import { wordsFor } from '../egress/actions.ts'
import { ACTION_TEXTS } from '../prompt/actions.ts'
import { outboxFacts } from './facts.ts'
import { openOutbox } from './store.ts'
import { ADMIN, ASKER, HUB_FACTS, SHOP_GEN, fresh, outbox, requestCtx, tagArgs, tagKey, world } from './test-support.ts'

declare global {
  var __INHOUSE_HUB_TEST__: boolean
}
globalThis.__INHOUSE_HUB_TEST__ = false

const db = env.DB
const T0 = 1_800_000_000_000
const FIX = 'c_fix_task'
const ORDINARY = 'c_ordinary'
const ADMIN_ASKS = { memberId: ADMIN, role: 'admin' as const }
let mode: 'write' | 'ask'
const notes = (): ConnectionWriteTools => ({
  accountId: 'mcp:notes', label: 'Notes', generation: 7, policyRev: 3, paused: false, live: true, trusted: true,
  writeTools: [{ name: 'notes_write', mode, hubName: 'notes_notes_write', defHash: 'b'.repeat(64), description: 'Add a note.', inputSchema: { type: 'object' } }],
})
const scheduled: string[] = []
const ask = (chatId: string, proposed: Proposed, o: { script?: true; asker?: { memberId: string; role: 'member' | 'admin' } } = {}) => openOutbox({
  db, requestId: fresh('req'), now: () => T0, schedule: async id => { scheduled.push(id) },
  facts: outboxFacts({ db, hubAccounts: async () => HUB_FACTS, connections: async () => [notes()] }),
}).request(requestCtx({ nowMs: T0, chatId, asker: o.asker ?? ADMIN_ASKS }), proposed, { mode: 'tool', ...(o.script ? { script: true } : {}) })
const note = (): Proposed => ({ operation: 'mcp.tool.call', args: { connection: 'mcp:notes', tool: 'notes_write', arguments: { text: fresh('n') } } })
const tag = (): Proposed => ({ operation: 'shopify.order.tag_add', args: tagArgs(1) })
const tagTwo = (): Proposed => ({ operation: 'shopify.order.tag_add', args: { orderIds: ['gid://shopify/Order/1', 'gid://shopify/Order/2'], tags: ['vip'] } })

const closeFix = () => db.prepare("UPDATE today_fixes SET closed_at_ms = 2, outcome = 'set_aside' WHERE chat_id = ?").bind(FIX).run()

beforeEach(async () => {
  mode = 'write'
  scheduled.length = 0
  await world(db)
  await membersApproveSetting(db, null)
  await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 5 })
  await insertGrant(db, {
    id: `pg_${'f'.repeat(22)}`, holder: `member:${ADMIN}`, grantedRole: 'admin', accountId: 'shopify:store', accountGen: SHOP_GEN, operation: 'shopify.order.tag_add',
    scopeKey: await tagKey(), ceilingRev: 1, policyRev: POLICY_REV, perDay: 50, unitsMax: 5, revokedAtMs: null,
  })
  await db.batch([
    db.prepare('DELETE FROM today_fixes'),
    db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES ('fx_1', 'late-orders', 'p_1', ?, ?, 1)").bind(FIX, ADMIN),
  ])
})

const PATHS: [string, () => Proposed, { script?: true }][] = [
  ['a built-in write a grant covers', tag, {}],
  ['a granted write of two records', tagTwo, {}],
  ['a granted write a script proposes', tag, { script: true }],
  ['a connected tool switched On', note, {}],
]

describe('every way a write goes out by itself (failures 1 and 2)', () => {
  it.each(PATHS)('%s: approved in an ordinary task, a card and nothing sent in a fix, open or closed', async (_name, proposed, o) => {
    expect(await ask(ORDINARY, proposed(), o)).toMatchObject({ outcome: 'approved' })
    expect(scheduled).toHaveLength(1)
    expect(await ask(FIX, proposed(), o)).toMatchObject({ outcome: 'waiting', action: { state: 'waiting', approved_by: null, grant_id: null, send_at_ms: null } })
    await db.prepare('DELETE FROM outbox_actions WHERE chat_id = ?').bind(FIX).run()
    await closeFix()
    expect(await ask(FIX, proposed(), o)).toMatchObject({ outcome: 'waiting', action: { state: 'waiting' } })
    expect(scheduled).toHaveLength(1)
  })

  it("a connected tool a script proposes is a card in either task, as before", async () => {
    for (const chat of [ORDINARY, FIX]) expect(await ask(chat, note(), { script: true })).toMatchObject({ outcome: 'waiting' })
    expect(scheduled).toEqual([])
  })
})

describe('what stays (failures 3 and 4)', () => {
  it("an operation that is off is refused, and a member's connected write is still the admins' card", async () => {
    expect(await ask(FIX, note(), { asker: { memberId: ASKER, role: 'member' } })).toMatchObject({ outcome: 'waiting', action: { approver_kind: 'admins' } })
    await ceiling(db, 'shopify.order.tag_add', { enabled: false, perDayMax: 50, loweredRev: 1 })
    for (const chat of [ORDINARY, FIX]) expect(await ask(chat, tag())).toMatchObject({ outcome: 'refused', reason: 'over_ceiling' })
  })

  it('a tool on Needs approval offers "Always allow this tool" in an ordinary task only', async () => {
    mode = 'ask'
    const offered = async (chat: string) => {
      const r = await ask(chat, note())
      if (r.outcome !== 'waiting') throw new Error(r.outcome)
      return (JSON.parse(r.action.card_json) as { askMode?: true }).askMode
    }
    expect([await offered(ORDINARY), await offered(FIX)]).toEqual([true, undefined])
  })
})

describe('a change asked for on a card in a fix (failure 5)', () => {
  const changedTag = (): Proposed => ({ operation: 'shopify.order.tag_add', args: tagArgs(2) })
  it.each([
    ['a write a grant covers', tag, changedTag],
    ['a connected tool switched On', note, note],
  ] as [string, () => Proposed, () => Proposed][])('%s: the note reaches the waiting turn and the resume, and the changed draft is a new card', async (_name, first, changed) => {
    const card = await ask(FIX, first())
    if (card.outcome !== 'waiting') throw new Error(card.outcome)
    const answered = await outbox(db, () => T0).answer(ADMIN_ASKS, card.action.id, { choice: 'deny', ifRev: card.action.rev, changeNote: 'Order 2 instead' })
    if (!('action' in answered)) throw new Error('refused')
    const resume = ACTION_TEXTS.result({ title: 'The change', lines: [], state: answered.action.state, ...resumeFacts(answered.action, ADMIN), laterWait: false })
    for (const words of [wordsFor(answered.action, 'Admin', false), resume]) expect(words).toContain('The approver asked for a change: "Order 2 instead". Draft it again with that change')
    // The same draft in an ordinary task would have gone out by itself.
    expect(await ask(ORDINARY, changed())).toMatchObject({ outcome: 'approved' })
    scheduled.length = 0
    const again = await ask(FIX, changed())
    expect(again).toMatchObject({ outcome: 'waiting', existing: false, action: { state: 'waiting', approved_by: null, grant_id: null, send_at_ms: null, change_note: null } })
    expect('action' in again && again.action.id).not.toBe(card.action.id)
    expect(scheduled).toEqual([])
  })
})
