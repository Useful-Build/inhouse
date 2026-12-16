// The one check before a model call under any mix of parallel calls (admit-model.ts, `ADMIT_ONE_CALL`): two turns of the
// brand each ask loose (byte-bound) and counted calls side by side, close them whole or cut, other turns spend under the
// cap between a call's room read and its extend, and time passes, on the ledger fake in cap mode, with storage down
// for a moment (an extend that fails once and is sent again later). Ways it can go wrong: the holds admitted pass the
// room the ledger gave (the brand's cap, or a turn's own hold, past it by more than the price of the turn's one refused
// ride); a loose call is held past its turn's room, waits for money, or fences its turn; a `count` answer leaves money
// held; a confirmed call is freed at zero while it runs. And for loose calls that ride (granted beside their extend,
// gate.ts): a ride whose extend never goes to the ledger; a refused ride left running; two rides of a turn out at once;
// a turn that rides again after a refusal; a turn's first call that its start hold covers asking the ledger anything.
// (The quarter rule itself: admit-model.test.ts.)
import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { StoreUnavailableError } from '../../db/sql.ts'
import type { SendTurnResult } from '../../../shared/contract/runs.ts'
import { runs } from '../../../shared/testing/prop-runs.ts'
import { admitModel } from './admit-model.ts'
import { REACH_FRESH_MS } from './gate.ts'
import type { ModelAdmitAnswer, ModelCallUsage, Refusal } from './ports.ts'
import { SEC, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import { hashOf, partsOf } from '../../testing/brand-agent/admit-parts.ts'

const SONNET = 'claude-sonnet-5-5'
const CAP = 10_000_000
const ok = (r: SendTurnResult | Refusal): SendTurnResult => {
  if ('refused' in r) throw new Error(`refused ${JSON.stringify(r.refused)}`)
  return r
}
const U = (micro: number): ModelCallUsage => ({ inputTokens: 100, outputTokens: 50, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0, micro })

type Op =
  | { op: 'ask'; turn: 0 | 1; loose: boolean; worst: number; together: boolean; race: number | null }
  | { op: 'close'; i: number; frac: number; cut: boolean }
  | { op: 'tick' }
  | { op: 'outside'; frac: number }
  | { op: 'blip' }
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ op: fc.constant('ask' as const), turn: fc.constantFrom(0 as const, 1 as const), loose: fc.boolean(), worst: fc.integer({ min: 1, max: 60 }).map(n => n * 50_000), together: fc.boolean(), race: fc.option(fc.double({ min: 0, max: 1, noNaN: true })) }) },
  { weight: 4, arbitrary: fc.record({ op: fc.constant('close' as const), i: fc.nat(40), frac: fc.double({ min: 0, max: 1, noNaN: true }), cut: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('tick' as const) }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant('outside' as const), frac: fc.double({ min: 0, max: 1, noNaN: true }) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('blip' as const) }) },
)

interface Asked { id: string; turn: string; loose: boolean; worst: number; v?: ModelAdmitAnswer }

test.prop([fc.integer({ min: 0, max: 9_000_000 }), fc.array(opArb, { minLength: 1, maxLength: 40 })], { numRuns: runs('default') })(
  'any mix of parallel loose and counted calls: the admitted holds never pass the room; the loose bound never waits, refuses or fences',
  (spent, ops) => inAgent(async h => {
    h.usage.capMicro = CAP
    h.usage.spent = spent
    h.usage.ceilings = { [SONNET]: 14_680_000 }
    h.usage.unitMicro = 50_000
    h.pool.statusAnswer = { state: 'live', containerGone: false }
    const turns: string[] = []
    for (const [chat, key] of [['c1', 'key-prop01'], ['c2', 'key-prop02']] as const) {
      const r = await h.submit(chat, key)
      // A cap that can't take a start hold refuses the turn at submit or start: nothing to admit, nothing to check.
      if ('refused' in r) return
      turns.push(ok(r).turnId)
    }
    await settle()
    const live = turns.filter(t => h.turn(t).state === 'live')
    if (live.length === 0) return
    /** Each closed call's price from this script: whole at its usage, cut at the larger of its worst case and usage, freed at 0. */
    const price = new Map<string, number>()
    const asked: Asked[] = []

    // The cap: every hold the ledger granted and everything spent fit under it, at every ledger call and after each step.
    // The one way past it is a settle (a fenced turn's) booking a tally over the turn's hold. Each such settle is checked
    // where it's made: only a turn with a refused ride may, by at most that ride's price, as its tally passes its hold
    // by no more (the turn's check below), and a turn has one refused ride at most. So the brand passes its cap by what
    // those settles booked over, at most one call per turn.
    // A turn: its closed calls at their price and its open calls at their worst case fit its hold, past it only by the
    // price of its one refused ride (a call cut there, or one that ended while its extend was out); the calls whose
    // extend is still out (deciding, or riding) aren't held yet. At most one ride of a turn is out at once.
    type Row = { call_id: string; state: string; worst_micro: number; ride: string | null }
    const priceOf = (r: Row) => (r.state === 'freed' ? 0 : price.get(r.call_id) ?? r.worst_micro)
    /** What each settle booked past its turn's hold (only a turn with a refused ride may: checked as it settles). */
    const over = new Map<string, number>()
    const check = () => {
      expect(h.usage.spent + h.usage.monthReserved, 'spent + held vs the cap and the settles past their hold').toBeLessThanOrEqual(CAP + [...over.values()].reduce((s, v) => s + v, 0))
      for (const t of live) {
        if (h.usage.final.has(t)) continue
        const rows = h.sql.exec<Row>('SELECT call_id, state, worst_micro, ride FROM model_calls WHERE turn_id = ?', t).toArray()
        let sum = 0
        for (const r of rows) {
          if (r.state === 'deciding' || r.ride === 'out') continue
          if (['granted', 'inflight'].includes(r.state)) sum += r.worst_micro
          else if (['done', 'cut'].includes(r.state)) sum += priceOf(r)
        }
        const refused = rows.filter(r => r.ride === 'refused')
        expect(refused.length, `turn ${t}: refused rides`).toBeLessThanOrEqual(1)
        expect(rows.filter(r => r.ride === 'out').length, `turn ${t}: rides out at once`).toBeLessThanOrEqual(1)
        const over = refused.reduce((s, r) => s + priceOf(r), 0)
        expect(sum, `turn ${t}: tally + open worst vs its hold and its refused ride`).toBeLessThanOrEqual(h.usage.holds.get(t)! + over)
      }
    }
    /** Storage down for the next extend: it fails (sent again from the turn's task later). */
    let blip = false
    /** A check that failed inside a ledger call (the gate would take its throw for the ledger's): thrown after the step. */
    let broken: unknown = null
    for (const m of ['extend', 'close'] as const) {
      const real = h.usage[m].bind(h.usage) as (...a: unknown[]) => Promise<unknown>
      ;(h.usage as unknown as Record<string, unknown>)[m] = async (...a: unknown[]) => {
        try {
          check()
        } catch (e) {
          broken ??= e
          throw e
        }
        if (m === 'extend' && blip) {
          blip = false
          h.usage.calls.push({ method: m, args: a })
          throw new StoreUnavailableError('usage ledger', new Error('D1 down'))
        }
        return real(...a)
      }
    }
    const settleReal = h.usage.settle.bind(h.usage)
    h.usage.settle = async (turnId, micro, ...rest) => {
      const past = h.usage.final.has(turnId) ? 0 : micro - (h.usage.holds.get(turnId) ?? 0)
      if (past > 0) {
        try {
          const refused = h.sql.exec<Row>("SELECT call_id, state, worst_micro, ride FROM model_calls WHERE turn_id = ? AND ride = 'refused'", turnId).toArray()
          expect(refused.length, `turn ${turnId} settled past its hold with no refused ride`).toBe(1)
          expect(past, `turn ${turnId} settled past its hold by more than its refused ride`).toBeLessThanOrEqual(priceOf(refused[0]!))
        } catch (e) {
          broken ??= e
          throw e
        }
        over.set(turnId, past)
      }
      return settleReal(turnId, micro, ...rest)
    }
    const ledgerAsks = () => h.usage.calls.filter(c => c.method === 'headroom' || c.method === 'extend').length

    /** Another of the brand's turns spends `frac` of what's free under the cap (it stays under: the ledger let it). */
    const spendOutside = (frac: number) => { h.usage.spent += Math.floor((CAP - h.usage.spent - h.usage.monthReserved) * frac) }
    for (const o of ops) {
      if (o.op === 'ask') {
        const turn = live[o.turn % live.length]!
        const a: Asked = { id: `c${asked.length + 1}`, turn, loose: o.loose, worst: o.worst }
        // The turn's first call, loose, alone, inside its start hold and a quarter of the room its reserve told: it rides
        // the start hold, granted with no ledger call.
        const kept = h.sql.exec<{ r: number | null; at: number | null }>('SELECT ledger_reach_micro AS r, ledger_reach_at_ms AS at FROM turns WHERE turn_id = ?', turn).one()
        const reach = kept.at !== null && h.clock.now - kept.at <= REACH_FRESH_MS ? kept.r : null
        const firstInside = o.loose && o.worst <= 250_000 && reach !== null && o.worst * 4 <= reach
          && asked.every(b => b.turn !== turn) && asked.every(b => b.v !== undefined)
        const asksBefore = ledgerAsks()
        asked.push(a)
        const worst = { model: SONNET, inputTokens: 1000, maxTokens: 32_000, modifiers: {}, micro: o.worst }
        void admitModel(partsOf(h), {
          tokenHash: hashOf(h, turn), callId: a.id, model: SONNET, searches: false,
          call: o.loose ? { kind: 'bytes', worst } : { kind: 'counted', worst, clamp: null },
        }).then(v => { a.v = v })
        if (firstInside) {
          await settle()
          expect(a.v, 'a first call inside its start hold').toEqual({ granted: true, grant: expect.objectContaining({ turnId: turn }), worst: expect.objectContaining({ micro: o.worst }) })
          expect(ledgerAsks(), 'ledger calls for a first call inside its start hold').toBe(asksBefore)
        }
        // Another of the brand's turns spends part of what's free under the cap after this call read its room, before its extend.
        if (o.race !== null) spendOutside(o.race)
        // Asked together with the next step: both read the room and race for it before either is answered.
        if (o.together) continue
      } else if (o.op === 'close') {
        const running = asked.filter(a => a.v !== undefined && 'granted' in a.v && !price.has(a.id))
        const a = running[o.i % Math.max(running.length, 1)]
        if (a === undefined) continue
        const usage = Math.floor(a.worst * o.frac)
        const state = h.sql.exec<{ state: string }>('SELECT state FROM model_calls WHERE turn_id = ? AND call_id = ?', a.turn, a.id).one().state
        // Its price is known before the release: a ledger call the release lets run checks the turn with it.
        if (state === 'inflight') price.set(a.id, o.cut ? a.worst : usage)
        const answer = await h.core.releaseModelCall(a.turn, a.id, { usage: U(usage), cut: o.cut })
        if (state === 'inflight') expect(answer).toEqual({ ok: true })
      } else if (o.op === 'outside') {
        spendOutside(o.frac)
      } else if (o.op === 'blip') {
        blip = true
      } else {
        // Past a lease: a confirmed call not renewed is cut at its worst case (the egress renews; here nobody does).
        const rows = h.sql.exec<{ call_id: string }>("SELECT call_id FROM model_calls WHERE state = 'inflight'").toArray()
        await h.tick(61 * SEC)
        for (const r of rows) if (!price.has(r.call_id)) price.set(r.call_id, asked.find(a => a.id === r.call_id)!.worst)
      }
      await settle()
      if (broken !== null) throw broken
      check()
      for (const a of asked) {
        if (a.v === undefined) continue
        if ('granted' in a.v) {
          // Confirmed in the one call: never left `granted` to be freed at zero while it runs.
          const state = h.sql.exec<{ state: string }>('SELECT state FROM model_calls WHERE turn_id = ? AND call_id = ?', a.turn, a.id).one().state
          expect(state).not.toBe('granted')
        } else if (!price.has(a.id)) price.set(a.id, 0)
        // The loose bound is never refused for money: a refused extend on it answers `count` and holds nothing.
        if (a.loose) expect(a.v).not.toHaveProperty('refused')
        if ('count' in a.v) {
          const r = h.sql.exec<{ state: string; micro: number }>('SELECT state, micro FROM model_calls WHERE turn_id = ? AND call_id = ?', a.turn, a.id).toArray()[0]
          if (r !== undefined) expect(r).toEqual({ state: 'freed', micro: 0 })
        }
      }
      // Rides: each one's extend went to the ledger (a call that rides is still checked); a refused one runs no more; a
      // turn rides no more after its refusal.
      for (const t of live) {
        const rides = h.sql.exec<{ call_id: string; state: string; ride: string }>('SELECT call_id, state, ride FROM model_calls WHERE turn_id = ? AND ride IS NOT NULL ORDER BY n', t).toArray()
        for (const r of rides) {
          expect(h.usage.calls.some(c => c.method === 'extend' && c.args[0] === t && c.args[1] === r.call_id), `ride ${r.call_id}: its extend asked`).toBe(true)
          if (r.ride === 'refused') expect(['cut', 'freed', 'done'], `refused ride ${r.call_id} still running`).toContain(r.state)
        }
        const firstRefused = rides.findIndex(r => r.ride === 'refused')
        if (firstRefused >= 0) expect(rides.slice(firstRefused + 1), `turn ${t} rode after a refusal`).toEqual([])
      }
      // A loose call never waits for money; a turn is fenced for money only by a counted call's refusal.
      for (const a of asked) {
        if (!a.loose) continue
        const r = h.sql.exec<{ money_wait: number }>('SELECT money_wait FROM model_calls WHERE turn_id = ? AND call_id = ?', a.turn, a.id).toArray()[0]
        if (r !== undefined) expect(r.money_wait).toBe(0)
      }
      for (const t of live) {
        const f = h.turn(t)
        if (f.fenced === 1 && ['cap_reached', 'turn_budget', 'budget_busy'].includes(f.failure ?? '')) {
          expect(asked.some(a => a.turn === t && !a.loose && a.v !== undefined && 'refused' in a.v), `turn ${t} fenced ${f.failure} with no counted refusal`).toBe(true)
        }
      }
    }
  }),
)
