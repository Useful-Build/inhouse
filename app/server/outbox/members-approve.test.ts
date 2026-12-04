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
//  R7. (round 2) a lapse back to waiting for any other reason (a pause seen at the claim, a stale approval, a restore hold,
//      a lowered limit) after the mark is gone leaves the member's card as theirs, with an Approve nobody may give;
//  R8. (round 2) the gate's pause sync or the sweep's stale-approval lapse does the same, or tells someone other than the
//      person who approved;
//  R9. (round 2) the mark removed between the request's read of it and the card's insert makes a member's card nobody
//      can answer;
//  R10. (round 2) a proposal for any other operation reads the mark.
//  R6. (GPT H1, kept on purpose) the mark is per tool, so it survives the same tool reconnected; an old-generation card
//      the member approves still never reaches the tool: the hub's own write entry refuses it (`definition_changed`).
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { WriteGateway, WriteResult } from '../../hub/index/contract.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { openStores } from '../db/stores.ts'
import { ceiling, membersApproveSetting } from '../permissions/test-support.ts'
import { MEMBERS_APPROVE_KEY } from '../permissions/members-approve.ts'
import { claimStmt, whyRefused } from './claim.ts'
import { syncGate } from './gate.ts'
import { sweepOutbox } from './sweep.ts'
import { sendAction } from './dispatch.ts'
import { outboxFacts } from './facts.ts'
import { openOutbox } from './store.ts'
import { ADMIN, ASKER, HUB_FACTS, fakeHub, fresh, notices, requestCtx, rowOf, tagArgs, world } from './test-support.ts'
import { runBatch } from '../db/sql.ts'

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
  writeTools: [{ name: 'notes_write', hubName: 'notes_notes_write', defHash: HASH, description: 'Add a note.', inputSchema: { type: 'object' } }],
}
const DESK: ConnectionWriteTools = {
  ...NOTES, accountId: 'mcp:desk', label: 'Desk',
  writeTools: [{ name: 'desk_write', hubName: 'desk_desk_write', defHash: 'c'.repeat(64), description: 'Add a line.', inputSchema: { type: 'object' } }],
}
const MEMBER = { memberId: ASKER, role: 'member' as const }
const AN_ADMIN = { memberId: ADMIN, role: 'admin' as const }

const port = (now: number) => openOutbox({
  db, requestId: fresh('ma'), now: () => now, schedule: async () => {},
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
async function markVia(value: string | null, o: { stale?: boolean } = {}) {
  const now = await db.prepare(`SELECT rev FROM settings WHERE owner = 'brand' AND key = ?`).bind(MEMBERS_APPROVE_KEY).first<number>('rev')
  return stores.settings.write(
    { owner: 'brand', scope: 'brand', key: MEMBERS_APPROVE_KEY, value, ifRev: (now ?? 0) + (o.stale ? 1 : 0) },
    { actorId: ADMIN, requestId: fresh('req'), nowMs: T0 + 5 },
  )
}
const send = async (id: string, nowMs: number, gateway = fakeHub(db, () => 'ok').gateway) => {
  const n = notices()
  await sendAction(id, { db, nowMs, hub: gateway, notify: n.notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000 })
  return n.list
}
const HOLD_OVER = T0 + 20_000

beforeEach(async () => {
  await world(db)
  await ceiling(db, 'mcp.tool.call', { enabled: true, perDayMax: 50, loweredRev: 1 })
  await membersApproveSetting(db, null)
})

describe('the mark moved or removed hands the cards it no longer covers to the admins (R1)', () => {
  it('removed: the member\'s waiting card becomes an admins card in the same write; an admin approves it and it goes out once', async () => {
    expect(await markVia('mcp:notes')).toMatchObject({ ok: { value: 'mcp:notes' } })
    const id = await ask('mcp:notes')
    expect(await rowOf(db, id)).toMatchObject({ approver_kind: 'person', approver: ASKER, rev: 1 })
    expect(await markVia(null)).toMatchObject({ ok: { value: null } })
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', approver_kind: 'admins', approver: 'role:admin', rev: 2, asked_by: ASKER })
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

  it('hands over nothing else: a card it still covers, an admin\'s own card, an approved card in its hold, or anything when the write is refused', async () => {
    await markVia('mcp:notes')
    const covered = await ask('mcp:notes')
    const adminOwn = await ask('mcp:desk', { asker: AN_ADMIN })
    const held = await ask('mcp:notes')
    expect(await port(T0 + 1).answer(MEMBER, held, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
    // The same value again: the mark still covers `covered`.
    await markVia('mcp:notes')
    expect(await rowOf(db, covered)).toMatchObject({ approver_kind: 'person', rev: 1 })
    // A refused write (a stale revision) changes no card.
    expect(await markVia(null, { stale: true })).toHaveProperty('conflict')
    expect(await rowOf(db, covered)).toMatchObject({ approver_kind: 'person', rev: 1 })
    await markVia(null)
    expect(await rowOf(db, covered)).toMatchObject({ approver_kind: 'admins' })
    expect(await rowOf(db, adminOwn)).toMatchObject({ approver_kind: 'person', approver: ADMIN, rev: 1 })
    expect(await rowOf(db, held)).toMatchObject({ state: 'approved', approver_kind: 'person', approver: ASKER })
  })

  it('a card asked by an admin since demoted to member is handed over too (nobody else could answer it)', async () => {
    const id = await ask('mcp:desk', { asker: AN_ADMIN })
    await db.prepare("UPDATE members SET role = 'member' WHERE id = ?").bind(ADMIN).run()
    await markVia('mcp:notes')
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

  it('turned off then on again during the hold: the approval given under the mark goes out once, as the dispatcher really sends it', async () => {
    await markVia('mcp:notes')
    const id = await ask('mcp:notes')
    expect(await port(T0 + 1).answer(MEMBER, id, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
    await markVia(null)
    await markVia('mcp:notes')
    const hub = fakeHub(db, () => 'ok')
    await send(id, HOLD_OVER, hub.gateway)
    expect(hub.calls.map(c => c.req.actionId)).toEqual([id])
    expect(hub.calls[0]!.violation).toBeNull()
    expect((await rowOf(db, id))!).toMatchObject({ state: 'sent', approved_by: ASKER, approver_kind: 'person' })
  })
})

describe("the claim's TS twin reads the mark (R5)", () => {
  it('for a marked row the claim passes, whyRefused names no reason; unmarked, it names approver_not_allowed', async () => {
    await membersApproveSetting(db, '"mcp:notes"')
    const id = await ask('mcp:notes')
    await port(T0 + 1).answer(MEMBER, id, { choice: 'approve', ifRev: 1 })
    const row = (await rowOf(db, id))!
    await expect(whyRefused(db, row, HOLD_OVER, 0)).rejects.toThrow("for a reason the dispatcher can't name")
    await membersApproveSetting(db, null)
    expect(await whyRefused(db, row, HOLD_OVER, 0)).toEqual({ kind: 'lapse', reason: 'approver_not_allowed' })
    // The claim agrees both ways.
    await runBatch(db, [claimStmt({ actionId: id, nowMs: HOLD_OVER, pauseGen: 0, stamp: 'st_r5_off' })])
    expect((await rowOf(db, id))!.state).toBe('approved')
    await membersApproveSetting(db, '"mcp:notes"')
    await runBatch(db, [claimStmt({ actionId: id, nowMs: HOLD_OVER, pauseGen: 0, stamp: 'st_r5_on' })])
    expect((await rowOf(db, id))!.state).toBe('sending')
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
    const record = { generation: 8, policyRev: 3, paused: false, tools: [{ name: 'notes_write', hubName: 'notes_notes_write', mode: 'write', defHash: HASH }] }
    const reached: unknown[] = []
    const ctx = { accountId: 'mcp:notes', read: () => record, now: () => HOLD_OVER }
    const gateway: WriteGateway = {
      runAction: req => hub.runWriteAction({
        shopifyWrite: async () => { throw new Error('no Shopify write here') },
        slackChannelPost: async () => { throw new Error('no Slack post here') },
        mcpToolCall: (input: unknown) => hub.mcpWriteVia({ connectionOp: (_a, _op, r) => { reached.push(r); return hub.writeCallOp(ctx, r) } }, input),
        mcpWritesOn: true,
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
    await adminApproves(id, HOLD_OVER + 1)
  })

  it('R8: the gate\'s Pause sends it back as the admins\' (the notice to the member who approved); after Resume an admin approves it', async () => {
    const id = await approvedThenUnmarked()
    const n = notices()
    await syncGate({ db, state: () => ({ paused: true, pauseGen: 1 }), nowMs: T0 + 10, requestId: fresh('pause'), notify: n.notify })
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', lapsed_reason: 'paused', approver_kind: 'admins', approver: 'role:admin' })
    expect(n.list.map(x => ({ kind: x.kind, to: x.to, actionId: x.actionId }))).toEqual([{ kind: 'approval_lapsed', to: ASKER, actionId: id }])
    await syncGate({ db, state: () => ({ paused: false, pauseGen: 2 }), nowMs: T0 + 20, requestId: fresh('resume'), notify: notices().notify })
    await adminApproves(id, T0 + 30)
  })

  it('R8: the sweep\'s stale approval sends it back as the admins\' (the notice to the member who approved); an admin approves it', async () => {
    const id = await approvedThenUnmarked()
    const n = notices()
    const at = T0 + 1 + 10 * 60_000 + 1
    await sweepOutbox({ db, nowMs: at, state: () => ({ paused: false, pauseGen: 0 }), scheduler: { ensure: async () => {} }, notify: n.notify, requestId: fresh('sweep') })
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', lapsed_reason: 'stale_approval', approver_kind: 'admins', approver: 'role:admin' })
    expect(n.list.filter(x => x.kind === 'approval_lapsed').map(x => x.to)).toEqual([ASKER])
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
  })

  it('R9: the mark removed between the request\'s read and the insert: the new card is the admins\' from the start', async () => {
    await markVia('mcp:notes')
    const facts = outboxFacts({ db, hubAccounts: async () => HUB_FACTS, connections: async () => [NOTES, DESK] })
    let read = false
    const racing = openOutbox({
      db, requestId: fresh('race'), now: () => T0, schedule: async () => {},
      facts: { ...facts, decideFacts: async (r, ctx) => { const f = await facts.decideFacts(r, ctx); expect(f.membersApprove).toBe('mcp:notes'); await markVia(null); read = true; return f } },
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
        if (p === 'prepare') return (sql: string) => { seen.push(sql); return t.prepare(sql) }
        const v = (t as unknown as Record<string | symbol, unknown>)[p]
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
      },
    })
    const facts = outboxFacts({ db: spy, hubAccounts: async () => HUB_FACTS, connections: async () => [NOTES, DESK] })
    const reads = () => seen.filter(q => q.includes('FROM settings') && !q.includes('mas.')).length
    const viaSpy = openOutbox({ db, requestId: fresh('spy'), now: () => T0, schedule: async () => {}, facts })
    const tag = await viaSpy.request(requestCtx({ nowMs: T0 }), { operation: 'shopify.order.tag_add', args: tagArgs(4471) }, { mode: 'tool' })
    expect(tag.outcome).not.toBe('refused')
    expect(reads()).toBe(0)
    await viaSpy.request(requestCtx({ nowMs: T0 }), { operation: 'mcp.tool.call', args: { connection: 'mcp:notes', tool: 'notes_write', arguments: { text: 'spy' } } }, { mode: 'tool' })
    expect(reads()).toBe(1)
  })
})

