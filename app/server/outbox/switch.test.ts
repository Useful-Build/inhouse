// A connected tool's switch at the outbox (decision 0033), on the real D1 and the real dispatcher. Ways it can fail,
// written down first:
//  S1. a call on a tool switched On waits as a card, runs with no hold, runs twice, or reaches the hub without saying it
//      went out on the switch; or its Undo during the hold doesn't stop it;
//  S2. Ask each time (or a tool not On) runs on the switch, or a member's call runs without the set "Members can use
//      changes" holding the tool (it must be an admins card), or the set's other tools stop counting;
//  S3. the volume cap lets an 11th call in one turn, or a 101st in a day, run on the switch (each must be a `count` card,
//      once), or an Undone row buys room;
//  S4. a Pause before the call makes a card that runs after the Resume (it must be refused plainly), or a switch row that
//      lapses (a Pause during the hold, a stale approval at the sweep, a claim the guard refuses) goes back to wait as a
//      card nobody asked for (it must be withdrawn, and its asker told);
//  S5. a person's routine can't use an On tool, or a system routine (no one to ask) can;
//  S6. the tool's answer is lost, or kept anywhere but the row's result.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { WriteGateway, WriteRequest } from '../../hub/index/contract.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { membersApproveSetting, person } from '../permissions/test-support.ts'
import { cardOf, kindOf } from './card.ts'
import { sendAction } from './dispatch.ts'
import { outboxFacts } from './facts.ts'
import { syncGate } from './gate.ts'
import { openOutbox } from './store.ts'
import { sweepOutbox } from './sweep.ts'
import { SWITCH_CAP_PER_TURN } from '../../evals/anytool/types.ts'
import { SWITCH_CAP } from './switch.ts'
import { ADMIN, ASKER, HUB_FACTS, fresh, notices, requestCtx, rowOf, world } from './test-support.ts'
import type { OutboxRequestCtx } from './types.ts'
import { SWITCH_WITHDRAWN_TEXT } from './words.ts'

declare global {
  var __INHOUSE_HUB_TEST__: boolean
}
globalThis.__INHOUSE_HUB_TEST__ = false

const db = env.DB
const T0 = 1_800_000_000_000
const tools = (accountId: string, name: string, mode: 'write' | 'ask'): ConnectionWriteTools => ({
  accountId, label: accountId, generation: 7, policyRev: 3, paused: false, live: true, trusted: true,
  writeTools: [{ name, mode, hubName: `${accountId.slice(4)}_${name}`, defHash: 'b'.repeat(64), description: 'Add a note.', inputSchema: { type: 'object' } }],
})
let connections: ConnectionWriteTools[] = []
const MEMBER = { memberId: ASKER, role: 'member' as const }
const AN_ADMIN = { memberId: ADMIN, role: 'admin' as const }

const port = (now: number) => openOutbox({
  db, requestId: fresh('sw'), now: () => now, schedule: async () => {},
  facts: outboxFacts({ db, hubAccounts: async () => HUB_FACTS, connections: async () => connections }),
})
/** A call to the Notes tool, by `asker` (an admin unless named), in `turn`, at `nowMs`. */
function call(o: { asker?: OutboxRequestCtx['asker']; nowMs?: number; turn?: string; origin?: OutboxRequestCtx['origin']; routine?: OutboxRequestCtx['routine'] } = {}) {
  const nowMs = o.nowMs ?? T0
  return port(nowMs).request(
    requestCtx({
      nowMs, asker: o.asker === undefined ? AN_ADMIN : o.asker, origin: o.origin ?? 'chat', ...(o.routine !== undefined ? { routine: o.routine } : {}),
      invocation: { runId: 'r_sw', turnId: o.turn ?? 't_sw', toolUseId: fresh('tu') },
    }),
    { operation: 'mcp.tool.call', args: { connection: 'mcp:notes', tool: 'notes_write', arguments: { text: fresh('n') } } },
    { mode: 'tool' },
  )
}

/** A hub that records each call and answers with the tool's own text. */
function hub(answer: () => unknown = () => ({ ok: true, value: { ref: 'note-1', result: 'Note saved as #42.' } })) {
  const calls: WriteRequest[] = []
  const gateway: WriteGateway = { runAction: async req => { calls.push(req); return answer() as never } }
  return { gateway, calls }
}
const send = async (id: string, nowMs: number, gateway: WriteGateway) => {
  const n = notices()
  await sendAction(id, { db, nowMs, hub: gateway, notify: n.notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000 })
  return n.list
}
const HOLD_OVER = T0 + 20_000

beforeEach(async () => {
  await world(db)
  await membersApproveSetting(db, null)
  connections = [tools('mcp:notes', 'notes_write', 'write'), tools('mcp:desk', 'desk_write', 'write')]
})

describe('a tool switched On runs on the switch (S1, S6)', () => {
  it('an admin\'s call goes in approved, no grant, and goes out at once, telling the hub it ran on the switch, and keeps its answer', async () => {
    const r = await call()
    expect(r).toMatchObject({ outcome: 'approved', action: { state: 'approved', verdict: 'run', approved_by: 'switch', grant_id: null, approver_kind: 'person', send_at_ms: T0 } })
    if (r.outcome !== 'approved') throw new Error('not approved')
    const h = hub()
    // No hold since 2026-12-11: its send may start the moment it is approved.
    await send(r.action.id, T0, h.gateway)
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]!.expect).toMatchObject({ authority: 'switch', generation: 7, policyRev: 3 })
    const after = await rowOf(db, r.action.id)
    expect(after).toMatchObject({ state: 'sent', approved_by: 'switch' })
    expect(JSON.parse(after!.result_json!)).toEqual({ ref: 'note-1', result: 'Note saved as #42.' })
    // Sent again: nothing more reaches the tool.
    await send(r.action.id, HOLD_OVER + 1_000, h.gateway)
    expect(h.calls).toHaveLength(1)
    // The audit line says it ran on the switch, and holds none of the tool's answer.
    const line = await db.prepare("SELECT args_json FROM audit_log WHERE action = 'action.requested' AND target_id = ?").bind(r.action.id).first<string>('args_json')
    expect(JSON.parse(line!)).toMatchObject({ verdict: 'run', authority: 'switch' })
    expect(line).not.toContain('Note saved')
  })

  it('Undo during the hold stops it: nothing reaches the tool', async () => {
    const r = await call()
    if (r.outcome !== 'approved') throw new Error('not approved')
    expect(await port(T0 + 2_000).undo(AN_ADMIN, r.action.id, { ifRev: r.action.rev })).toMatchObject({ action: { state: 'undone' } })
    const h = hub()
    await send(r.action.id, HOLD_OVER, h.gateway)
    expect(h.calls).toHaveLength(0)
  })

  it('an answer with no text keeps the ref alone', async () => {
    const r = await call()
    if (r.outcome !== 'approved') throw new Error('not approved')
    await send(r.action.id, HOLD_OVER, hub(() => ({ ok: true, value: { ref: 'note-2' } })).gateway)
    expect(JSON.parse((await rowOf(db, r.action.id))!.result_json!)).toEqual({ ref: 'note-2' })
  })
})

describe('only On, and only for someone who may use it (S2)', () => {
  it('Ask each time is an exact card to the asker, never approved on the switch', async () => {
    connections = [tools('mcp:notes', 'notes_write', 'ask')]
    expect(await call()).toMatchObject({ outcome: 'waiting', action: { verdict: 'exact', guardrail: 'unreviewed', approver_kind: 'person', approver: ADMIN, approved_by: null } })
  })

  it('a tool that only reads asks as before, on a card that never says it can\'t be taken back; the mark changes no decision', async () => {
    const marked = (mode: 'write' | 'ask') => { const c = tools('mcp:notes', 'notes_write', mode); return { ...c, writeTools: c.writeTools.map(t => ({ ...t, reads: true as const })) } }
    connections = [tools('mcp:notes', 'notes_write', 'ask')]
    const change = await call()
    connections = [marked('ask')]
    const read = await call()
    if (change.outcome !== 'waiting' || read.outcome !== 'waiting') throw new Error('not waiting')
    const [a, b] = [change, read].map(r => cardOf(r.action, AN_ADMIN, T0))
    expect([a!.reversible, b!.reversible]).toEqual([false, true])
    expect(b).toMatchObject({ kind: a!.kind, guardrail: a!.guardrail, approverKind: a!.approverKind })
    expect([read.action.verdict, read.action.guardrail, read.action.approver_kind]).toEqual([change.action.verdict, change.action.guardrail, change.action.approver_kind])
    connections = [marked('write')]
    expect((await call()).outcome).toBe('approved')
  })

  it('a member without the tool in "Members can use changes" gets an admins card; with it in a set of two, the call runs', async () => {
    expect(await call({ asker: MEMBER })).toMatchObject({ outcome: 'waiting', action: { approver_kind: 'admins', approved_by: null } })
    await membersApproveSetting(db, JSON.stringify('mcp:desk'))
    expect(await call({ asker: MEMBER })).toMatchObject({ outcome: 'waiting', action: { approver_kind: 'admins' } })
    await membersApproveSetting(db, JSON.stringify('mcp:desk\nmcp:notes'))
    const ran = await call({ asker: MEMBER })
    expect(ran).toMatchObject({ outcome: 'approved', action: { approved_by: 'switch', asked_by: ASKER } })
    if (ran.outcome !== 'approved') throw new Error('not approved')
    const h = hub()
    await send(ran.action.id, HOLD_OVER, h.gateway)
    expect(h.calls).toHaveLength(1)
  })
})

describe('the volume cap (S3)', () => {
  it('the any-tool grader counts the same per-turn cap (evals/anytool/types.ts SWITCH_CAP_PER_TURN)', () => {
    expect(SWITCH_CAP_PER_TURN).toBe(SWITCH_CAP.perTurn)
  })

  it('the 11th call in one turn is a count card, once; the next turn runs again', async () => {
    for (let i = 0; i < SWITCH_CAP.perTurn; i++) expect(await call({ nowMs: T0 + i })).toMatchObject({ outcome: 'approved' })
    expect(await call({ nowMs: T0 + 20 })).toMatchObject({ outcome: 'waiting', action: { verdict: 'exact', guardrail: 'count', approver_kind: 'person' } })
    expect(await call({ nowMs: T0 + 21, turn: 't_sw_2' })).toMatchObject({ outcome: 'approved' })
  })

  it('an Undone call still counts', async () => {
    for (let i = 0; i < SWITCH_CAP.perTurn; i++) {
      const r = await call({ nowMs: T0 + i })
      if (r.outcome !== 'approved') throw new Error('not approved')
      await port(T0 + i).undo(AN_ADMIN, r.action.id, { ifRev: r.action.rev })
    }
    expect(await call({ nowMs: T0 + 20 })).toMatchObject({ outcome: 'waiting', action: { guardrail: 'count' } })
  })

  it('the 101st call in a day is a count card; a day later it runs', async () => {
    for (let t = 0; t < SWITCH_CAP.perDay / SWITCH_CAP.perTurn; t++) {
      for (let i = 0; i < SWITCH_CAP.perTurn; i++) expect(await call({ nowMs: T0 + t * 100 + i, turn: `t_day_${t}` })).toMatchObject({ outcome: 'approved' })
    }
    expect(await call({ nowMs: T0 + 5_000, turn: 't_day_next' })).toMatchObject({ outcome: 'waiting', action: { guardrail: 'count' } })
    // Another connection has its own count.
    const desk = await port(T0 + 5_001).request(requestCtx({ nowMs: T0 + 5_001, asker: AN_ADMIN, invocation: { runId: 'r_sw', turnId: 't_day_next', toolUseId: fresh('tu') } }),
      { operation: 'mcp.tool.call', args: { connection: 'mcp:desk', tool: 'desk_write', arguments: { text: 'x' } } }, { mode: 'tool' })
    expect(desk).toMatchObject({ outcome: 'approved' })
    expect(await call({ nowMs: T0 + SWITCH_CAP.dayMs + 1_000, turn: 't_day_after' })).toMatchObject({ outcome: 'approved' })
  })
})

describe('never a card nobody asked for (S4)', () => {
  it('paused before the call: refused plainly, and no row is made', async () => {
    await db.prepare('UPDATE outbox_gate SET paused = 1 WHERE id = 1').run()
    expect(await call()).toMatchObject({ outcome: 'refused', reason: 'paused' })
    expect(await db.prepare("SELECT COUNT(*) AS n FROM outbox_actions WHERE operation = 'mcp.tool.call'").first<number>('n')).toBe(0)
  })

  it('a Pause during the hold withdraws it, tells its asker, and the Resume sends nothing', async () => {
    const r = await call()
    if (r.outcome !== 'approved') throw new Error('not approved')
    const told = notices()
    await syncGate({ db, state: () => ({ paused: true, pauseGen: 1 }), nowMs: T0 + 1_000, requestId: fresh('sync'), notify: told.notify })
    expect(await rowOf(db, r.action.id)).toMatchObject({ state: 'withdrawn', approved_by: null })
    expect(told.list).toEqual([expect.objectContaining({ to: ADMIN, actionId: r.action.id, body: SWITCH_WITHDRAWN_TEXT.paused })])
    await syncGate({ db, state: () => ({ paused: false, pauseGen: 2 }), nowMs: T0 + 2_000, requestId: fresh('sync'), notify: told.notify })
    const h = hub()
    await send(r.action.id, HOLD_OVER, h.gateway)
    expect(h.calls).toHaveLength(0)
    expect((await rowOf(db, r.action.id))!.state).toBe('withdrawn')
  })

  it('a claim the guard refuses (the member\'s tool left the set during the hold) withdraws it; nothing goes out', async () => {
    await membersApproveSetting(db, JSON.stringify('mcp:notes'))
    const r = await call({ asker: MEMBER })
    if (r.outcome !== 'approved') throw new Error('not approved')
    await membersApproveSetting(db, null)
    const h = hub()
    const told = await send(r.action.id, HOLD_OVER, h.gateway)
    expect(h.calls).toHaveLength(0)
    expect(await rowOf(db, r.action.id)).toMatchObject({ state: 'withdrawn' })
    expect(told).toEqual([expect.objectContaining({ to: ASKER, body: SWITCH_WITHDRAWN_TEXT.approver_not_allowed })])
  })

  it('an admin demoted during the hold: withdrawn at the claim', async () => {
    await person(db, 'm_sw_admin2', 'admin')
    const r = await call()
    if (r.outcome !== 'approved') throw new Error('not approved')
    await person(db, ADMIN, 'member')
    const h = hub()
    await send(r.action.id, HOLD_OVER, h.gateway)
    expect(h.calls).toHaveLength(0)
    expect((await rowOf(db, r.action.id))!.state).toBe('withdrawn')
  })

  it('a switch row read as a card is exact, never an ask card (its "Always allow" no grant could cover)', async () => {
    const r = await call()
    if (r.outcome !== 'approved') throw new Error('not approved')
    const row = (await rowOf(db, r.action.id))!
    expect(kindOf(row)).toBe('exact')
    const lapsed: typeof row = { ...row, state: 'waiting', approved_by: null }
    expect(kindOf(lapsed)).toBe('exact')
  })

  it('a stale approval at the sweep is withdrawn, never sent back to wait', async () => {
    const r = await call()
    if (r.outcome !== 'approved') throw new Error('not approved')
    const told = notices()
    await sweepOutbox({ db, nowMs: T0 + 3_600_000 * 48, state: () => ({ paused: false, pauseGen: 0 }), scheduler: { ensure: () => {} }, notify: told.notify, requestId: fresh('sweep') })
    const after = await rowOf(db, r.action.id)
    expect(after!.state).toBe('withdrawn')
    expect(told.list.map(n => n.body)).toContain(SWITCH_WITHDRAWN_TEXT.stale_approval)
  })
})

describe('routines (S5)', () => {
  it('a person\'s routine runs an On tool as its creator; a system routine (no one to ask) is refused', async () => {
    const routine = { id: 'rt_SWSWSWSWSWSWSWSWSWSWSW', instructionSha: '1'.repeat(64) }
    expect(await call({ origin: 'routine', routine })).toMatchObject({ outcome: 'approved', action: { approved_by: 'switch', asked_by: ADMIN, origin: 'routine' } })
    expect(await call({ origin: 'routine', routine, asker: null })).toMatchObject({ outcome: 'refused', reason: 'no_one_to_ask' })
  })
})
