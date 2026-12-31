// A change asked from a task that read a customer's details. The agent's words may hold what it read, so a connected
// tool's write, and anything asked through `approval_request`, goes only on a card a person answers with a yes for that
// one action. Ways it can fail, written down first:
//  1. a connected tool switched On (a trusted one too) runs with no card;
//  2. the card can be answered "Always allow", or offers an Admin "Always allow this tool";
//  3. `approval_request` makes a card a grant may follow, with or without a grant in place;
//  4. the card can't be approved at all, or its approval doesn't send it;
//  5. a task that read none loses its switch, its ask card or its "Always allow this tool";
//  6. a change to the store itself from the task that did read is held back too.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { WriteGateway, WriteRequest } from '../../hub/index/contract.ts'
import { recordCustomerRead } from '../db/customer-reads.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { membersApproveSetting } from '../permissions/test-support.ts'
import type { Proposed } from '../permissions/types.ts'
import { cardOf } from './card.ts'
import { sendAction } from './dispatch.ts'
import { outboxFacts } from './facts.ts'
import { openOutbox } from './store.ts'
import { ADMIN, ASKER, HUB_FACTS, fresh, notices, requestCtx, rowOf, tagArgs, tagGrant, world } from './test-support.ts'
import type { OutboxRequestMode } from './types.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const READ = 'c_cd_card_read'
const PLAIN = 'c_cd_card_plain'
const AN_ADMIN = { memberId: ADMIN, role: 'admin' as const }
const A_MEMBER = { memberId: ASKER, role: 'member' as const }
const tools = (mode: 'write' | 'ask', trusted = true): ConnectionWriteTools => ({
  accountId: 'mcp:notes', label: 'Notes', generation: 7, policyRev: 3, paused: false, live: true, trusted,
  writeTools: [{ name: 'notes_write', mode, hubName: 'notes_notes_write', defHash: 'b'.repeat(64), description: 'Add a note.', inputSchema: { type: 'object' } }],
})
let connections: ConnectionWriteTools[] = []

const port = (now = T0) => openOutbox({
  db, requestId: fresh('cdc'), now: () => now, turnLive: async () => true, schedule: async () => {},
  facts: outboxFacts({ db, hubAccounts: async () => HUB_FACTS, connections: async () => connections }),
})
const NOTE = (): Proposed => ({ operation: 'mcp.tool.call', args: { connection: 'mcp:notes', tool: 'notes_write', arguments: { text: `Ada Example is a repeat buyer ${fresh('n')}` } } })
const TAG = (order: number): Proposed => ({ operation: 'shopify.order.tag_add', args: tagArgs(order) })
const ask = (chatId: string, proposed: Proposed, o: { mode?: OutboxRequestMode; asker?: typeof AN_ADMIN | typeof A_MEMBER; script?: true } = {}) =>
  port().request(requestCtx({ nowMs: T0, chatId, asker: o.asker ?? AN_ADMIN, invocation: { runId: 'r_cdc', turnId: fresh('t'), toolUseId: fresh('tu') } }), proposed, { mode: o.mode ?? 'tool', ...(o.script ? { script: true as const } : {}) })
const read = (chatId: string) => recordCustomerRead(db, { atMs: T0, memberId: ADMIN, chatId, turnId: 't_cd_card', tool: 'customer_lookup', customerId: '7001' })
const EXACT = { outcome: 'waiting', action: { state: 'waiting', verdict: 'exact', guardrail: 'unreviewed', approver_kind: 'person', approved_by: null, grant_id: null } }

beforeEach(async () => {
  await world(db)
  await membersApproveSetting(db, null)
  await db.prepare('DELETE FROM customer_data_reads').run()
  connections = [tools('write')]
  await read(READ)
})

describe('a connected tool switched On, from a task that read customer details', () => {
  it.each([[true], [false]])('waits on an exact card to the asker and reaches the tool only once they say yes (trusted: %s) (failures 1, 4)', async trusted => {
    connections = [tools('write', trusted)]
    const r = await ask(READ, NOTE())
    expect(r).toMatchObject({ ...EXACT, action: { ...EXACT.action, approver: ADMIN } })
    if (r.outcome !== 'waiting') throw new Error('not waiting')
    const calls: WriteRequest[] = []
    const gateway: WriteGateway = { runAction: async req => { calls.push(req); return { ok: true, value: { ref: 'note-1' } } as never } }
    const send = () => sendAction(r.action.id, { db, nowMs: T0 + 30_000, hub: gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000 })
    await send()
    expect(calls).toEqual([])
    expect(await port(T0 + 1).answer(AN_ADMIN, r.action.id, { choice: 'approve', ifRev: r.action.rev })).toMatchObject({ action: { state: 'approved', approved_by: ADMIN } })
    await send()
    expect(calls).toHaveLength(1)
    expect((await rowOf(db, r.action.id))!.state).toBe('sent')
  })

  it('takes no "Always allow" and no "Allow once", and offers an Admin no "Always allow this tool" (failure 2)', async () => {
    const r = await ask(READ, NOTE())
    if (r.outcome !== 'waiting') throw new Error('not waiting')
    for (const choice of ['always', 'once'] as const) {
      expect(await port(T0 + 1).answer(AN_ADMIN, r.action.id, { choice, ifRev: r.action.rev }), choice).toMatchObject({ refused: {} })
    }
    expect((await rowOf(db, r.action.id))!.state).toBe('waiting')
    const card = cardOf((await rowOf(db, r.action.id))!, AN_ADMIN, T0 + 1)!
    expect([card.kind, card.levelTool]).toEqual(['exact', undefined])
  })

  it('a script\'s proposal of it is an exact card too, as before', async () => {
    expect(await ask(READ, NOTE(), { script: true })).toMatchObject({ outcome: 'waiting', action: { verdict: 'exact' } })
  })

  it('a task that read none still runs it on the switch (failure 5)', async () => {
    expect(await ask(PLAIN, NOTE())).toMatchObject({ outcome: 'approved', action: { verdict: 'run', approved_by: 'switch' } })
  })
})

describe('a connected tool on Ask each time', () => {
  it('asks on the same exact card either way; only the task that read none offers an Admin "Always allow this tool" (failures 2, 5)', async () => {
    connections = [tools('ask')]
    const plain = await ask(PLAIN, NOTE())
    const kept = await ask(READ, NOTE())
    expect(plain).toMatchObject(EXACT)
    expect(kept).toMatchObject(EXACT)
    if (plain.outcome !== 'waiting' || kept.outcome !== 'waiting') throw new Error('not waiting')
    expect(cardOf(plain.action, AN_ADMIN, T0 + 1)!.levelTool).toEqual({ name: 'notes_write', defHash: 'b'.repeat(64) })
    expect(cardOf(kept.action, AN_ADMIN, T0 + 1)!.levelTool).toBeUndefined()
  })
})

describe('approval_request from a task that read customer details', () => {
  it('is an exact card whatever it asks for, with or without an "Always allow" in place; from a task that read none it is the ask card as before (failures 3, 5)', async () => {
    const asked = (chatId: string, order: number) => ask(chatId, TAG(order), { mode: 'ask_only', asker: A_MEMBER })
    expect(await asked(PLAIN, 1)).toMatchObject({ outcome: 'waiting', action: { verdict: 'ask' } })
    const kept = await asked(READ, 2)
    expect(kept).toMatchObject({ outcome: 'waiting', action: { verdict: 'exact', guardrail: 'unreviewed', approver: ASKER } })
    await tagGrant(db)
    expect(await asked(PLAIN, 3)).toMatchObject({ outcome: 'waiting', action: { verdict: 'ask' } })
    expect(await asked(READ, 4)).toMatchObject({ outcome: 'waiting', action: { verdict: 'exact', guardrail: 'unreviewed' } })
    if (kept.outcome !== 'waiting') throw new Error('not waiting')
    expect(await port(T0 + 1).answer(A_MEMBER, kept.action.id, { choice: 'always', ifRev: kept.action.rev })).toMatchObject({ refused: {} })
    expect(await port(T0 + 2).answer(A_MEMBER, kept.action.id, { choice: 'approve', ifRev: kept.action.rev })).toMatchObject({ action: { state: 'approved' } })
  })

  it('a connected tool asked that way is the exact card too', async () => {
    expect(await ask(READ, NOTE(), { mode: 'ask_only' })).toMatchObject(EXACT)
  })
})

describe('a change to the store itself, by its own tool, from the task that read (failure 6)', () => {
  it('asks as it always did, and runs under the person\'s "Always allow"', async () => {
    expect(await ask(READ, TAG(5), { asker: A_MEMBER })).toMatchObject({ outcome: 'waiting', action: { verdict: 'ask' } })
    await tagGrant(db)
    expect(await ask(READ, TAG(6), { asker: A_MEMBER })).toMatchObject({ outcome: 'approved', action: { verdict: 'run' } })
  })
})
