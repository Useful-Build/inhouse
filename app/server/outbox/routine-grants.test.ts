// Stage 2 S-41 ("Always allow for this routine") through the outbox, the claim and the routine's own writes, on real D1.
// Ways it can fail, written down first:
//  1. a routine's card doesn't offer it, or offers it without saying what it covers (the routine only, the daily limit,
//     that a new instruction ends it); a card that must stay exact (more records than the bulk threshold) offers it;
//  2. "Always allow for this routine" makes no grant, a grant for no routine (one a chat would then use), or none for
//     the instruction the card was made under; a card made under an instruction since changed still makes one;
//  3. the next call of the same routine doesn't run under it, or a chat's or another routine's call does;
//  4. a routine write that changes the instruction, or deletes the routine, leaves the grant live, writes no line, or a
//     write that leaves the instruction alone ends it; a run approved under it still sends after the instruction changed;
//  5. the Permissions list doesn't name the routine, or can't remove its grant.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { lastLineId, linesSince } from '../db/test-support.ts'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import { callAction } from '../egress/actions.ts'
import { instructionShaOf, permissionStore } from '../permissions/grants.ts'
import { ceiling, routineRow, routineRun } from '../permissions/test-support.ts'
import { deleteRoutine, updateRoutine } from '../routines/store.ts'
import { cardOf, kindOf } from './card.ts'
import { sendAction } from './dispatch.ts'
import { ASKER, HUB_FACTS, fakeHub, fresh, notices, outbox, requestCtx, rowOf, tagArgs, world } from './test-support.ts'
import type { OutboxRequestCtx } from './types.ts'

const db = env.DB
const T0 = 1_800_000_000_000
let now = T0
const clock = () => now
const ASKER_ACTOR = { memberId: ASKER, role: 'member' as const }
const RT = 'rt_permRoutineAAAAAAAAAAA'
const OTHER_RT = 'rt_permRoutineBBBBBBBBBBB'
const INSTRUCTION = 'Every morning tag yesterday\'s orders over $500 vip.'

let sha = ''
beforeEach(async () => {
  now = T0
  await world(db)
  await routineRow(db, { id: RT, creatorId: ASKER, instruction: INSTRUCTION, name: 'Tag big orders' })
  await routineRow(db, { id: OTHER_RT, creatorId: ASKER, instruction: INSTRUCTION, name: 'Another routine' })
  sha = await instructionShaOf(INSTRUCTION)
})

const fromRoutine = (routine: OutboxRequestCtx['routine'] = { id: RT, instructionSha: sha }): Partial<OutboxRequestCtx> =>
  ({ origin: 'routine', routine, chatId: `c_rt_${routine?.id ?? 'none'}` })
const ask = (order: number, o: Partial<OutboxRequestCtx> = fromRoutine(), orders = 1) =>
  outbox(db, clock).request(requestCtx({ nowMs: now, ...o }), {
    operation: 'shopify.order.tag_add',
    args: orders === 1 ? tagArgs(order) : { orderIds: Array.from({ length: orders }, (_, i) => `gid://shopify/Order/${order + i}`), tags: ['vip'] },
  }, { mode: 'tool' })
const card = async (order: number, o?: Partial<OutboxRequestCtx>) => {
  const r = await ask(order, o)
  if (r.outcome !== 'waiting') throw new Error(`expected a card, got ${r.outcome}`)
  return r.action
}
const liveGrants = async () =>
  (await db.prepare('SELECT id, routine_id, instruction_sha, revoked_at_ms, revoke_reason FROM permission_grants ORDER BY granted_at_ms, id').all<Record<string, unknown>>()).results
const always = async (id: string) => {
  const r = await outbox(db, clock).answer(ASKER_ACTOR, id, { choice: 'always', ifRev: 1 })
  if (!('action' in r)) throw new Error(`answer refused: ${r.refused.code}`)
  return r.action
}
const at = () => ({ actorId: ASKER, requestId: fresh('req'), nowMs: now })

describe('the routine\'s card (failure 1)', () => {
  it('offers Always allow for this routine, with what it covers, the daily limit and when it ends', async () => {
    const a = await card(1)
    expect(a).toMatchObject({ origin: 'routine', verdict: 'ask', routine_id: RT, instruction_sha: sha })
    const c = cardOf(a, ASKER_ACTOR, now, undefined, new Map([['shopify.order.tag_add', { enabled: true, perDayMax: 50, unitsMax: 1 }]]))
    expect(c).toMatchObject({ kind: 'ask', alwaysForRoutine: true, nudgeAlways: false, can: { allowOnce: true, alwaysAllow: true, approve: false } })
    expect(c.alwaysCovers).toBe('tagging orders “vip”, up to 50 a day, 1 order at a time, in this routine only. Other tags still ask. It ends if the routine’s instruction changes.')
  })

  it('stays exact (no Always allow) past the bulk threshold, and when the call carries no routine', async () => {
    await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 10 })
    const bulk = await ask(10, fromRoutine(), 6)
    expect(bulk).toMatchObject({ outcome: 'waiting', action: { verdict: 'exact', guardrail: 'bulk', routine_id: RT } })
    if (bulk.outcome !== 'waiting') return
    expect(kindOf(bulk.action)).toBe('exact')
    const none = await card(2, fromRoutine(null))
    expect(none.routine_id).toBeNull()
    expect(cardOf(none, ASKER_ACTOR, now)).toMatchObject({ kind: 'exact', can: { alwaysAllow: false, approve: true } })
    expect(await outbox(db, clock).answer(ASKER_ACTOR, none.id, { choice: 'always', ifRev: 1 })).toEqual({ refused: { code: 'invalid' } })
  })

  // One door: a routine's ask sits in the routine principal's run chat, which no person opens, so its card names no chat,
  // not even to its asker; a chat's card names the asker's own chat to the asker only.
  it('names no chat, even to its asker; a chat\'s card names the asker\'s chat', async () => {
    const fromIt = await card(3)
    expect(fromIt.chat_id).toBe(`c_rt_${RT}`)
    expect(cardOf(fromIt, ASKER_ACTOR, now).chatId).toBeNull()
    const fromChat = await card(4, { origin: 'chat', chatId: 'c_rt_chat' })
    expect(cardOf(fromChat, ASKER_ACTOR, now).chatId).toBe('c_rt_chat')
    expect(cardOf(fromChat, { memberId: 'm_someone_else', role: 'admin' }, now).chatId).toBeNull()
  })
})

describe('the same change from a later run', () => {
  const run = async (chatId: string, routineId = RT) => {
    await routineRun(db, { routineId, chatId, creatorId: ASKER })
    return { ...fromRoutine({ id: routineId, instructionSha: sha }), chatId }
  }

  it('is the card the first run left waiting, not a second one; another routine and a chat ask for themselves', async () => {
    const first = await card(1, await run('rc_monday'))
    expect(await ask(1, await run('rc_tuesday'))).toMatchObject({ outcome: 'waiting', existing: true, action: { id: first.id } })
    // A run whose routine changed since it started names none, and is still that routine's.
    expect(await ask(1, { ...(await run('rc_wednesday')), routine: null })).toMatchObject({ outcome: 'waiting', existing: true, action: { id: first.id } })
    expect(await ask(1, await run('rc_other', OTHER_RT))).toMatchObject({ outcome: 'waiting', existing: false })
    expect(await ask(1, { origin: 'chat', chatId: 'c_rt_chat' })).toMatchObject({ outcome: 'waiting', existing: false })
    await outbox(db, clock).answer(ASKER_ACTOR, first.id, { choice: 'deny', ifRev: 1 })
    expect(await ask(1, await run('rc_thursday'))).toMatchObject({ outcome: 'waiting', existing: false })
  })

  it('never runs under the routine’s permission while the first run’s card still waits', async () => {
    const waiting = await card(1, await run('rc_monday'))
    const other = await card(2, await run('rc_monday'))
    await always(other.id)
    expect(await ask(1, await run('rc_tuesday'))).toMatchObject({ outcome: 'waiting', existing: true, action: { id: waiting.id } })
    expect((await ask(3, await run('rc_tuesday'))).outcome).toBe('approved')
  })

  it('finds a change waiting as an item on the first run’s shared card', async () => {
    const monday = await run('rc_monday')
    const c = await outbox(db, clock).request(requestCtx({ nowMs: now, ...monday }), { operation: 'shopify.order.tag_add', args: tagArgs(9) }, { mode: 'tool', collect: true, script: true })
    if (c.outcome !== 'collected') throw new Error(c.outcome)
    expect(await ask(9, await run('rc_tuesday'))).toMatchObject({ outcome: 'collected', existing: true, action: { id: c.action.id }, item: { n: 1 } })
  })

  it('tells the later run’s agent that the first run’s card still waits', async () => {
    const callFrom = async (chatId: string) => {
      const { chatId: chat } = await run(chatId), turnId = fresh('t_rt')
      const rpc = new FakeBrandAgentRpc()
      rpc.admitActionAnswer = { toolUseId: fresh('toolu'), turnId, runId: 'r_rt', chatId: chat, ownerId: 'm_system', jobId: null, replay: false }
      rpc.hubAccountsAnswer = [...HUB_FACTS]
      const r = await callAction({
        turnId, runId: 'r_rt', chatId: chat, memberId: 'm_system', sessionId: '00000000-0000-4000-8000-0000000000e5', model: 'claude-sonnet-5-6',
        sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000,
      }, 'shopify_order_tag_add', tagArgs(1), { db, rpc, now: clock, requestId: () => fresh('req'), log: () => {}, sleep: async () => {} })
      return { id: (r.structuredContent as Record<string, unknown>).approval_id as string, text: r.content[0]!.text }
    }
    const first = await callFrom('rc_monday'), again = await callFrom('rc_tuesday')
    expect(await rowOf(db, again.id)).toMatchObject({ state: 'waiting', chat_id: 'rc_monday' })
    expect(first.text).toContain("You'll get the result when there is one.")
    // The result goes to the run that made the card, so the later one isn't promised it.
    expect(again).toEqual({ id: first.id, text: `Waiting for the person's OK. It's in Approvals. (approval_id: ${first.id})` })
  })
})

describe('the grant (failures 2 and 3)', () => {
  it('is made for that routine and instruction; its next call runs, a chat\'s and another routine\'s still ask', async () => {
    const a = await card(1)
    const mark = await lastLineId(db)
    const answered = await always(a.id)
    const [g] = await liveGrants()
    expect(g).toMatchObject({ routine_id: RT, instruction_sha: sha, revoked_at_ms: null })
    expect(answered).toMatchObject({ state: 'approved', grant_id: g!.id })
    const granted = (await linesSince(db, mark)).find(l => l.action === 'permission.granted')!
    expect(JSON.parse(granted.args_json)).toMatchObject({ permissionId: g!.id, routineId: RT })
    // The same routine's next call runs under it, and is claimed and sent after the hold.
    const next = await ask(2)
    expect(next).toMatchObject({ outcome: 'approved', action: { grant_id: g!.id, routine_id: RT } })
    now += 10_000
    const hub = fakeHub(db, () => 'ok')
    await sendAction(next.outcome === 'approved' ? next.action.id : '', { db, nowMs: now, hub: hub.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 5 })
    expect(hub.calls).toHaveLength(1)
    expect((await rowOf(db, next.outcome === 'approved' ? next.action.id : ''))?.state).toBe('sent')
    // A chat's call and another routine's on the same scope still ask.
    expect(await ask(3, { origin: 'chat', chatId: 'c_rt_chat' })).toMatchObject({ outcome: 'waiting', action: { verdict: 'ask', routine_id: null } })
    expect(await ask(4, fromRoutine({ id: OTHER_RT, instructionSha: sha }))).toMatchObject({ outcome: 'waiting', action: { verdict: 'ask', routine_id: OTHER_RT } })
  })

  it('a card made under an instruction since changed makes none: the answer stands as Allow once, and says so', async () => {
    const a = await card(1)
    await routineRow(db, { id: RT, creatorId: ASKER, instruction: 'Tag every order vip.' })
    const r = await outbox(db, clock).answer(ASKER_ACTOR, a.id, { choice: 'always', ifRev: 1 })
    expect(r).toMatchObject({ action: { state: 'approved', grant_id: null }, routineChanged: true })
    expect(await liveGrants()).toEqual([])
  })

  it('a grant made answers without routineChanged', async () => {
    const r = await outbox(db, clock).answer(ASKER_ACTOR, (await card(1)).id, { choice: 'always', ifRev: 1 })
    expect('action' in r && r.routineChanged).toBeFalsy()
    expect('action' in r && r.action.grant_id).toBeTruthy()
  })

  it('an instruction changed between the read and the batch, with a grant for the new one, never lends that grant (review 1, M1)', async () => {
    // Card ac_1 waits under I1. "Always allow for this routine" reads I1; before its batch runs, the routine is changed
    // to I2, runs, and its creator answers Always allow there (grant pg_2 for I2). ac_1's answer must reserve nothing from
    // pg_2: it stands as Allow once (the person's own approval), and is claimed and sent.
    const a = await card(1)
    const I2 = 'Tag every order vip.'
    const sha2 = await instructionShaOf(I2)
    let pg2 = ''
    let raced = false
    const racing = new Proxy(db, {
      get(t, k) {
        if (k === 'batch') {
          return async (s: D1PreparedStatement[]) => {
            if (!raced) {
              raced = true
              const rev = (await db.prepare('SELECT rev FROM routines WHERE id = ?').bind(RT).first<{ rev: number }>())!.rev
              expect('ok' in await updateRoutine(db, RT, rev, { instruction: I2 }, at())).toBe(true)
              const b = await card(5, fromRoutine({ id: RT, instructionSha: sha2 }))
              pg2 = (await always(b.id)).grant_id!
            }
            return t.batch(s)
          }
        }
        const v = Reflect.get(t, k) as unknown
        return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v
      },
    })
    const r = await outbox(racing, clock).answer(ASKER_ACTOR, a.id, { choice: 'always', ifRev: 1 })
    expect(raced).toBe(true)
    expect(pg2).toMatch(/^pg_/)
    expect(r).toMatchObject({ action: { state: 'approved', grant_id: null }, routineChanged: true })
    const uses = (await db.prepare('SELECT grant_id FROM permission_uses WHERE id LIKE ?').bind(`%${a.id}%`).all()).results
    expect(uses).toEqual([])
    expect((await liveGrants()).filter(g => g.revoked_at_ms === null)).toEqual([expect.objectContaining({ id: pg2, instruction_sha: sha2 })])
    now += 10_000
    const hub = fakeHub(db, () => 'ok')
    await sendAction(a.id, { db, nowMs: now, hub: hub.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 5 })
    expect(hub.calls).toHaveLength(1)
    expect((await rowOf(db, a.id))?.state).toBe('sent')
  })
})

describe('approval_request from a routine (review 1, L4)', () => {
  it('never nudges toward Always allow, even under its grant after three Allow onces', async () => {
    for (const order of [1, 2, 3]) {
      const r = await outbox(db, clock).answer(ASKER_ACTOR, (await card(order)).id, { choice: 'once', ifRev: 1 })
      expect('action' in r).toBe(true)
    }
    await always((await card(4)).id)
    const asked = await outbox(db, clock).request(requestCtx({ nowMs: now, ...fromRoutine() }), { operation: 'shopify.order.tag_add', args: tagArgs(5) }, { mode: 'ask_only' })
    expect(asked).toMatchObject({ outcome: 'waiting', action: { verdict: 'ask', routine_id: RT } })
    if (asked.outcome !== 'waiting') return
    expect(JSON.parse(asked.action.card_json)).toMatchObject({ nudge: false })
  })
})

describe('the routine\'s own writes end it (failure 4)', () => {
  const made = async () => {
    await always((await card(1)).id)
    const routine = await db.prepare('SELECT rev FROM routines WHERE id = ?').bind(RT).first<{ rev: number }>()
    return routine!.rev
  }

  it('a new instruction revokes it in the same write, with its line; the next call asks; a schedule change leaves it', async () => {
    let rev = await made()
    const sched = await updateRoutine(db, RT, rev, { hour: 7 }, at())
    expect(sched).toMatchObject({ grantsEnded: 0 })
    expect((await liveGrants())[0]).toMatchObject({ revoked_at_ms: null })
    rev += 1
    // A run approved under it, still in its hold when the instruction changes, never sends.
    const held = await ask(2)
    expect(held.outcome).toBe('approved')
    const mark = await lastLineId(db)
    const changed = await updateRoutine(db, RT, rev, { instruction: 'Tag every order vip.' }, at())
    expect(changed).toMatchObject({ grantsEnded: 1 })
    expect((await liveGrants())[0]).toMatchObject({ revoke_reason: 'routine_changed', revoked_at_ms: now })
    const lines = await linesSince(db, mark)
    expect(lines.filter(l => l.action === 'permission.revoked').map(l => JSON.parse(l.args_json).reason)).toEqual(['routine_changed'])
    now += 10_000
    const hub = fakeHub(db, () => 'ok')
    if (held.outcome !== 'approved') return
    expect(await sendAction(held.action.id, { db, nowMs: now, hub: hub.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 5 }))
      .toEqual({ kind: 'not_claimed' })
    expect(hub.calls).toEqual([])
    // Its next call, under the new instruction, asks again (and so would one still carrying the old digest).
    const newSha = await instructionShaOf('Tag every order vip.')
    expect(await ask(3, fromRoutine({ id: RT, instructionSha: newSha }))).toMatchObject({ outcome: 'waiting', action: { verdict: 'ask' } })
    expect(await ask(4)).toMatchObject({ outcome: 'waiting', action: { verdict: 'ask' } })
  })

  it('deleting the routine revokes it', async () => {
    const rev = await made()
    expect('ok' in await deleteRoutine(db, RT, rev, at())).toBe(true)
    expect((await liveGrants())[0]).toMatchObject({ revoke_reason: 'routine_deleted' })
  })
})

describe('the Permissions list (failure 5)', () => {
  it('names the routine, and its holder removes it', async () => {
    await always((await card(1)).id)
    const store = permissionStore({ db })
    const [p] = await store.list(ASKER_ACTOR)
    expect(p).toMatchObject({ routine: { id: RT, name: 'Tag big orders' }, holder: { kind: 'member', memberId: ASKER }, can: { remove: true } })
    const removed = await store.remove({ id: p!.id, ifRev: p!.rev }, ASKER_ACTOR, at())
    expect(removed).toEqual({ ok: [] })
  })
})
