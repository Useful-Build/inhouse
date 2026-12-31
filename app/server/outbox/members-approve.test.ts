// Stage 2 S-40, PR #915 review round 1: the mark "members can approve" (`t:mcp_member_approve`) as the settings route
// writes it (db/settings.ts, route 10's store) and as the dispatcher meets it (dispatch.ts `sendAction`, the real claim),
// on the real D1. Ways it can fail, written down first:
//  R1. the mark moved or removed leaves a member's waiting card with an Approve that is refused and that no admin may
//      answer (a dead end), instead of handing it to the admins; or it hands over a card it still covers, an admin's own
//      card, an approved one, or does so when the write itself was refused;
//  R2. a card made before the mark (an admins card) becomes the member's when the mark is set;
//  R3. the mark removed during the hold sends the approval anyway, or sends the card back to wait with an Approve
//      nobody may give, instead of handing it to the admins (who then approve it, and it goes out once);
//  R4. the mark turned off then on again during the hold changes what happens at the send (the approval was given under
//      the mark, and the Admin put it back: it goes out once), shown by the dispatcher's real outcome, not the claim alone;
//  R5. `whyRefused` (the claim's TS twin) names a reason for a marked row the claim would pass (it ignores the mark);
//  R7. (round 2) a lapse back to waiting for any other reason (a pause seen at the claim, a stale approval, a lowered
//      limit; a restore hold sends an approved row to `needs_check`, not back to waiting) after the mark is gone leaves
//      the member's card as theirs, with an Approve nobody may give;
//  R8. (round 2) the gate's pause sync or the sweep's stale-approval lapse does the same, or tells someone other than the
//      person who approved;
//  R9. (round 2) the mark removed between the request's read of it and the card's insert makes a member's card nobody
//      can answer;
//  R10. (round 2) a proposal for any other operation reads the mark.
//  R6. (GPT H1, kept on purpose) the mark is per tool, so it survives the same tool reconnected; an old-generation card
//      the member approves still never reaches the tool: the hub's own write entry refuses it (`definition_changed`).
// Phase 9 P2 (PR #915 deferred notes, PR #901 Fable):
//  R11. (GPT H2) a card made before the mark, or under a revision written since (removed and put back, or saved again),
//       is a member's to approve: the mark covers a card only at the revision pinned on it (0898), at the answer, at
//       the claim and in `whyRefused`, which names `approver_not_allowed` rather than throwing when the mark is put back
//       between the claim and its read;
//  R12. (round 3) a role change strands a card: promoted, the mark removed, then demoted, the person's own card waits
//       with an Approve nobody may give; or an admin's own card made before the mark stays theirs once demoted;
//  R13. (round 2) a card handed to the admins has no audit line of its own (the mark's write, a lapse, the gate, the
//       sweep, a demotion);
//  R14. (PR #901; one-door slice 4 removed the switch) a leftover row (a ceiling row forged off for the connected-tool
//       write, or the removed `t:mcp_writes` saying off) stops an Approve its approver rule allows;
//  R15. (GPT H4) a demotion that commits after the route let an Admin through still lets their setting write land.
// PR #938 review:
//  R16. (Fable) a removed Admin re-invited as a member keeps their own card the mark doesn't cover, with an Approve
//       nobody may give;
//  R17. (Sonnet) a batch's answer for a connected tool's write approves without the covering mark (another revision,
//       pinned 0 or never pinned), or a leftover row stops one the mark covers.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { WriteGateway, WriteResult } from '../../hub/index/contract.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { openStores } from '../db/stores.ts'
import { ceiling, leftoverSwitchRow, membersApproveSetting, person } from '../permissions/test-support.ts'
import { MEMBERS_APPROVE_KEY, markCovers, membersApproveMark, membersApproveSql } from '../permissions/members-approve.ts'
import type { Proposed } from '../permissions/types.ts'
import { claimStmt, whyRefused } from './claim.ts'
import { syncGate } from './gate.ts'
import { sweepOutbox } from './sweep.ts'
import { sendAction } from './dispatch.ts'
import { outboxFacts } from './facts.ts'
import { openOutbox } from './store.ts'
import { ADMIN, ASKER, HUB_FACTS, fakeHub, fresh, notices, requestCtx, rowOf, tagArgs, world } from './test-support.ts'
import { runBatch } from '../db/sql.ts'
import { batchAnswerStmts } from './batch/answer.ts'
import { mcpToolCall } from './operations/mcp-tool-call.ts'
import { failedWhyForAgent } from './words.ts'
import { timing } from './timing.ts'

declare global {
  var __INHOUSE_HUB_TEST__: boolean
}
globalThis.__INHOUSE_HUB_TEST__ = false

const db = env.DB
const stores = openStores(env)
const T0 = 1_800_000_000_000
const HASH = 'b'.repeat(64)
const NOTES: ConnectionWriteTools = {
  accountId: 'mcp:notes', label: 'Notes desk', generation: 7, policyRev: 3, paused: false, live: true, trusted: true,
  writeTools: [{ name: 'notes_write', mode: 'ask', hubName: 'notes_notes_write', defHash: HASH, description: 'Add a note.', inputSchema: { type: 'object' } }],
}
const DESK: ConnectionWriteTools = {
  ...NOTES, accountId: 'mcp:desk', label: 'Desk',
  writeTools: [{ name: 'desk_write', mode: 'ask', hubName: 'desk_desk_write', defHash: 'c'.repeat(64), description: 'Add a line.', inputSchema: { type: 'object' } }],
}
const MEMBER = { memberId: ASKER, role: 'member' as const }
const AN_ADMIN = { memberId: ADMIN, role: 'admin' as const }
/** A second admin, so the first can be demoted (never the last active Admin) and someone is left to write the mark. */
const ADMIN2 = 'm_ma_admin2'
const ANOTHER_ADMIN = { memberId: ADMIN2, role: 'admin' as const }

const port = (now: number) => openOutbox({
  db, requestId: fresh('ma'), now: () => now, turnLive: async () => true, schedule: async () => {},
  facts: outboxFacts({ db, hubAccounts: async () => HUB_FACTS, connections: async () => [NOTES, DESK] }),
})
/** A write to `account`'s tool asked by `asker` (default the member), at `nowMs`; its id. */
async function ask(account: 'mcp:notes' | 'mcp:desk', o: { asker?: typeof MEMBER | typeof AN_ADMIN; nowMs?: number; text?: string } = {}): Promise<string> {
  const tool = account === 'mcp:notes' ? 'notes_write' : 'desk_write'
  const r = await port(o.nowMs ?? T0).request(
    requestCtx({ nowMs: o.nowMs ?? T0, asker: o.asker ?? MEMBER }),
    { operation: 'mcp.tool.call', args: { connection: account, tool, arguments: { text: o.text ?? fresh('n') } } },
    { mode: 'tool' },
  )
  if (r.outcome !== 'waiting') throw new Error(`no card: ${JSON.stringify(r)}`)
  return r.action.id
}
/** The mark written as route 10 writes it (an Admin, through the settings store, with its audit line); the outcome. */
async function markVia(value: string | null, o: { stale?: boolean; by?: string } = {}) {
  const now = await db.prepare(`SELECT rev FROM settings WHERE owner = 'brand' AND key = ?`).bind(MEMBERS_APPROVE_KEY).first<number>('rev')
  return stores.settings.write(
    { owner: 'brand', scope: 'brand', key: MEMBERS_APPROVE_KEY, value, ifRev: (now ?? 0) + (o.stale ? 1 : 0) },
    { actorId: o.by ?? ADMIN, requestId: fresh('req'), nowMs: T0 + 5 },
  )
}
/** A role change as route 5 makes it (the members store, its batch and line), by the second admin; the outcome. */
async function roleOf(id: string, role: 'admin' | 'member') {
  const rev = await db.prepare('SELECT rev FROM members WHERE id = ?').bind(id).first<number>('rev')
  const done = await stores.members.changeRole({ id, role, ifRev: rev ?? -1 }, { actorId: ADMIN2, requestId: fresh('role'), nowMs: T0 + 6 })
  expect(done).toHaveProperty('ok')
}
/** The `action.handed_over` lines about this card. */
const handedOver = async (id: string) => (await db.prepare(
  "SELECT actor_id, args_json FROM audit_log WHERE action = 'action.handed_over' AND target_kind = 'action' AND target_id = ? ORDER BY id",
).bind(id).all<{ actor_id: string; args_json: string }>()).results
const send = async (id: string, nowMs: number, gateway = fakeHub(db, () => 'ok').gateway) => {
  const n = notices()
  await sendAction(id, { db, nowMs, hub: gateway, notify: n.notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000 })
  return n.list
}
const HOLD_OVER = T0 + 20_000

beforeEach(async () => {
  await world(db)
  await membersApproveSetting(db, null)
  await person(db, ADMIN2, 'admin')
})

describe('the mark moved or removed hands the cards it no longer covers to the admins (R1)', () => {
  it('removed: the member\'s waiting card becomes an admins card in the same write; an admin approves it and it goes out once', async () => {
    expect(await markVia('mcp:notes')).toMatchObject({ ok: { value: 'mcp:notes' } })
    const id = await ask('mcp:notes')
    expect(await rowOf(db, id)).toMatchObject({ approver_kind: 'person', approver: ASKER, rev: 1 })
    expect(await markVia(null)).toMatchObject({ ok: { value: null } })
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', approver_kind: 'admins', approver: 'role:admin', rev: 2, asked_by: ASKER })
    // R13: the hand-over has its own line, by the Admin who wrote the mark.
    expect(await handedOver(id)).toEqual([{ actor_id: ADMIN, args_json: JSON.stringify({ actionId: id }) }])
    // The member's Approve is refused; their Withdraw stays theirs (an admins card's asker may withdraw it).
    expect(await port(T0 + 10).answer(MEMBER, id, { choice: 'approve', ifRev: 2 })).toMatchObject({ refused: { code: 'forbidden' } })
    expect(await port(T0 + 10).answer(AN_ADMIN, id, { choice: 'approve', ifRev: 2 })).toMatchObject({ action: { state: 'approved', approved_by: ADMIN } })
    const hub = fakeHub(db, () => 'ok')
    await send(id, HOLD_OVER, hub.gateway)
    expect(hub.calls).toHaveLength(1)
    expect(hub.calls[0]!.violation).toBeNull()
    expect((await rowOf(db, id))!.state).toBe('sent')
  })

  it('moved to another tool: the old tool\'s waiting card is the admins\', the new tool\'s next card the member\'s; marked back, the handed-over card stays the admins\'', async () => {
    await markVia('mcp:notes')
    const notes = await ask('mcp:notes')
    await markVia('mcp:desk')
    expect(await rowOf(db, notes)).toMatchObject({ approver_kind: 'admins', approver: 'role:admin' })
    const desk = await ask('mcp:desk')
    expect(await rowOf(db, desk)).toMatchObject({ approver_kind: 'person', approver: ASKER })
    await markVia('mcp:notes')
    expect(await rowOf(db, notes)).toMatchObject({ approver_kind: 'admins', approver: 'role:admin', rev: 2 })
    expect(await rowOf(db, desk)).toMatchObject({ approver_kind: 'admins', approver: 'role:admin', rev: 2 })
  })

  it('hands over nothing else: an admin\'s own card, an approved card in its hold, or anything when the write is refused; the same tool saved again is a new revision (R11)', async () => {
    await markVia('mcp:notes')
    const covered = await ask('mcp:notes')
    const adminOwn = await ask('mcp:desk', { asker: AN_ADMIN })
    const held = await ask('mcp:notes')
    expect(await port(T0 + 1).answer(MEMBER, held, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
    // A refused write (a stale revision) changes no card and writes no line.
    expect(await markVia(null, { stale: true })).toHaveProperty('conflict')
    expect(await rowOf(db, covered)).toMatchObject({ approver_kind: 'person', rev: 1 })
    expect(await handedOver(covered)).toEqual([])
    // The same value again: a new revision of the mark, which no card was made under, so the member's waiting card goes
    // to the admins (PR #915 GPT H2: a card is covered only at the revision pinned on it).
    await markVia('mcp:notes')
    expect(await rowOf(db, covered)).toMatchObject({ approver_kind: 'admins', approver: 'role:admin', rev: 2 })
    expect(await handedOver(covered)).toHaveLength(1)
    await markVia(null)
    expect(await rowOf(db, adminOwn)).toMatchObject({ approver_kind: 'person', approver: ADMIN, rev: 1 })
    expect(await rowOf(db, held)).toMatchObject({ state: 'approved', approver_kind: 'person', approver: ASKER })
    expect(await handedOver(adminOwn)).toEqual([])
    expect(await handedOver(held)).toEqual([])
  })

  it('a card asked by an admin since demoted to member is handed over too (nobody else could answer it)', async () => {
    const id = await ask('mcp:desk', { asker: AN_ADMIN })
    // Demoted around the members store (no hand-over of its own), so the mark's write is what hands it over.
    await db.prepare("UPDATE members SET role = 'member' WHERE id = ?").bind(ADMIN).run()
    await markVia('mcp:notes', { by: ADMIN2 })
    expect(await rowOf(db, id)).toMatchObject({ approver_kind: 'admins', approver: 'role:admin' })
  })
})

describe('a card made before the mark stays the admins\' (R2)', () => {
  it('set after the card: the member still can\'t approve it, an admin does', async () => {
    const id = await ask('mcp:notes')
    expect(await rowOf(db, id)).toMatchObject({ approver_kind: 'admins', approver: 'role:admin' })
    await markVia('mcp:notes')
    expect(await rowOf(db, id)).toMatchObject({ approver_kind: 'admins', approver: 'role:admin', rev: 1 })
    expect(await port(T0 + 10).answer(MEMBER, id, { choice: 'approve', ifRev: 1 })).toMatchObject({ refused: { code: 'forbidden' } })
    expect(await port(T0 + 10).answer(AN_ADMIN, id, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
  })
})

describe('the dispatcher and the mark during the hold (R3, R4)', () => {
  it('removed during the hold: nothing goes out, the card waits again as an admins card; an admin approves it and it goes out once', async () => {
    await markVia('mcp:notes')
    const id = await ask('mcp:notes')
    expect(await port(T0 + 1).answer(MEMBER, id, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
    await markVia(null)
    const hub = fakeHub(db, () => 'ok')
    const told = await send(id, HOLD_OVER, hub.gateway)
    expect(hub.calls).toHaveLength(0)
    const back = (await rowOf(db, id))!
    expect(back).toMatchObject({ state: 'waiting', lapsed_reason: 'approver_not_allowed', approver_kind: 'admins', approver: 'role:admin', approved_by: null })
    // The member who approved is told it needs an OK again.
    expect(told.map(n => n.kind)).toEqual(['approval_lapsed'])
    expect(await port(HOLD_OVER + 1).answer(MEMBER, id, { choice: 'approve', ifRev: back.rev })).toMatchObject({ refused: { code: 'forbidden' } })
    expect(await port(HOLD_OVER + 1).answer(AN_ADMIN, id, { choice: 'approve', ifRev: back.rev })).toMatchObject({ action: { state: 'approved' } })
    await send(id, HOLD_OVER + 20_000, hub.gateway)
    expect(hub.calls).toHaveLength(1)
    expect((await rowOf(db, id))!.state).toBe('sent')
  })

  it('turned off then on again during the hold (R11): a new revision, so nothing goes out; the card waits as the admins\', an admin approves it and it goes out once', async () => {
    await markVia('mcp:notes')
    const id = await ask('mcp:notes')
    expect(await port(T0 + 1).answer(MEMBER, id, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
    await markVia(null)
    await markVia('mcp:notes')
    const hub = fakeHub(db, () => 'ok')
    expect((await send(id, HOLD_OVER, hub.gateway)).map(n => ({ kind: n.kind, to: n.to }))).toEqual([{ kind: 'approval_lapsed', to: ASKER }])
    expect(hub.calls).toHaveLength(0)
    const back = (await rowOf(db, id))!
    expect(back).toMatchObject({ state: 'waiting', lapsed_reason: 'approver_not_allowed', approver_kind: 'admins', approver: 'role:admin' })
    expect(await handedOver(id)).toHaveLength(1)
    expect(await port(HOLD_OVER + 1).answer(AN_ADMIN, id, { choice: 'approve', ifRev: back.rev })).toMatchObject({ action: { state: 'approved' } })
    await send(id, HOLD_OVER + 20_000, hub.gateway)
    expect(hub.calls.map(c => c.req.actionId)).toEqual([id])
    expect((await rowOf(db, id))!).toMatchObject({ state: 'sent', approved_by: ADMIN })
  })
})

describe("the claim's TS twin reads the mark (R5)", () => {
  it('for a marked row the claim passes, whyRefused names no reason; unmarked, or marked again since (a new revision), it names approver_not_allowed', async () => {
    await membersApproveSetting(db, '"mcp:notes"')
    const id = await ask('mcp:notes')
    await port(T0 + 1).answer(MEMBER, id, { choice: 'approve', ifRev: 1 })
    const row = (await rowOf(db, id))!
    expect(row.mark_rev).toBeGreaterThan(0)
    await expect(whyRefused(db, row, HOLD_OVER, 0)).rejects.toThrow("for a reason the dispatcher can't name")
    await membersApproveSetting(db, null)
    expect(await whyRefused(db, row, HOLD_OVER, 0)).toEqual({ kind: 'lapse', reason: 'approver_not_allowed' })
    await runBatch(db, [claimStmt({ actionId: id, nowMs: HOLD_OVER, pauseGen: 0, stamp: 'st_r5_off' })])
    expect((await rowOf(db, id))!.state).toBe('approved')
    // PR #915 round 2: the mark put back between the claim's refusal and `whyRefused`'s read is a new revision, so the
    // reason is still named (it no longer throws), and the claim agrees.
    await membersApproveSetting(db, '"mcp:notes"')
    expect(await whyRefused(db, row, HOLD_OVER, 0)).toEqual({ kind: 'lapse', reason: 'approver_not_allowed' })
    await runBatch(db, [claimStmt({ actionId: id, nowMs: HOLD_OVER, pauseGen: 0, stamp: 'st_r5_back' })])
    expect((await rowOf(db, id))!.state).toBe('approved')
    // A card made under the mark as it is now passes both.
    const now = await ask('mcp:notes')
    await port(T0 + 2).answer(MEMBER, now, { choice: 'approve', ifRev: 1 })
    await expect(whyRefused(db, (await rowOf(db, now))!, HOLD_OVER, 0)).rejects.toThrow("for a reason the dispatcher can't name")
    await runBatch(db, [claimStmt({ actionId: now, nowMs: HOLD_OVER, pauseGen: 0, stamp: 'st_r5_on' })])
    expect((await rowOf(db, now))!.state).toBe('sending')
  })
})

describe('the same tool reconnected keeps its mark, and an old card still never reaches it (R6, GPT H1)', () => {
  /** The hub's own write entry (gateway.ts) and the connection's write op (write-call.ts), loaded as the hub runs them. */
  interface HubCode {
    runWriteAction(deps: Record<string, unknown>, req: unknown): Promise<WriteResult>
    mcpWriteVia(stub: { connectionOp(accountId: string, op: string, req: unknown): unknown }, input: unknown): Promise<WriteResult>
    writeCallOp(ctx: unknown, req: unknown): Promise<unknown>
  }
  const load = async (): Promise<HubCode> => {
    const files = ['../../hub/outbox-entry/gateway.ts', '../../hub/connections/write-call.ts']
    const code = Object.assign({}, ...(await Promise.all(files.map(f => import(/* @vite-ignore */ f) as Promise<Record<string, unknown>>)))) as Record<string, unknown>
    for (const name of ['runWriteAction', 'mcpWriteVia', 'writeCallOp']) if (typeof code[name] !== 'function') throw new Error(`the hub no longer exports ${name}`)
    return code as unknown as HubCode
  }

  it('a card made at generation 7, the member\'s Approve after a reconnect (generation 8): the hub refuses it before any request', async () => {
    const hub = await load()
    await markVia('mcp:notes')
    const id = await ask('mcp:notes')
    // Reconnected: the same id, so the mark still names it, and the member's Approve passes the product's checks.
    expect(await port(T0 + 1).answer(MEMBER, id, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
    const record = { binding: { destinations: null }, generation: 8, policyRev: 3, paused: false, tools: [{ name: 'notes_write', hubName: 'notes_notes_write', mode: 'write', defHash: HASH }] }
    const reached: unknown[] = []
    const ctx = { accountId: 'mcp:notes', read: () => record, now: () => HOLD_OVER }
    const gateway: WriteGateway = {
      runAction: req => hub.runWriteAction({
        shopifyWrite: async () => { throw new Error('no Shopify write here') },
        slackChannelPost: async () => { throw new Error('no Slack post here') },
        mcpToolCall: (input: unknown) => hub.mcpWriteVia({ connectionOp: (_a, _op, r) => { reached.push(r); return hub.writeCallOp(ctx, r) } }, input),
      }, req),
    }
    await send(id, HOLD_OVER, gateway)
    // The write carried the generation it was approved under, and the connection's op refused it: nothing was sent.
    expect(reached).toEqual([expect.objectContaining({ tool: 'notes_write', expect: expect.objectContaining({ generation: 7 }) })])
    const row = (await rowOf(db, id))!
    expect(row.state).toBe('failed')
    expect(row.error_code).toBe('definition_changed')
  })
})

describe('every lapse back to waiting, and every way in, hands over a card the mark no longer covers (round 2)', () => {
  /** A member's card approved under the mark, then the mark removed by the Admin (the approved row is left as it is). */
  async function approvedThenUnmarked(): Promise<string> {
    await markVia('mcp:notes')
    const id = await ask('mcp:notes')
    expect(await port(T0 + 1).answer(MEMBER, id, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
    await markVia(null)
    expect(await rowOf(db, id)).toMatchObject({ state: 'approved', approver_kind: 'person' })
    return id
  }
  const adminApproves = async (id: string, nowMs: number) => {
    const row = (await rowOf(db, id))!
    expect(await port(nowMs).answer(MEMBER, id, { choice: 'approve', ifRev: row.rev })).toEqual({ refused: { code: 'forbidden', reason: 'not_owner' } })
    expect(await port(nowMs).answer(AN_ADMIN, id, { choice: 'approve', ifRev: row.rev })).toMatchObject({ action: { state: 'approved', approved_by: ADMIN } })
  }

  it('R7: a pause found at the claim (`paused`, not approver_not_allowed): the card waits as the admins\', the member is refused not_owner, an admin\'s Approve lands', async () => {
    const id = await approvedThenUnmarked()
    const hub = fakeHub(db, () => 'ok')
    const n = notices()
    // The object paused once since the approval (its generation moved): the claim refuses it and the lapse says `paused`.
    await sendAction(id, { db, nowMs: HOLD_OVER, hub: hub.gateway, notify: n.notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 1 }, timeoutMs: 1_000 })
    expect(hub.calls).toHaveLength(0)
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', lapsed_reason: 'paused', approver_kind: 'admins', approver: 'role:admin' })
    expect(n.list.map(x => x.to)).toEqual([ASKER])
    expect(await handedOver(id)).toHaveLength(1)
    await adminApproves(id, HOLD_OVER + 1)
  })

  it('R8: the gate\'s Pause sends it back as the admins\' (the notice to the member who approved); after Resume an admin approves it', async () => {
    const id = await approvedThenUnmarked()
    const n = notices()
    await syncGate({ db, state: () => ({ paused: true, pauseGen: 1 }), nowMs: T0 + 10, requestId: fresh('pause'), notify: n.notify })
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', lapsed_reason: 'paused', approver_kind: 'admins', approver: 'role:admin' })
    expect(n.list.map(x => ({ kind: x.kind, to: x.to, actionId: x.actionId }))).toEqual([{ kind: 'approval_lapsed', to: ASKER, actionId: id }])
    expect(await handedOver(id)).toHaveLength(1)
    await syncGate({ db, state: () => ({ paused: false, pauseGen: 2 }), nowMs: T0 + 20, requestId: fresh('resume'), notify: notices().notify })
    await adminApproves(id, T0 + 30)
  })

  it('R8: the sweep\'s stale approval sends it back as the admins\' (the notice to the member who approved); an admin approves it', async () => {
    const id = await approvedThenUnmarked()
    const n = notices()
    const at = T0 + 1 + 10 * 60_000 + 1
    await sweepOutbox({ db, nowMs: at, state: () => ({ paused: false, pauseGen: 0 }), scheduler: { ensure: () => {} }, notify: n.notify, requestId: fresh('sweep') })
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', lapsed_reason: 'stale_approval', approver_kind: 'admins', approver: 'role:admin' })
    expect(n.list.filter(x => x.kind === 'approval_lapsed').map(x => x.to)).toEqual([ASKER])
    expect(await handedOver(id)).toHaveLength(1)
    await adminApproves(id, at + 1)
  })

  it('R8: a card the mark still covers, and an admins card, keep their approver through a Pause', async () => {
    await markVia('mcp:notes')
    const covered = await ask('mcp:notes')
    const theirs = await ask('mcp:desk')
    await port(T0 + 1).answer(MEMBER, covered, { choice: 'approve', ifRev: 1 })
    await port(T0 + 1).answer(AN_ADMIN, theirs, { choice: 'approve', ifRev: 1 })
    await syncGate({ db, state: () => ({ paused: true, pauseGen: 1 }), nowMs: T0 + 10, requestId: fresh('pause'), notify: notices().notify })
    expect(await rowOf(db, covered)).toMatchObject({ state: 'waiting', approver_kind: 'person', approver: ASKER })
    expect(await rowOf(db, theirs)).toMatchObject({ state: 'waiting', approver_kind: 'admins', approver: 'role:admin' })
    expect([...await handedOver(covered), ...await handedOver(theirs)]).toEqual([])
  })

  it('R9: the mark removed between the request\'s read and the insert: the new card is the admins\' from the start', async () => {
    await markVia('mcp:notes')
    const facts = outboxFacts({ db, hubAccounts: async () => HUB_FACTS, connections: async () => [NOTES, DESK] })
    let read = false
    const racing = openOutbox({
      db, requestId: fresh('race'), now: () => T0, turnLive: async () => true, schedule: async () => {},
      facts: { ...facts, decideFacts: async (r, ctx) => { const f = await facts.decideFacts(r, ctx); expect(f.membersApprove).toEqual(['mcp:notes']); await markVia(null); read = true; return f } },
    })
    const made = await racing.request(requestCtx({ nowMs: T0, asker: MEMBER }), { operation: 'mcp.tool.call', args: { connection: 'mcp:notes', tool: 'notes_write', arguments: { text: 'race' } } }, { mode: 'tool' })
    expect(read).toBe(true)
    if (made.outcome !== 'waiting') throw new Error(`no card: ${JSON.stringify(made)}`)
    expect(made.action).toMatchObject({ approver_kind: 'admins', approver: 'role:admin', rev: 1 })
    expect(await rowOf(db, made.action.id)).toMatchObject({ approver_kind: 'admins', approver: 'role:admin' })
    expect(await port(T0 + 1).answer(AN_ADMIN, made.action.id, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
  })

  it('R10: a built-in proposal never looks the mark up; a connected write does', async () => {
    const seen: string[] = []
    const spy = new Proxy(db, {
      get(t, p) {
        // The mark's key is bound, or written into the text: a proposal's other settings, such as a limit, are no mark read.
        if (p === 'prepare') return (sql: string) => {
          if (sql.includes(MEMBERS_APPROVE_KEY)) seen.push(sql)
          return new Proxy(t.prepare(sql), {
            get(st, k) {
              if (k === 'bind') return (...v: unknown[]) => { if (v.includes(MEMBERS_APPROVE_KEY)) seen.push(sql); return st.bind(...v) }
              const v = Reflect.get(st, k) as unknown
              return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(st) : v
            },
          })
        }
        const v = (t as unknown as Record<string | symbol, unknown>)[p]
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
      },
    })
    const facts = outboxFacts({ db: spy, hubAccounts: async () => HUB_FACTS, connections: async () => [NOTES, DESK] })
    const reads = () => seen.filter(q => q.includes('value_json, rev FROM settings') && !q.includes('mas.')).length
    const viaSpy = openOutbox({ db, requestId: fresh('spy'), now: () => T0, turnLive: async () => true, schedule: async () => {}, facts })
    const tag = await viaSpy.request(requestCtx({ nowMs: T0 }), { operation: 'shopify.order.tag_add', args: tagArgs(4471) }, { mode: 'tool' })
    expect(tag.outcome).not.toBe('refused')
    expect(reads()).toBe(0)
    await viaSpy.request(requestCtx({ nowMs: T0 }), { operation: 'mcp.tool.call', args: { connection: 'mcp:notes', tool: 'notes_write', arguments: { text: 'spy' } } }, { mode: 'tool' })
    expect(reads()).toBe(1)
  })
})

describe('a card made before the mark, and a role change, never strand a card (R11, R12, round 3)', () => {
  it('GPT H2: an admin\'s own card made before the mark, the admin demoted, then the tool marked: the admins\' from the demotion, never the ex-admin\'s', async () => {
    const id = await ask('mcp:notes', { asker: AN_ADMIN })
    expect(await rowOf(db, id)).toMatchObject({ approver_kind: 'person', approver: ADMIN, mark_rev: 0 })
    await roleOf(ADMIN, 'member')
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', approver_kind: 'admins', approver: 'role:admin', rev: 2 })
    expect(await handedOver(id)).toEqual([{ actor_id: ADMIN2, args_json: JSON.stringify({ actionId: id }) }])
    await markVia('mcp:notes', { by: ADMIN2 })
    const ex = { memberId: ADMIN, role: 'member' as const }
    expect(await port(T0 + 10).answer(ex, id, { choice: 'approve', ifRev: 2 })).toEqual({ refused: { code: 'forbidden', reason: 'not_owner' } })
    expect(await port(T0 + 10).answer(ANOTHER_ADMIN, id, { choice: 'approve', ifRev: 2 })).toMatchObject({ action: { state: 'approved', approved_by: ADMIN2 } })
  })

  it('GPT H2: the same card, the tool marked first and then the admin demoted: made before the mark, so it still goes to the admins', async () => {
    const id = await ask('mcp:notes', { asker: AN_ADMIN })
    await markVia('mcp:notes')
    expect(await rowOf(db, id)).toMatchObject({ approver_kind: 'person', approver: ADMIN, mark_rev: 0 })
    await roleOf(ADMIN, 'member')
    expect(await rowOf(db, id)).toMatchObject({ approver_kind: 'admins', approver: 'role:admin' })
    expect(await handedOver(id)).toHaveLength(1)
  })

  it('an admin\'s own card made under the mark stays theirs when demoted: the mark covers it, so they may still approve it', async () => {
    await markVia('mcp:notes')
    const id = await ask('mcp:notes', { asker: AN_ADMIN })
    expect((await rowOf(db, id))!.mark_rev).toBeGreaterThan(0)
    await roleOf(ADMIN, 'member')
    expect(await rowOf(db, id)).toMatchObject({ approver_kind: 'person', approver: ADMIN, rev: 1 })
    expect(await handedOver(id)).toEqual([])
    expect(await port(T0 + 10).answer({ memberId: ADMIN, role: 'member' }, id, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
  })

  it('round 3: promoted, the mark removed, then demoted: the card goes to the admins at the demotion; another admin approves it and it goes out once', async () => {
    await markVia('mcp:notes')
    const id = await ask('mcp:notes')
    await roleOf(ASKER, 'admin')
    // Removed while the asker is an Admin: the card stays theirs (an Admin may approve it).
    await markVia(null)
    expect(await rowOf(db, id)).toMatchObject({ approver_kind: 'person', approver: ASKER, rev: 1 })
    await roleOf(ASKER, 'member')
    const back = (await rowOf(db, id))!
    expect(back).toMatchObject({ state: 'waiting', approver_kind: 'admins', approver: 'role:admin', rev: 2 })
    expect(await handedOver(id)).toHaveLength(1)
    expect(await port(T0 + 10).answer(MEMBER, id, { choice: 'approve', ifRev: 2 })).toEqual({ refused: { code: 'forbidden', reason: 'not_owner' } })
    expect(await port(T0 + 10).answer(AN_ADMIN, id, { choice: 'approve', ifRev: 2 })).toMatchObject({ action: { state: 'approved' } })
    const hub = fakeHub(db, () => 'ok')
    await send(id, HOLD_OVER, hub.gateway)
    expect(hub.calls.map(c => c.req.actionId)).toEqual([id])
    expect((await rowOf(db, id))!.state).toBe('sent')
  })

  it('a demoted Admin\'s cards on a connection of their own are withdrawn with the role change: no other admin can approve or send them', async () => {
    await db.prepare(
      `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id, owner, owner_known)
       VALUES ('mcp:notes', 'notes', 'Notes desk', '', 'https', 'none', 'live', 1, 0, 0, 7, 3, 1, 'req_own', ?, 1)`,
    ).bind(ADMIN).run()
    try {
      const waiting = await ask('mcp:notes', { asker: AN_ADMIN })
      const approved = await ask('mcp:notes', { asker: AN_ADMIN })
      expect(await port(T0 + 1).answer(AN_ADMIN, approved, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
      const team = await ask('mcp:desk', { asker: AN_ADMIN })
      await roleOf(ADMIN, 'member')
      const hub = fakeHub(db, () => 'ok')
      for (const id of [waiting, approved]) {
        const now = (await rowOf(db, id))!
        expect(now).toMatchObject({ state: 'withdrawn', approver_kind: 'person', lapsed_reason: 'account_changed' })
        expect(await handedOver(id)).toEqual([])
        expect(await port(T0 + 10).answer(ANOTHER_ADMIN, id, { choice: 'approve', ifRev: now.rev })).not.toHaveProperty('action')
        await send(id, HOLD_OVER, hub.gateway)
      }
      expect(hub.calls).toEqual([])
      expect(await rowOf(db, team)).toMatchObject({ state: 'waiting', approver_kind: 'admins' })
    } finally {
      await db.prepare("DELETE FROM tool_connections WHERE account_id = 'mcp:notes'").run()
    }
  })

  it('a demoted Admin\'s own connection still at the hub: a card already with the admins, approved by one, is refused and ends failed with why; a team one still sends, and so does an Admin\'s own', async () => {
    // The hub's owner check (hub/connections/record.ts `mayUse`): `mcp:notes` is ADMIN's, `mcp:desk` everyone's.
    const sent: string[] = []
    const gateway: WriteGateway = {
      async runAction(req) {
        if (req.accountId === 'mcp:notes' && req.actingMemberId !== ADMIN) return { ok: false, error: { code: 'unknown_tool', message: 'unknown tool' }, sent: 'no' }
        sent.push(req.actionId)
        return { ok: true, value: { ref: 'ran' } }
      },
    }
    const approve = async (id: string, by: typeof AN_ADMIN) =>
      expect(await port(T0 + 10).answer(by, id, { choice: 'approve', ifRev: (await rowOf(db, id))!.rev })).toMatchObject({ action: { state: 'approved' } })
    const whileAdmin = await ask('mcp:notes', { asker: AN_ADMIN })
    await approve(whileAdmin, AN_ADMIN)
    await send(whileAdmin, HOLD_OVER, gateway)
    // No row in the copy says whose it is, so the role change hands these over, as every earlier one did.
    const theirs = await ask('mcp:notes', { asker: AN_ADMIN })
    const team = await ask('mcp:desk', { asker: AN_ADMIN })
    await roleOf(ADMIN, 'member')
    for (const id of [theirs, team]) {
      expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', approver_kind: 'admins' })
      await approve(id, ANOTHER_ADMIN)
      await send(id, HOLD_OVER, gateway)
    }
    expect(sent).toEqual([whileAdmin, team])
    const ended = (await rowOf(db, theirs))!
    expect(ended).toMatchObject({ state: 'failed', error_code: 'unknown_tool' })
    expect(failedWhyForAgent(ended)).toBe('Why: the tool can’t be used for this any more.')
  })

  it('a demotion hands over only that person\'s waiting cards the mark doesn\'t cover, and nothing when it is refused', async () => {
    const theirs = await ask('mcp:desk', { asker: AN_ADMIN })
    const other = await ask('mcp:desk', { asker: ANOTHER_ADMIN })
    // The last-admin rule refuses a demotion that would leave no active Admin: nothing is handed over.
    await db.prepare("UPDATE members SET role = 'member' WHERE id = ?").bind(ADMIN2).run()
    const rev = (await db.prepare('SELECT rev FROM members WHERE id = ?').bind(ADMIN).first<number>('rev'))!
    expect(await stores.members.changeRole({ id: ADMIN, role: 'member', ifRev: rev }, { actorId: ADMIN, requestId: fresh('role'), nowMs: T0 + 6 })).toEqual({ refused: 'last_admin' })
    expect(await rowOf(db, theirs)).toMatchObject({ approver_kind: 'person', approver: ADMIN, rev: 1 })
    expect(await handedOver(theirs)).toEqual([])
    await db.prepare("UPDATE members SET role = 'admin' WHERE id = ?").bind(ADMIN2).run()
    await roleOf(ADMIN, 'member')
    expect(await rowOf(db, theirs)).toMatchObject({ approver_kind: 'admins' })
    expect(await rowOf(db, other)).toMatchObject({ approver_kind: 'person', approver: ADMIN2, rev: 1 })
  })
})

describe('a refund an Admin asked for never waits on someone who can no longer approve it', () => {
  const REFUND: Proposed = { operation: 'shopify.refund.create', args: { orderId: 'gid://shopify/Order/9001', lines: [], shippingMinor: 500, amount: { minor: 500, currency: 'USD' }, restock: false, notifyCustomer: false } }
  const asked = async (proposed: Proposed) => {
    const r = await port(T0).request(requestCtx({ nowMs: T0, asker: AN_ADMIN }), proposed, { mode: 'tool' })
    if (r.outcome !== 'waiting') throw new Error(`no card: ${JSON.stringify(r)}`)
    expect(r.action).toMatchObject({ approver_kind: 'person', approver: ADMIN })
    return r.action.id
  }
  beforeEach(async () => {
    await ceiling(db, 'shopify.refund.create', { enabled: true, perDayMax: 50_000, loweredRev: 1, unitsMax: 50_000 })
    await db.prepare("UPDATE connector_accounts SET currency = 'USD' WHERE account_id = 'shopify:store'").run()
  })

  it('made a Member: the refund goes to the admins with one line, and another Admin approves it; an order tag stays theirs', async () => {
    const refund = await asked(REFUND)
    const tag = await asked({ operation: 'shopify.order.tag_add', args: tagArgs(1) })
    await roleOf(ADMIN, 'member')
    expect(await rowOf(db, refund)).toMatchObject({ state: 'waiting', approver_kind: 'admins', approver: 'role:admin', rev: 2 })
    expect(await handedOver(refund)).toEqual([{ actor_id: ADMIN2, args_json: JSON.stringify({ actionId: refund }) }])
    expect(await port(T0 + 10).answer(ANOTHER_ADMIN, refund, { choice: 'approve', ifRev: 2 })).toMatchObject({ action: { state: 'approved' } })
    expect(await rowOf(db, tag)).toMatchObject({ approver_kind: 'person', approver: ADMIN, rev: 1 })
    expect(await port(T0 + 10).answer({ memberId: ADMIN, role: 'member' }, tag, { choice: 'once', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
  })

  it('approved, then made a Member during the hold: it waits again as the admins\', and nothing goes out', async () => {
    const refund = await asked(REFUND)
    expect(await port(T0).answer(AN_ADMIN, refund, { choice: 'approve', ifRev: 1 })).toHaveProperty('action')
    await roleOf(ADMIN, 'member')
    const hub = fakeHub(db, () => 'ok')
    await send(refund, HOLD_OVER, hub.gateway)
    expect(hub.calls).toEqual([])
    expect(await rowOf(db, refund)).toMatchObject({ state: 'waiting', lapsed_reason: 'approver_not_allowed', approver_kind: 'admins', approver: 'role:admin' })
  })
})

describe('a removed admin re-invited as a member, and a connected tool\'s batch answer, strand nothing (R16, R17, PR #938 review)', () => {
  it('R16: an admin\'s own card, the admin removed and re-invited as a member: the card goes to the admins, with one line', async () => {
    const id = await ask('mcp:notes', { asker: AN_ADMIN })
    expect(await rowOf(db, id)).toMatchObject({ approver_kind: 'person', approver: ADMIN, mark_rev: 0 })
    await db.prepare("UPDATE members SET email_norm = 'ada@example.com' WHERE id = ?").bind(ADMIN).run()
    const rev = (await db.prepare('SELECT rev FROM members WHERE id = ?').bind(ADMIN).first<number>('rev'))!
    expect(await stores.members.remove({ id: ADMIN, ifRev: rev }, { actorId: ADMIN2, requestId: fresh('rm'), nowMs: T0 + 6 })).toHaveProperty('ok')
    expect(await stores.members.invite({ name: 'Ada', email: 'Ada@example.com', role: 'member' }, { actorId: ADMIN2, requestId: fresh('inv'), nowMs: T0 + 7 }))
      .toMatchObject({ ok: { id: ADMIN, role: 'member' }, reinvited: true })
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', approver_kind: 'admins', approver: 'role:admin', rev: 2 })
    expect(await handedOver(id)).toEqual([{ actor_id: ADMIN2, args_json: JSON.stringify({ actionId: id }) }])
    expect(await port(T0 + 10).answer(ANOTHER_ADMIN, id, { choice: 'approve', ifRev: 2 })).toMatchObject({ action: { state: 'approved' } })
  })

  it('R16: re-invited as an admin, their own card stays theirs and nothing is handed over', async () => {
    const id = await ask('mcp:notes', { asker: AN_ADMIN })
    await db.prepare("UPDATE members SET email_norm = 'ada@example.com' WHERE id = ?").bind(ADMIN).run()
    const rev = (await db.prepare('SELECT rev FROM members WHERE id = ?').bind(ADMIN).first<number>('rev'))!
    expect(await stores.members.remove({ id: ADMIN, ifRev: rev }, { actorId: ADMIN2, requestId: fresh('rm'), nowMs: T0 + 6 })).toHaveProperty('ok')
    expect(await stores.members.invite({ name: 'Ada', email: 'ada@example.com', role: 'admin' }, { actorId: ADMIN2, requestId: fresh('inv'), nowMs: T0 + 7 })).toHaveProperty('ok')
    expect(await rowOf(db, id)).toMatchObject({ approver_kind: 'person', approver: ADMIN, rev: 1 })
    expect(await handedOver(id)).toEqual([])
  })

  it('a mark at revision 0 never covers a row pinned 0, in SQL or in markCovers', async () => {
    await db.prepare(
      `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, '"mcp:notes"', 0, 1, 'admin', 'r')
       ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = 0`,
    ).bind(MEMBERS_APPROVE_KEY).run()
    const covered = await db.prepare(
      `WITH a AS (SELECT 'mcp:notes' AS account_id, 'mcp.tool.call' AS operation, 0 AS mark_rev) SELECT COUNT(*) AS n FROM a WHERE ${membersApproveSql('a')}`,
    ).first<number>('n')
    expect(covered).toBe(0)
    const mark = await membersApproveMark(db)
    expect(mark).toEqual({ tools: ['mcp:notes'], rev: 0 })
    expect(markCovers(mark, { account_id: 'mcp:notes', operation: 'mcp.tool.call', mark_rev: 0 })).toBe(false)
  })

  it('R17: a member\'s batch for a connected tool is approved only under the covering mark, whatever is left over', async () => {
    // A waiting collecting batch made through the real path (Shopify), then made a member's batch for a connected tool's
    // write, as `answerBatch` would read it: the answer's own statement (`batchAnswerStmts`) decides.
    await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 100 })
    // Leftover rows (one-door slice 4): a ceiling row forged off with no room, and the removed switch "off". Neither is read.
    await ceiling(db, 'mcp.tool.call', { enabled: false, perDayMax: 0, loweredRev: 1, unitsMax: 0 })
    await leftoverSwitchRow(db, 'false')
    const tag = (k: number) => port(T0).request(requestCtx({ nowMs: T0, chatId: 'c_ma_batch' }), { operation: 'shopify.order.tag_add', args: tagArgs(k) }, { mode: 'tool' })
    for (let k = 1; k <= 5; k++) await tag(k)
    const got = await tag(100)
    if (got.outcome !== 'collected') throw new Error(`expected a collected call: ${JSON.stringify(got)}`)
    const id = got.action.id
    await markVia('mcp:notes')
    const rev = (await db.prepare(`SELECT rev FROM settings WHERE owner = 'brand' AND key = ?`).bind(MEMBERS_APPROVE_KEY).first<number>('rev'))!
    await db.prepare(`UPDATE outbox_actions SET operation = 'mcp.tool.call', account_id = 'mcp:notes', approver_kind = 'person', approver = ?, grant_id = NULL WHERE id = ?`)
      .bind(ASKER, id).run()
    const answer = async (markRev: number | null) => {
      await db.prepare('UPDATE outbox_actions SET mark_rev = ? WHERE id = ?').bind(markRev, id).run()
      const before = (await rowOf(db, id))!
      const t = (await db.prepare('SELECT SUM(records) AS records, SUM(units) AS units FROM outbox_items WHERE action_id = ?').bind(id).first<{ records: number; units: number }>())!
      const { stmts } = batchAnswerStmts({
        before, entry: mcpToolCall, actorId: ASKER, choice: 'approve', ifRev: before.rev, upTo: before.items_n, totals: t,
        nowMs: T0 + 1, holdMs: timing().holdMs, stamp: fresh('st'), requestId: fresh('req'), changeNote: null,
      }, s => s)
      await runBatch(db, stmts)
      return (await rowOf(db, id))!.state
    }
    // The mark at another revision, pinned 0 (made before the mark) or never pinned: still waiting.
    for (const pin of [rev - 1, 0, null]) expect(await answer(pin), String(pin)).toBe('waiting')
    // The covering mark, the leftover rows in place: approved.
    expect(await answer(rev)).toBe('approved')
  })
})

describe('leftover rows never stop an answer: a waiting connected-tool card is answered as its approver rule says (R14, one-door slice 4)', () => {
  it('the member\'s card under the mark and an admins card: Approve lands with a forged ceiling row off and the removed switch "off" stored; No still answers', async () => {
    await markVia('mcp:notes')
    const mine = await ask('mcp:notes')
    const admins = await ask('mcp:desk')
    const denied = await ask('mcp:notes')
    await ceiling(db, 'mcp.tool.call', { enabled: false, perDayMax: 0, loweredRev: 1, unitsMax: 0 })
    await leftoverSwitchRow(db, 'false')
    // Who may not answer still can't: the member on the admins card.
    expect(await port(T0 + 1).answer(MEMBER, admins, { choice: 'approve', ifRev: 1 })).toMatchObject({ refused: { code: 'forbidden' } })
    expect(await port(T0 + 1).answer(MEMBER, mine, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved', approved_by: ASKER } })
    expect(await port(T0 + 1).answer(AN_ADMIN, admins, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
    expect(await port(T0 + 1).answer(MEMBER, denied, { choice: 'deny', ifRev: 1 })).toMatchObject({ action: { state: 'denied' } })
  })
})

describe('a demotion between the route\'s check and the setting\'s write (R15, GPT H4)', () => {
  it('an Admin demoted after the route let them through: the write is refused `not_admin`, nothing is saved, no line, no card handed over', async () => {
    await markVia('mcp:notes')
    const id = await ask('mcp:notes')
    const before = (await db.prepare(`SELECT rev, value_json FROM settings WHERE owner = 'brand' AND key = ?`).bind(MEMBERS_APPROVE_KEY).first<{ rev: number; value_json: string }>())!
    const lines = async () => (await db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'setting.changed' AND actor_id = ?").bind(ADMIN).first<number>('n'))!
    const linesBefore = await lines()
    await roleOf(ADMIN, 'member')
    expect(await markVia(null)).toEqual({ refused: 'not_admin' })
    expect(await db.prepare(`SELECT rev, value_json FROM settings WHERE owner = 'brand' AND key = ?`).bind(MEMBERS_APPROVE_KEY).first()).toEqual(before)
    expect(await lines()).toBe(linesBefore)
    expect(await rowOf(db, id)).toMatchObject({ approver_kind: 'person', approver: ASKER, rev: 1 })
    // Any brand setting, not only the mark; the Admin still in role writes it.
    const tz = { owner: 'brand', scope: 'brand' as const, key: 'g:tz', value: 'Europe/Paris', ifRev: 0 }
    expect(await stores.settings.write(tz, { actorId: ADMIN, requestId: fresh('tz'), nowMs: T0 + 7 })).toEqual({ refused: 'not_admin' })
    expect(await stores.settings.write(tz, { actorId: ADMIN2, requestId: fresh('tz'), nowMs: T0 + 7 })).toHaveProperty('ok')
  })
})
