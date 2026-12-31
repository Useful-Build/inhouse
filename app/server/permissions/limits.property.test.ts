// Stage 1 M3-L's limits on real D1 (N23, N22's releases; P7's reservations): the reservation, the item releases, the
// ceiling's writer and the outbox's checks at the answer and the claim. Ways it can fail, written down first:
//  L1. parallel reservations take more than the day has left (50 calls against 49 units left give 50), or fewer;
//  L2. a reservation passes a largest-call limit (the grant's or the ceiling's), or `units_max` is applied to a day's
//      total instead of to each call (two calls of `units_max` each refused while the day has room);
//  L3. an item release is counted twice (a repeat of the same item and revision gives units back again), gives back
//      more than its use holds, counts after its whole use was released (units given back twice), or lands on a use
//      that's gone;
//  L4. lowering a ceiling value leaves `lowered_rev` where it was (an old grant keeps covering), raising one moves it,
//      or a change leaves `rev` where it was;
//  L5. a ceiling's largest call lowered while a card waits still lets the answer approve it; lowered during the hold
//      still lets the claim send it (a person's approval or a grant's), or the dispatcher can't name why it stopped;
//  L6. "Always allow" makes a grant without the operation's default largest call, or the list shows another.
import { fc } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { openStores } from '../db/stores.ts'
import { CEILING_LIMIT_DEFAULTS } from './ceiling.ts'
import { runBatch } from '../db/sql.ts'
import { cardsOf } from '../outbox/card.ts'
import { sendAction } from '../outbox/dispatch.ts'
import { grantDefaults } from '../outbox/operations/index.ts'
import { outboxFacts } from '../outbox/facts.ts'
import { ASKER, HUB_FACTS, OTHER, SHOP_GEN, fakeHub, fresh, notices, outbox, requestCtx, rowOf, tagArgs, world } from '../outbox/test-support.ts'
import { itemHub, itemsOf, pass } from '../outbox/batch/test-support.ts'
import { newActionId, reserveUseByKeyWhere, reserveUseWhere } from '../outbox/sql.ts'
import { LAPSE_TEXT } from '../outbox/words.ts'
import { setCeilingStmt } from './ceiling.ts'
import { POLICY_REV } from './policy.ts'
import { account, ceiling, insertGrant, person, resetPermissions, tagKey } from './test-support.ts'
import { operationDayInUseSql, releaseItemSql, releaseUseSql, reserveUseSql } from './uses.ts'
import type { GrantFacts } from './types.ts'

const db = env.DB
const NOW = 1_800_000_000_000
const DAYS = ['2026-11-26', '2026-11-27'] as const
const HOLDER = 'm_limits'

let k = 0
const grantId = () => `pg_lim${Date.now().toString(36)}${++k}`.padEnd(25, 'A').slice(0, 25)
const grantOf = (over: Partial<GrantFacts> = {}): GrantFacts => ({
  id: grantId(), holder: `member:${HOLDER}`, accountId: 'shopify:store', accountGen: SHOP_GEN, operation: 'shopify.order.tag_add',
  scopeKey: `shop=lim-${k}`, perDay: 50, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null, ...over,
})
const exec = (s: { sql: string; params: readonly unknown[] }) => db.prepare(s.sql).bind(...s.params)
const run = (s: { sql: string; params: readonly unknown[] }) => exec(s).run()
const reserve = (g: string, actionId: string, units: number, day: string = DAYS[0]) => reserveUseSql({ actionId, actionRev: 1, grantId: g, day, units, atMs: NOW })

/** The day's units the reservation counts for this grant, read the way a person would add them up. */
async function inUse(g: string, day: string): Promise<number> {
  const uses = (await db.prepare('SELECT action_id, action_rev, units FROM permission_uses WHERE grant_id = ? AND day = ? AND released_at_ms IS NULL')
    .bind(g, day).all<{ action_id: string; action_rev: number; units: number }>()).results
  let n = 0
  for (const u of uses) {
    const back = await db.prepare('SELECT COALESCE(SUM(units), 0) AS n FROM permission_item_releases WHERE action_id = ? AND action_rev = ?')
      .bind(u.action_id, u.action_rev).first<number>('n')
    n += u.units - (back ?? 0)
  }
  return n
}

async function freshGrant(o: { perDay: number; perDayMax: number; unitsMax: number; ceilingUnitsMax: number }): Promise<GrantFacts> {
  await resetPermissions(db)
  await person(db, HOLDER, 'member')
  await account(db, 'shopify:store', SHOP_GEN)
  await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: o.perDayMax, loweredRev: 1, unitsMax: o.ceilingUnitsMax })
  const g = grantOf({ perDay: o.perDay, unitsMax: o.unitsMax })
  await insertGrant(db, g)
  return g
}

describe('the reservation under its limits (L1, L2)', () => {
  it('L1: 50 parallel reservations against 49 units left give exactly 49', async () => {
    const g = await freshGrant({ perDay: 100, perDayMax: 100, unitsMax: 51, ceilingUnitsMax: 51 })
    expect((await run(reserve(g.id, 'ac_lim_first', 51))).meta.changes).toBe(1)
    const results = await Promise.all(Array.from({ length: 50 }, (_, i) => db.batch([exec(reserve(g.id, `ac_lim_par${i}`, 1))])))
    expect(results.reduce((n, r) => n + r[0].meta.changes, 0)).toBe(49)
    expect(await inUse(g.id, DAYS[0])).toBe(100)
  })

  it('L1: any number of parallel calls take exactly what the day has left', async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 20 }), fc.integer({ min: 1, max: 30 }), async (left, calls) => {
      const g = await freshGrant({ perDay: 20, perDayMax: 40, unitsMax: 20, ceilingUnitsMax: 20 })
      if (left < 20) expect((await run(reserve(g.id, 'ac_lim_pre', 20 - left))).meta.changes).toBe(1)
      const results = await Promise.all(Array.from({ length: calls }, (_, i) => db.batch([exec(reserve(g.id, `ac_lim_p${i}`, 1))])))
      expect(results.reduce((n, r) => n + r[0].meta.changes, 0)).toBe(Math.min(left, calls))
      expect(await inUse(g.id, DAYS[0])).toBe(20 - left + Math.min(left, calls))
    }), { numRuns: 25 })
  })

  it('L2: units_max bounds each call, never the day: calls of the largest size each pass while the day has room', async () => {
    const g = await freshGrant({ perDay: 12, perDayMax: 50, unitsMax: 4, ceilingUnitsMax: 5 })
    expect((await run(reserve(g.id, 'ac_lim_big', 5))).meta.changes).toBe(0)
    for (const i of [1, 2, 3]) expect((await run(reserve(g.id, `ac_lim_ok${i}`, 4))).meta.changes, `call ${i}`).toBe(1)
    expect((await run(reserve(g.id, 'ac_lim_day', 1))).meta.changes).toBe(0)
    expect(await inUse(g.id, DAYS[0])).toBe(12)
  })
})

describe('item releases (L3) and the reservation, against a model', () => {
  type Step =
    | { kind: 'reserve'; units: number; day: 0 | 1 }
    | { kind: 'item'; pick: number; n: number; units: number }
    | { kind: 'release'; pick: number }
    /** The last item release again, exactly (a retried task, a replayed move). */
    | { kind: 'again' }
  const stepArb: fc.Arbitrary<Step> = fc.oneof(
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('reserve' as const), units: fc.integer({ min: 1, max: 6 }), day: fc.constantFrom(0 as const, 1 as const) }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('item' as const), pick: fc.nat(), n: fc.integer({ min: 1, max: 3 }), units: fc.integer({ min: 1, max: 3 }) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('release' as const), pick: fc.nat() }) },
    { weight: 2, arbitrary: fc.constant({ kind: 'again' as const }) },
  )

  it('every reservation fits exactly when the model says, and each item is given back at most once', async () => {
    let fits = 0
    let misses = 0
    let repeats = 0
    await fc.assert(fc.asyncProperty(
      fc.record({ perDay: fc.integer({ min: 1, max: 12 }), perDayMax: fc.integer({ min: 1, max: 12 }), unitsMax: fc.integer({ min: 1, max: 6 }), ceilingUnitsMax: fc.integer({ min: 1, max: 6 }) }),
      fc.array(stepArb, { maxLength: 16 }),
      async (limits, steps) => {
        const g = await freshGrant(limits)
        const dayMax = Math.min(limits.perDay, limits.perDayMax)
        type Use = { id: string; units: number; day: string; live: boolean; back: Map<number, number> }
        const model: Use[] = []
        let last: { u: Use; n: number; units: number } | null = null
        const used = (day: string) => model.filter(u => u.live && u.day === day).reduce((n, u) => n + u.units - [...u.back.values()].reduce((a, b) => a + b, 0), 0)
        for (const [i, s] of steps.entries()) {
          if (s.kind === 'reserve') {
            const day = DAYS[s.day]
            const want = s.units <= limits.unitsMax && s.units <= limits.ceilingUnitsMax && used(day) + s.units <= dayMax
            const id = `ac_lim_m${i}`
            expect((await run(reserve(g.id, id, s.units, day))).meta.changes, `reserve ${s.units} on ${day}`).toBe(want ? 1 : 0)
            if (want) { model.push({ id, units: s.units, day, live: true, back: new Map() }); fits++ } else misses++
          } else if ((s.kind === 'item' && model.length > 0) || (s.kind === 'again' && last)) {
            const picked: { u: Use; n: number; units: number } = s.kind === 'item' ? { u: model[s.pick % model.length], n: s.n, units: s.units } : last!
            const { u, n, units } = picked
            last = { u, n, units }
            const given = [...u.back.values()].reduce((a, b) => a + b, 0)
            const want = u.live && !u.back.has(n) && given + units <= u.units
            if (u.back.has(n)) repeats++
            const r = await run(releaseItemSql({ actionId: u.id, actionRev: 1, n, units, reason: 'failed', atMs: NOW }))
            expect(r.meta.changes, `item ${n} of ${u.id}`).toBe(want ? 1 : 0)
            if (want) u.back.set(n, units)
          } else if (s.kind === 'release' && model.length > 0) {
            const u = model[s.pick % model.length]
            await run(releaseUseSql({ actionId: u.id, actionRev: 1, reason: 'failed', atMs: NOW }))
            u.live = false
          }
          for (const day of DAYS) {
            const n = await inUse(g.id, day)
            expect(n).toBe(used(day))
            expect(n).toBeLessThanOrEqual(dayMax)
            expect(n).toBeGreaterThanOrEqual(0)
          }
        }
        const dup = await db.prepare('SELECT COUNT(*) AS n FROM (SELECT 1 FROM permission_item_releases GROUP BY action_id, action_rev, n HAVING COUNT(*) > 1)').first<number>('n')
        expect(dup).toBe(0)
      },
    ), {
      // 60 random runs, plus one fixed case that draws each counted answer (a fit, a miss and a repeated item release)
      // so the tally below never rests on the draw: 60 random runs can miss a repeat (issue #511). Examples count
      // toward numRuns in fast-check, hence 61.
      numRuns: 61,
      examples: [[
        { perDay: 2, perDayMax: 2, unitsMax: 2, ceilingUnitsMax: 2 },
        [
          { kind: 'reserve', units: 2, day: 0 },
          { kind: 'reserve', units: 1, day: 0 },
          { kind: 'item', pick: 0, n: 1, units: 1 },
          { kind: 'again' },
        ],
      ]],
    })
    // Both answers and repeated item releases were drawn: a property that only ever fits proves nothing.
    expect(fits).toBeGreaterThan(0)
    expect(misses).toBeGreaterThan(0)
    expect(repeats).toBeGreaterThan(0)
  })

  it('a released item frees its units for the day; a later release of the whole use frees only the rest', async () => {
    const g = await freshGrant({ perDay: 10, perDayMax: 10, unitsMax: 10, ceilingUnitsMax: 10 })
    expect((await run(reserve(g.id, 'ac_lim_batch', 10))).meta.changes).toBe(1)
    expect((await run(reserve(g.id, 'ac_lim_none', 1))).meta.changes).toBe(0)
    for (let i = 0; i < 3; i++) await run(releaseItemSql({ actionId: 'ac_lim_batch', actionRev: 1, n: 4, units: 3, reason: 'moved', atMs: NOW }))
    expect(await inUse(g.id, DAYS[0])).toBe(7)
    expect((await run(reserve(g.id, 'ac_lim_after', 3))).meta.changes).toBe(1)
    expect((await run(reserve(g.id, 'ac_lim_over', 1))).meta.changes).toBe(0)
    await run(releaseUseSql({ actionId: 'ac_lim_batch', actionRev: 1, reason: 'failed', atMs: NOW }))
    expect(await inUse(g.id, DAYS[0])).toBe(3)
    // Once the use is released, its items give nothing back again.
    expect((await run(releaseItemSql({ actionId: 'ac_lim_batch', actionRev: 1, n: 5, units: 1, reason: 'withdrawn', atMs: NOW }))).meta.changes).toBe(0)
    // No use, no release; another revision's use is another use.
    expect((await run(releaseItemSql({ actionId: 'ac_lim_ghost', actionRev: 1, n: 1, units: 1, reason: 'failed', atMs: NOW }))).meta.changes).toBe(0)
    expect((await run(releaseItemSql({ actionId: 'ac_lim_after', actionRev: 2, n: 1, units: 1, reason: 'failed', atMs: NOW }))).meta.changes).toBe(0)
  })

  it('a release only under the caller\'s own condition', async () => {
    const g = await freshGrant({ perDay: 10, perDayMax: 10, unitsMax: 10, ceilingUnitsMax: 10 })
    await run(reserve(g.id, 'ac_lim_cond', 4))
    expect((await run(releaseItemSql({ actionId: 'ac_lim_cond', actionRev: 1, n: 1, units: 1, reason: 'failed', atMs: NOW }, { sql: 'SELECT 1 WHERE 0', params: [] }))).meta.changes).toBe(0)
    expect((await run(releaseItemSql({ actionId: 'ac_lim_cond', actionRev: 1, n: 1, units: 1, reason: 'failed', atMs: NOW }, { sql: 'SELECT 1 WHERE ? = 1', params: [1] }))).meta.changes).toBe(1)
  })
})

describe('the ceiling\'s writer (L4)', () => {
  const valuesArb = fc.record({
    enabled: fc.boolean(), perDayMax: fc.integer({ min: 1, max: 4 }), unitsMax: fc.integer({ min: 1, max: 4 }),
    bulkThreshold: fc.integer({ min: 1, max: 5 }), batchMax: fc.integer({ min: 1, max: 4 }),
  })
  type Values = typeof valuesArb extends fc.Arbitrary<infer V> ? V : never
  const lowered = (a: Values, b: Values) => (a.enabled && !b.enabled) || b.perDayMax < a.perDayMax || b.unitsMax < a.unitsMax
    || b.bulkThreshold < a.bulkThreshold || b.batchMax < a.batchMax

  it('raises lowered_rev exactly when a value is lowered, and rev on every change', async () => {
    let raised = 0
    let kept = 0
    await fc.assert(fc.asyncProperty(fc.array(valuesArb, { minLength: 1, maxLength: 8 }), async seq => {
      await resetPermissions(db)
      let want = { lowered: 1, rev: 1 }
      for (const [i, v] of seq.entries()) {
        await runBatch(db, [setCeilingStmt({ operation: 'slack.channel.post', ...v, actorId: 'm_system', nowMs: NOW + i })])
        if (i > 0) {
          const down = lowered(seq[i - 1], v)
          want = { lowered: want.lowered + (down ? 1 : 0), rev: want.rev + 1 }
          if (down) raised++
          else kept++
        }
        const row = await db.prepare("SELECT * FROM permission_ceiling WHERE operation = 'slack.channel.post'").first<Record<string, number>>()
        expect(row).toMatchObject({
          enabled: v.enabled ? 1 : 0, per_day_max: v.perDayMax, units_max: v.unitsMax, bulk_threshold: v.bulkThreshold, batch_max: v.batchMax,
          lowered_rev: want.lowered, rev: want.rev, updated_at_ms: NOW + i,
        })
      }
    }), { numRuns: 60 })
    expect(raised).toBeGreaterThan(0)
    expect(kept).toBeGreaterThan(0)
  })

  it('left out, the limits are 0760\'s defaults; out of range, it throws', async () => {
    await resetPermissions(db)
    await runBatch(db, [setCeilingStmt({ operation: 'slack.channel.post', enabled: true, perDayMax: 5, actorId: 'm_system', nowMs: NOW })])
    expect(await db.prepare("SELECT units_max, bulk_threshold, batch_max FROM permission_ceiling WHERE operation = 'slack.channel.post'").first())
      .toEqual({ units_max: 1, bulk_threshold: 5, batch_max: 500 })
    const base = { operation: 'slack.channel.post' as const, enabled: true, perDayMax: 5, actorId: 'm_system', nowMs: NOW }
    for (const bad of [{ unitsMax: 0 }, { unitsMax: 1.5 }, { bulkThreshold: 6 }, { bulkThreshold: 0 }, { batchMax: 501 }, { perDayMax: 0 }]) {
      expect(() => setCeilingStmt({ ...base, ...bad }), JSON.stringify(bad)).toThrow()
    }
  })
})

describe('the outbox at the answer and the claim (L5, L6)', () => {
  const T0 = NOW

  /** A tag card waiting on the asker, its units as given (a widened call, M3-S1), written directly. */
  async function waitingCard(units: number): Promise<string> {
    const id = newActionId()
    await db.prepare(
      `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation,
         policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms)
       VALUES (?, 1, 'waiting', 'ask', 'chat', 'tool', ?, ?, 'c_limits', 'shopify:store', ?, 'shopify.order.tag_add', ?, '{"shop":"store-a"}',
         'shop=store-a', ?, ?, 1, ?, '{"title":"Tag","lines":[],"label":"Shopify","nudge":false}', ?, ?, ?)`,
    ).bind(id, ASKER, ASKER, SHOP_GEN, POLICY_REV, JSON.stringify(tagArgs(1)), fresh('h'), units, T0 + 86_400_000, T0, T0).run()
    return id
  }
  const send = async (id: string, nowMs: number) => {
    const hub = fakeHub(db, () => 'ok')
    const outcome = await sendAction(id, { db, nowMs, hub: hub.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000 })
    return { outcome, calls: hub.calls }
  }
  const setLimit = (unitsMax: number) => ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax })

  beforeEach(async () => {
    await world(db)
  })

  it('L5: a ceiling lowered while the card waits refuses the approval (over_limit), not the No', async () => {
    const offered = async (id: string) => (await cardsOf(db, [(await rowOf(db, id))!], { memberId: ASKER, role: 'member' }, T0))[0]!
    await setLimit(3)
    const id = await waitingCard(3)
    expect((await offered(id)).can).toMatchObject({ allowOnce: true, alwaysAllow: true, deny: true })
    await setLimit(2)
    expect(await offered(id)).toMatchObject({ lapsed: LAPSE_TEXT.over_limit, can: { allowOnce: false, alwaysAllow: false, deny: true } })
    const ob = outbox(db, () => T0)
    expect(await ob.answer({ memberId: ASKER, role: 'member' }, id, { choice: 'once', ifRev: 1 })).toEqual({ refused: { code: 'conflict', reason: 'over_limit' } })
    expect((await rowOf(db, id))?.state).toBe('waiting')
    await setLimit(3)
    expect((await offered(id)).can.allowOnce).toBe(true)
    const ok = await ob.answer({ memberId: ASKER, role: 'member' }, id, { choice: 'once', ifRev: 1 })
    expect('action' in ok && ok.action.state).toBe('approved')
    const id2 = await waitingCard(3)
    await setLimit(2)
    const no = await ob.answer({ memberId: ASKER, role: 'member' }, id2, { choice: 'deny', ifRev: 1 })
    expect('action' in no && no.action.state).toBe('denied')
  })

  it('L5: a ceiling lowered during the hold stops the claim of a person\'s approval: no hub call, back to waiting as over_limit', async () => {
    await setLimit(3)
    const id = await waitingCard(3)
    const answered = await outbox(db, () => T0).answer({ memberId: ASKER, role: 'member' }, id, { choice: 'once', ifRev: 1 })
    expect('action' in answered && answered.action.state).toBe('approved')
    await setLimit(2)
    const { outcome, calls } = await send(id, T0 + 60_000)
    expect(outcome).toEqual({ kind: 'not_claimed' })
    expect(calls).toHaveLength(0)
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', lapsed_reason: 'over_limit', approved_by: null })
  })

  it('L5: a ceiling lowered during the hold stops a grant-backed claim and gives its use back', async () => {
    await setLimit(3)
    const g = grantOf({ holder: `member:${ASKER}`, scopeKey: 'shop=store-a', unitsMax: 3 })
    await insertGrant(db, g)
    const id = await waitingCard(3)
    // As a `run` leaves it: approved under the grant at revision 1, its use reserved (store.ts's run path).
    await run(reserveUseSql({ actionId: id, actionRev: 1, grantId: g.id, day: DAYS[0], units: 3, atMs: T0 }))
    await db.prepare(`UPDATE outbox_actions SET state = 'approved', verdict = 'run', grant_id = ?, approved_by = ?, approved_rev = 1, approved_at_ms = ?,
        approved_epoch = 1, send_at_ms = ? WHERE id = ?`).bind(g.id, `grant:${g.id}`, T0, T0 + 10_000, id).run()
    // Lowering it raises `lowered_rev` too (the writer), so set it as the screen would.
    await runBatch(db, [setCeilingStmt({ operation: 'shopify.order.tag_add', enabled: true, perDayMax: 50, unitsMax: 2, actorId: 'm_system', nowMs: T0 })])
    const { outcome, calls } = await send(id, T0 + 60_000)
    expect(outcome).toEqual({ kind: 'not_claimed' })
    expect(calls).toHaveLength(0)
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', lapsed_reason: 'over_limit', grant_id: null })
    expect(await db.prepare('SELECT released_at_ms, release_reason FROM permission_uses WHERE id = ?').bind(`${id}#1`).first()).toEqual({ released_at_ms: T0 + 60_000, release_reason: 'lapsed' })
  })

  it('L5: within the limit, the same approval is claimed and sent once', async () => {
    await setLimit(3)
    const id = await waitingCard(3)
    await outbox(db, () => T0).answer({ memberId: ASKER, role: 'member' }, id, { choice: 'once', ifRev: 1 })
    const { outcome, calls } = await send(id, T0 + 60_000)
    expect(outcome.kind).toBe('sent')
    expect(calls).toHaveLength(1)
  })

  it('L5: the request\'s facts carry the ceiling\'s and the grant\'s limits as stored', async () => {
    await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 40, loweredRev: 3, unitsMax: 7, bulkThreshold: 2, batchMax: 120, rev: 4 })
    const g = grantOf({ holder: `member:${ASKER}`, scopeKey: 'shop=store-a', perDay: 9, unitsMax: 6, ceilingRev: 3 })
    await insertGrant(db, g)
    const ctx = requestCtx({ nowMs: T0 })
    const f = await outboxFacts({ db, hubAccounts: async () => HUB_FACTS }).decideFacts(
      { operation: 'shopify.order.tag_add', args: tagArgs(1), accountId: 'shopify:store', accountGen: SHOP_GEN, scope: { shop: 'store-a' }, scopeKey: 'shop=store-a',
        records: 1, units: 1, effects: { money: false, customer: false, destructive: false, access: false, unreviewed: false }, memberMay: true, payloadHash: '0'.repeat(64), policyRev: POLICY_REV },
      ctx,
    )
    expect(f.ceiling['shopify.order.tag_add']).toEqual({ enabled: true, perDayMax: 40, loweredRev: 3, unitsMax: 7, bulkThreshold: 2, batchMax: 120, rev: 4 })
    expect(f.grants.find(x => x.id === g.id)).toMatchObject({ perDay: 9, unitsMax: 6, ceilingRev: 3 })
  })

  it('L6: "Always allow" makes a grant with the operation\'s defaults, and the list shows its limits', async () => {
    const ob = outbox(db, () => T0)
    const asked = await ob.request(requestCtx({ nowMs: T0 }), { operation: 'shopify.order.tag_add', args: tagArgs(42) }, { mode: 'tool' })
    expect(asked.outcome).toBe('waiting')
    if (asked.outcome !== 'waiting') return
    const answered = await ob.answer({ memberId: ASKER, role: 'member' }, asked.action.id, { choice: 'always', ifRev: asked.action.rev })
    expect('action' in answered && answered.action.grant_id).toMatch(/^pg_/)
    const defaults = grantDefaults('shopify.order.tag_add')
    expect(await db.prepare('SELECT per_day, units_max FROM permission_grants WHERE holder = ?').bind(`member:${ASKER}`).first())
      .toEqual({ per_day: defaults.perDay, units_max: defaults.unitsMax })
    const [p] = await openStores(env).permissions.list({ memberId: ASKER, role: 'member' })
    // The list's largest call is never above the ceiling's (the test ceiling keeps 0760's default of 1).
    expect(p.limits).toEqual({ perDay: defaults.perDay, unitsMax: Math.min(defaults.unitsMax, CEILING_LIMIT_DEFAULTS.unitsMax), unitsLabel: 'orders', effectivePerDay: Math.min(defaults.perDay, 50) })
  })
})

// The ceiling's daily maximum is the brand's, per operation, over every grant (audit L2: ten grants used
// to get ten times the number). Ways it can fail, written down first:
//  B1. grants on one operation together take more than the ceiling's `per_day_max` in a day, or one grant passes its
//      own `per_day` while the brand's day has room;
//  B2. another operation's units, or another day's, count against this one (the day boundary);
//  B3. reservations in one batch, or in parallel, together take more than the brand's day has left;
//  B4. a released use or a released batch item still counts; a revoked grant's unreleased use stops counting (revoking
//      would free the day);
//  B5. a person's exact approval counts, or is refused, because grants spent the brand's day; or a request a grant
//      would run past the brand's day runs instead of becoming an exact card.
describe('the brand\'s daily count per operation (A5-L2: B1 to B5)', () => {
  const OP_A = 'shopify.order.tag_add' as const
  const OP_B = 'shopify.order.tag_remove' as const
  const holders = ['m_lim_b0', 'm_lim_b1', 'm_lim_b2', 'm_lim_b3', 'm_lim_b4']

  /** Fresh tables: the two operations' ceilings and these grants, each held by its own member. */
  async function brandWorld(o: { perDayMaxA: number; perDayMaxB: number; grants: { op: typeof OP_A | typeof OP_B; perDay: number }[] }): Promise<GrantFacts[]> {
    await resetPermissions(db)
    await account(db, 'shopify:store', SHOP_GEN)
    await ceiling(db, OP_A, { enabled: true, perDayMax: o.perDayMaxA, loweredRev: 1, unitsMax: 12 })
    await ceiling(db, OP_B, { enabled: true, perDayMax: o.perDayMaxB, loweredRev: 1, unitsMax: 12 })
    const out: GrantFacts[] = []
    for (const [i, spec] of o.grants.entries()) {
      await person(db, holders[i]!, 'member')
      const g = grantOf({ holder: `member:${holders[i]}`, operation: spec.op, perDay: spec.perDay, unitsMax: 12 })
      await insertGrant(db, g)
      out.push(g)
    }
    return out
  }

  /** The day's units the brand has in use for an operation, added up from the rows the way a person would. */
  async function opInUse(op: string, day: string): Promise<number> {
    const ids = (await db.prepare('SELECT id FROM permission_grants WHERE operation = ?').bind(op).all<{ id: string }>()).results
    let n = 0
    for (const { id } of ids) n += await inUse(id, day)
    return n
  }

  it('B1, B2, B4: every reservation fits exactly when both counts have room, across grants, operations, days and revokes', async () => {
    const tally = { fits: 0, brandOnly: 0, grantOnly: 0, revoked: 0 }
    type Step =
      | { kind: 'reserve'; pick: number; units: number; day: 0 | 1 }
      | { kind: 'item'; pick: number; n: number; units: number }
      | { kind: 'release'; pick: number }
      | { kind: 'revoke'; pick: number }
    const stepArb: fc.Arbitrary<Step> = fc.oneof(
      { weight: 6, arbitrary: fc.record({ kind: fc.constant('reserve' as const), pick: fc.nat(), units: fc.integer({ min: 1, max: 5 }), day: fc.constantFrom(0 as const, 1 as const) }) },
      { weight: 2, arbitrary: fc.record({ kind: fc.constant('item' as const), pick: fc.nat(), n: fc.integer({ min: 1, max: 3 }), units: fc.integer({ min: 1, max: 3 }) }) },
      { weight: 1, arbitrary: fc.record({ kind: fc.constant('release' as const), pick: fc.nat() }) },
      { weight: 1, arbitrary: fc.record({ kind: fc.constant('revoke' as const), pick: fc.nat() }) },
    )
    const worldArb = fc.record({
      perDayMaxA: fc.integer({ min: 1, max: 12 }),
      perDayMaxB: fc.integer({ min: 1, max: 12 }),
      perDays: fc.array(fc.integer({ min: 1, max: 10 }), { minLength: 2, maxLength: 4 }),
    })
    await fc.assert(fc.asyncProperty(worldArb, fc.array(stepArb, { maxLength: 20 }), async (w, steps) => {
      // Every grant on operation A but the last, which is on B: A's grants share A's day; B's units never count there.
      const specs = w.perDays.map((perDay, i) => ({ op: i === w.perDays.length - 1 ? OP_B : OP_A, perDay }))
      const grants = await brandWorld({ perDayMaxA: w.perDayMaxA, perDayMaxB: w.perDayMaxB, grants: specs })
      const max = { [OP_A]: w.perDayMaxA, [OP_B]: w.perDayMaxB } as Record<string, number>
      const revoked = new Set<number>()
      type Use = { id: string; g: number; units: number; day: string; live: boolean; back: Map<number, number> }
      const model: Use[] = []
      const left = (u: Use) => u.units - [...u.back.values()].reduce((a, b) => a + b, 0)
      const grantUsed = (g: number, day: string) => model.filter(u => u.live && u.g === g && u.day === day).reduce((n, u) => n + left(u), 0)
      const opUsed = (op: string, day: string) => model.filter(u => u.live && specs[u.g]!.op === op && u.day === day).reduce((n, u) => n + left(u), 0)
      for (const [i, s] of steps.entries()) {
        if (s.kind === 'reserve') {
          const g = s.pick % grants.length
          const day = DAYS[s.day]
          const grantRoom = grantUsed(g, day) + s.units <= specs[g]!.perDay
          const brandRoom = opUsed(specs[g]!.op, day) + s.units <= max[specs[g]!.op]!
          const want = !revoked.has(g) && grantRoom && brandRoom
          const id = `ac_lim_b${i}`
          expect((await run(reserve(grants[g]!.id, id, s.units, day))).meta.changes, `reserve ${s.units} on grant ${g} (${specs[g]!.op}) on ${day}`).toBe(want ? 1 : 0)
          if (want) { model.push({ id, g, units: s.units, day, live: true, back: new Map() }); tally.fits++ }
          else if (revoked.has(g)) tally.revoked++
          else if (grantRoom) tally.brandOnly++
          else if (brandRoom) tally.grantOnly++
        } else if (s.kind === 'item' && model.length > 0) {
          const u = model[s.pick % model.length]!
          const want = u.live && !u.back.has(s.n) && left(u) - s.units >= 0
          const r = await run(releaseItemSql({ actionId: u.id, actionRev: 1, n: s.n, units: s.units, reason: 'failed', atMs: NOW }))
          expect(r.meta.changes, `item ${s.n} of ${u.id}`).toBe(want ? 1 : 0)
          if (want) u.back.set(s.n, s.units)
        } else if (s.kind === 'release' && model.length > 0) {
          const u = model[s.pick % model.length]!
          await run(releaseUseSql({ actionId: u.id, actionRev: 1, reason: 'failed', atMs: NOW }))
          u.live = false
        } else if (s.kind === 'revoke') {
          // Revoked straight in the row: its uses stay as they are (units that went out stay counted).
          const g = s.pick % grants.length
          await db.prepare('UPDATE permission_grants SET revoked_at_ms = ? WHERE id = ?').bind(NOW, grants[g]!.id).run()
          revoked.add(g)
        }
        for (const day of DAYS) {
          for (const op of [OP_A, OP_B]) {
            const n = await opInUse(op, day)
            expect(n, `${op} on ${day}`).toBe(opUsed(op, day))
            // The test-fakes hook's `room` reads the brand's day through the reservation's own sum.
            expect(await exec(operationDayInUseSql(op, day)).first<number>('n'), `${op} on ${day}, the exported sum`).toBe(n)
            expect(n).toBeLessThanOrEqual(max[op]!)
          }
          for (const [g, spec] of specs.entries()) expect(await inUse(grants[g]!.id, day)).toBeLessThanOrEqual(spec.perDay)
        }
      }
    }), {
      numRuns: 62,
      // Fixed cases that draw each answer, so the tally never rests on the draw: two grants of 5 under a brand day of 6
      // (the second refused by the brand alone, then fits on the next day); a grant of 2 under a brand day of 12 (refused
      // by its own count alone); a revoked grant whose use still counts.
      examples: [
        [{ perDayMaxA: 6, perDayMaxB: 12, perDays: [5, 5, 3] }, [
          { kind: 'reserve', pick: 0, units: 5, day: 0 }, { kind: 'reserve', pick: 1, units: 2, day: 0 }, { kind: 'reserve', pick: 1, units: 1, day: 0 },
          { kind: 'reserve', pick: 1, units: 2, day: 1 }, { kind: 'reserve', pick: 2, units: 3, day: 0 },
        ]],
        [{ perDayMaxA: 12, perDayMaxB: 12, perDays: [2, 2] }, [{ kind: 'reserve', pick: 0, units: 2, day: 0 }, { kind: 'reserve', pick: 0, units: 1, day: 0 }]],
        [{ perDayMaxA: 4, perDayMaxB: 4, perDays: [4, 4, 4] }, [
          { kind: 'reserve', pick: 0, units: 4, day: 0 }, { kind: 'revoke', pick: 0 }, { kind: 'reserve', pick: 0, units: 1, day: 0 },
          { kind: 'reserve', pick: 1, units: 1, day: 0 }, { kind: 'item', pick: 0, n: 1, units: 1 }, { kind: 'reserve', pick: 1, units: 1, day: 0 },
        ]],
      ],
    })
    // Each answer was drawn: a property that only ever fits, or never meets the brand's count, proves nothing.
    expect(tally.fits).toBeGreaterThan(0)
    expect(tally.brandOnly).toBeGreaterThan(0)
    expect(tally.grantOnly).toBeGreaterThan(0)
    expect(tally.revoked).toBeGreaterThan(0)
  })

  it('B3: reservations across grants in one batch take exactly what the brand\'s day has left', async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 10 }), fc.integer({ min: 1, max: 16 }), fc.integer({ min: 2, max: 4 }), async (left, calls, n) => {
      const grants = await brandWorld({ perDayMaxA: 10, perDayMaxB: 10, grants: Array.from({ length: n }, () => ({ op: OP_A, perDay: 20 })) })
      if (left < 10) expect((await run(reserve(grants[0]!.id, 'ac_lim_bpre', 10 - left))).meta.changes).toBe(1)
      const results = await db.batch(Array.from({ length: calls }, (_, i) => exec(reserve(grants[i % n]!.id, `ac_lim_bb${i}`, 1))))
      expect(results.reduce((k, r) => k + r.meta.changes, 0)).toBe(Math.min(left, calls))
      expect(await opInUse(OP_A, DAYS[0])).toBe(10 - left + Math.min(left, calls))
    }), { numRuns: 25 })
  })

  it('B3: parallel reservations across grants take exactly what the brand\'s day has left', async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 10 }), fc.integer({ min: 1, max: 20 }), async (left, calls) => {
      const grants = await brandWorld({ perDayMaxA: 10, perDayMaxB: 10, grants: Array.from({ length: 4 }, () => ({ op: OP_A, perDay: 20 })) })
      if (left < 10) expect((await run(reserve(grants[3]!.id, 'ac_lim_ppre', 10 - left))).meta.changes).toBe(1)
      const results = await Promise.all(Array.from({ length: calls }, (_, i) => db.batch([exec(reserve(grants[i % 4]!.id, `ac_lim_pp${i}`, 1))])))
      expect(results.reduce((k, r) => k + r[0]!.meta.changes, 0)).toBe(Math.min(left, calls))
      expect(await opInUse(OP_A, DAYS[0])).toBe(10 - left + Math.min(left, calls))
    }), { numRuns: 25 })
  })

  it('B1: the outbox\'s guarded forms (by id and by key) keep both counts, and their own condition', async () => {
    const [a, b] = await brandWorld({ perDayMaxA: 6, perDayMaxB: 6, grants: [{ op: OP_A, perDay: 5 }, { op: OP_A, perDay: 5 }] })
    const yes = { sql: 'SELECT 1 WHERE ? = 1', params: [1] }
    const no = { sql: 'SELECT 1 WHERE ? = 1', params: [0] }
    const r = (actionId: string, units: number) => ({ actionId, actionRev: 1, day: DAYS[0], units, atMs: NOW })
    const keyOf = (g: GrantFacts) => ({ holder: g.holder, accountId: g.accountId, operation: g.operation, scopeKey: g.scopeKey, routineId: g.routine?.id ?? null, instructionSha: g.routine?.instructionSha ?? null })
    expect((await run(reserveUseWhere({ ...r('ac_lim_w1', 5), grantId: a!.id }, no))).meta.changes).toBe(0)
    expect((await run(reserveUseWhere({ ...r('ac_lim_w1', 5), grantId: a!.id }, yes))).meta.changes).toBe(1)
    expect((await run(reserveUseWhere({ ...r('ac_lim_w2', 2), grantId: b!.id }, yes))).meta.changes).toBe(0)
    expect((await run(reserveUseByKeyWhere(keyOf(b!), r('ac_lim_w3', 2), yes))).meta.changes).toBe(0)
    expect((await run(reserveUseByKeyWhere(keyOf(b!), r('ac_lim_w3', 1), yes))).meta.changes).toBe(1)
    expect(await opInUse(OP_A, DAYS[0])).toBe(6)
  })

  describe('B5, through the outbox', () => {
    const T0 = NOW
    const HOLD = 10_000
    const tagGrant = async (memberId: string) => {
      const g = grantOf({ holder: `member:${memberId}`, scopeKey: await tagKey(), perDay: 50, unitsMax: 1 })
      await insertGrant(db, g)
      return g
    }
    const ask = (memberId: string, order: number) => outbox(db, () => T0).request(
      requestCtx({ nowMs: T0, asker: { memberId, role: 'member' }, chatId: `c_lim_${memberId}` }), { operation: OP_A, args: tagArgs(order) }, { mode: 'tool' })
    const uses = async () => (await db.prepare('SELECT COUNT(*) AS n FROM permission_uses').first<number>('n')) ?? 0

    beforeEach(async () => {
      // A brand day of 1 tag a day; two members each with an "Always allow" of 50.
      await world(db, { perDayMax: 1 })
    })

    it('a second member\'s grant can\'t run once the brand\'s day is spent: an exact card, which they approve and which sends, with no use', async () => {
      const mine = await tagGrant(ASKER)
      const theirs = await tagGrant(OTHER)
      const first = await ask(ASKER, 1)
      expect(first).toMatchObject({ outcome: 'approved', action: { verdict: 'run', grant_id: mine.id } })
      const second = await ask(OTHER, 2)
      expect(second).toMatchObject({ outcome: 'collected', action: { kind: 'batch', state: 'waiting', verdict: 'exact', guardrail: 'count', grant_id: null } })
      if (second.outcome !== 'collected') return
      expect(await uses()).toBe(1)
      const answered = await outbox(db, () => T0).answer({ memberId: OTHER, role: 'member' }, second.action.id, { choice: 'approve', ifRev: second.action.rev, upTo: 1, totals: { records: 1, units: 1 } })
      expect('action' in answered && answered.action).toMatchObject({ state: 'approved', grant_id: null, approved_by: OTHER })
      const hub = itemHub(db, () => 'ok')
      await pass(db, second.action.id, { nowMs: T0 + HOLD + 1, hub: hub.gateway })
      expect(hub.calls.map(c => c.violation)).toEqual([null])
      expect(await itemsOf(db, second.action.id)).toEqual([expect.objectContaining({ n: 1, state: 'sent' })])
      // The person's approval took nothing from the day and held no use: still one, the first member's.
      expect(await uses()).toBe(1)
      expect(await inUse(theirs.id, DAYS[0])).toBe(0)
    })

    it('a person\'s Allow once sends after the grants spent the brand\'s day, and takes no unit', async () => {
      await tagGrant(ASKER)
      expect(await ask(ASKER, 1)).toMatchObject({ outcome: 'approved', action: { verdict: 'run' } })
      const card = await ask(OTHER, 3)
      expect(card).toMatchObject({ outcome: 'waiting', action: { verdict: 'ask' } })
      if (card.outcome !== 'waiting') return
      const answered = await outbox(db, () => T0).answer({ memberId: OTHER, role: 'member' }, card.action.id, { choice: 'once', ifRev: card.action.rev })
      expect('action' in answered && answered.action.state).toBe('approved')
      const hub = fakeHub(db, () => 'ok')
      const outcome = await sendAction(card.action.id, { db, nowMs: T0 + HOLD + 1, hub: hub.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000 })
      expect(outcome.kind).toBe('sent')
      expect(hub.calls).toHaveLength(1)
      expect(await uses()).toBe(1)
    })
  })
})

// Stage 2 A4 (review round 1): per-tag grants multiply the grants one person can hold on an operation, so the brand's
// daily count is what keeps them under the ceiling. One holder, two tag grants of 50 a day each
// (VIP and rush), a ceiling of 60: together they take 60, and the use that would pass it is refused, whichever grant asks.
describe('per-tag grants share the brand\'s day (A4 on A5-L2)', () => {
  it('one holder\'s two tag grants of 50 under a ceiling of 60: the 61st unit is refused on either grant', async () => {
    await resetPermissions(db)
    await account(db, 'shopify:store', SHOP_GEN)
    await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 60, loweredRev: 1, unitsMax: 50 })
    await person(db, ASKER, 'member')
    const vip = grantOf({ id: 'pg_a4VIPAAAAAAAAAAAAAAAAA', holder: `member:${ASKER}`, scopeKey: await tagKey(['vip']), perDay: 50, unitsMax: 50 })
    const rush = grantOf({ id: 'pg_a4RUSHAAAAAAAAAAAAAAAA', holder: `member:${ASKER}`, scopeKey: await tagKey(['rush']), perDay: 50, unitsMax: 50 })
    await insertGrant(db, vip)
    await insertGrant(db, rush)
    expect((await run(reserve(vip.id, 'ac_a4_vip_1', 40))).meta.changes).toBe(1)
    expect((await run(reserve(rush.id, 'ac_a4_rush_1', 20))).meta.changes).toBe(1)
    // The brand's day is spent at 60, though each grant has room of its own (10 and 30).
    expect((await run(reserve(rush.id, 'ac_a4_rush_2', 1))).meta.changes).toBe(0)
    expect((await run(reserve(vip.id, 'ac_a4_vip_2', 1))).meta.changes).toBe(0)
    expect(await exec(operationDayInUseSql('shopify.order.tag_add', DAYS[0])).first<number>('n')).toBe(60)
    // Another day has its own 60.
    expect((await run(reserve(rush.id, 'ac_a4_rush_3', 1, DAYS[1]))).meta.changes).toBe(1)
  })
})
