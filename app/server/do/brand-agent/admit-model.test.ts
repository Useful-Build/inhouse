// The one check before a model call (admit-model.ts, `ADMIT_ONE_CALL`) on the real gate and the ledger fake. Ways it can
// go wrong, written down first:
//  1. the token, the turn's model or its web search switch isn't checked, or is checked after money is held;
//  2. a byte-bound (loose) worst case waits for money, is clamped, refused or fences the turn, instead of being counted;
//  3. a loose worst case over a quarter of the turn's room is held anyway, or one the room can't be read for;
//  4. the grant isn't confirmed in the same call (an unconfirmed grant would be freed at 0 while the call runs), or an
//     answer lost on the way is never booked;
//  5. a counted call loses today's clamp to the room or its refusal and fence at the cap;
//  6. a cut on the loose byte bound is booked under its usage, or a counted cut is priced on anything but its worst case;
//  7. a reset with a loose call still deciding fences the turn when its extend is refused, or an older table lacks the flag;
//  8. a loose call that rides (granted beside its extend) reads the room or waits for the ledger when its hold already
//     covers it; one that needs more waits for its extend before it's granted; a refused ride isn't cut, is cut when it
//     never ran, or fences the turn; a turn runs two rides at once, or rides again after one was refused; a ride runs on
//     while storage is down, or renews its own lease with no money held; a reach trusted long after other turns spent the
//     room, or kept from a read taken while the turn's own write was out.
import { describe, expect, it } from 'vitest'
import { admitModel } from './admit-model.ts'
import { createAgentTables } from './schema.ts'
import type { LeaseAnswer, ModelAdmitAnswer, ModelAdmitCall, ModelCallUsage, ModelCallWorst } from './ports.ts'
import { StoreUnavailableError } from '../../db/sql.ts'
import { LEDGER_RETRY_MS, REACH_FRESH_MS } from './gate.ts'
import { SEC, ev, inAgent, settle, ok, deferred } from '../../testing/brand-agent/core-harness.ts'
import { hashOf, partsOf } from '../../testing/brand-agent/admit-parts.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'

const SONNET = 'claude-sonnet-5-6'
const W = (micro: number, maxTokens = 32_000): ModelCallWorst => ({ model: SONNET, inputTokens: 1000, maxTokens, modifiers: {}, micro })
const U = (micro: number): ModelCallUsage => ({ inputTokens: 100, outputTokens: 50, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0, micro })


async function liveTurn(h: Harness, chat = 'c1', key = 'key-one01'): Promise<string> {
  const a = ok(await h.submit(chat, key))
  await settle()
  expect(h.turn(a.turnId).state).toBe('live')
  return a.turnId
}

/** One check, as the egress asks it; the answer read once it came (undefined while it waits). */
const ask = (h: Harness, turnId: string, callId: string, call: ModelAdmitCall, o: { model?: string; searches?: boolean } = {}) => {
  const r: { v?: ModelAdmitAnswer } = {}
  void admitModel(partsOf(h), { tokenHash: hashOf(h, turnId), callId, model: o.model ?? SONNET, searches: o.searches ?? false, call }).then(v => { r.v = v })
  return r
}
const row = (h: Harness, turnId: string, callId: string) =>
  h.sql.exec<{ state: string; loose: number; lease_until_ms: number | null }>('SELECT state, loose, lease_until_ms FROM model_calls WHERE turn_id = ? AND call_id = ?', turnId, callId).toArray()[0]
const ledgerOps = (h: Harness) => h.usage.calls.filter(c => c.method !== 'reserve').map(c => c.method)

/**
 * A turn whose ride was refused once (gate.ts): its loose calls are decided with their extend answered first, as every
 * loose call was before rides, so a refused extend answers `count`. A closed row at 0, so the tally doesn't move.
 */
const ridesRefused = (h: Harness, turnId: string) => h.sql.exec(
  `INSERT INTO model_calls (turn_id, call_id, n, model, input_tokens, max_tokens, modifiers_json, worst_micro, state, arrived_at_ms, micro, loose, ride)
    VALUES (?, 'struck', 0, ?, 0, 0, '{}', 0, 'freed', 0, 0, 1, 'refused')`, turnId, SONNET)

/** The ledger's extends held until the returned call lets them through (each still asked, in `h.usage.calls`, once through). */
const holdExtends = (h: Harness) => {
  const through = deferred()
  const extend = h.usage.extend.bind(h.usage)
  h.usage.extend = async (...a) => { await through.promise; return extend(...a) }
  return through.resolve
}
/** A ride's word, read once it came (undefined while its extend is out). */
const held = (h: Harness, turnId: string, callId: string) => {
  const r: { v?: LeaseAnswer } = {}
  void h.core.gate.held(turnId, callId).then(v => { r.v = v })
  return r
}
const rideOf = (h: Harness, turnId: string, callId: string) =>
  h.sql.exec<{ ride: string | null }>('SELECT ride FROM model_calls WHERE turn_id = ? AND call_id = ?', turnId, callId).one().ride

/** House-like money: a $10 cap, the Sonnet ceiling, a 50k unit. */
const capMode = (h: Harness, spent: number) => {
  h.usage.capMicro = 10_000_000
  h.usage.spent = spent
  h.usage.ceilings = { [SONNET]: 14_680_000 }
  h.usage.unitMicro = 50_000
}

describe('the checks before any money (failure 1)', () => {
  it('a refused token, another model, or a search the turn may not run: answered, nothing held, no ledger call', () => inAgent(async h => {
    const t = await liveTurn(h)
    const parts = partsOf(h)
    const bytes: ModelAdmitCall = { kind: 'bytes', worst: W(100_000) }
    expect(await admitModel(parts, { tokenHash: 'f'.repeat(64), callId: 'c1', model: SONNET, searches: false, call: bytes })).toEqual({ token: 'unknown' })
    expect(await admitModel(parts, { tokenHash: hashOf(h, t), callId: 'c1', model: 'claude-opus-5-6', searches: false, call: bytes })).toEqual({ wrongModel: true })
    // The turn started with web search off (route 29 stored it so): a search request is refused before admission.
    expect(await admitModel(parts, { tokenHash: hashOf(h, t), callId: 'c1', model: SONNET, searches: true, call: bytes })).toEqual({ searchOff: true })
    // The side model is the turn's too.
    expect(await admitModel(parts, { tokenHash: hashOf(h, t), callId: 'c1', model: 'claude-haiku-5-5', searches: false, call: { kind: 'check' } })).toMatchObject({ count: true, grant: { turnId: t } })
    expect(h.sql.exec('SELECT 1 FROM model_calls').toArray()).toEqual([])
    expect(ledgerOps(h)).toEqual([])
  }))

  it('web search as the turn started: on in its row, a search request is admitted', () => inAgent(async h => {
    const t = await liveTurn(h)
    h.sql.exec("UPDATE turns SET web_search = 'on' WHERE turn_id = ?", t)
    h.usage.headroomAnswer = 10_000_000
    const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(100_000) }, { searches: true })
    await settle()
    expect(r.v).toMatchObject({ granted: true })
  }))

  it('`check` answers the grant for the count without touching the gate', () => inAgent(async h => {
    const t = await liveTurn(h)
    const r = ask(h, t, 'c1', { kind: 'check' })
    await settle()
    expect(r.v).toMatchObject({ count: true, grant: { turnId: t, model: SONNET } })
    expect(h.sql.exec('SELECT 1 FROM model_calls').toArray()).toEqual([])
  }))
})

describe('the loose byte bound (failures 2 and 3)', () => {
  it('ample room: granted and confirmed in the one call, its lease running, the extend as a counted call would make', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(600_000) })
    await settle()
    expect(r.v).toMatchObject({ granted: true, grant: { turnId: t }, worst: W(600_000) })
    // Confirmed: inflight with a 60 s lease from now, never left `granted` for the 10 s confirm deadline.
    expect(row(h, t, 'c1')).toEqual({ state: 'inflight', loose: 1, lease_until_ms: h.clock.now + 60 * SEC })
    expect(h.usage.calls.filter(c => c.method === 'extend').map(c => c.args.slice(1))).toEqual([['c1', 350_000]])
    // 20 s later the egress renews as always.
    await h.tick(20 * SEC)
    expect(await h.core.renewModelCall(t, 'c1', U(1_000))).toEqual({ ok: true })
  }))

  it('a refused byte-bound extend never fences: freed and answered `count`; the counted call is refused and fences', () => inAgent(async h => {
    const t = await liveTurn(h)
    ridesRefused(h, t)
    h.usage.headroomAnswer = 10_000_000
    h.usage.extendRefusal = 'cap_reached'
    const loose = ask(h, t, 'c1', { kind: 'bytes', worst: W(400_000) })
    await settle()
    expect(loose.v).toMatchObject({ count: true, grant: { turnId: t } })
    expect(row(h, t, 'c1')).toMatchObject({ state: 'freed', loose: 1 })
    expect(h.turn(t)).toMatchObject({ state: 'live', fenced: 0 })
    // The same refusal on the counted worst case is today's: refused, and the turn fenced.
    const counted = ask(h, t, 'c2', { kind: 'counted', worst: W(400_000), clamp: null })
    await settle()
    expect(counted.v).toEqual({ refused: 'cap_reached' })
    expect(h.turn(t)).toMatchObject({ fenced: 1, failure: 'cap_reached' })
  }))

  it('refused while a sibling runs: counted at once, never sent to wait for the sibling\'s money', () => inAgent(async h => {
    const t = await liveTurn(h)
    ridesRefused(h, t)
    h.usage.headroomAnswer = 10_000_000
    const first = ask(h, t, 'c1', { kind: 'bytes', worst: W(200_000) })
    await settle()
    expect(first.v).toMatchObject({ granted: true })
    h.usage.extendRefusal = 'held'
    const second = ask(h, t, 'c2', { kind: 'bytes', worst: W(400_000) })
    await settle()
    expect(second.v).toMatchObject({ count: true })
    expect(row(h, t, 'c2')).toMatchObject({ state: 'freed' })
    // A counted call in the same place waits for the sibling (money_wait), as it always has.
    const third = ask(h, t, 'c3', { kind: 'counted', worst: W(400_000), clamp: null })
    await settle()
    expect(third.v).toBeUndefined()
    expect(h.sql.exec<{ money_wait: number }>("SELECT money_wait FROM model_calls WHERE call_id = 'c3'").one().money_wait).toBe(1)
  }))

  it('a race for the last headroom after the room was read: the loose call is counted, the turn lives', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    ridesRefused(h, t)
    // Its reach unknown, so the call reads the room (the race is between that read and the extend).
    h.sql.exec('UPDATE turns SET ledger_reach_micro = NULL WHERE turn_id = ?', t)
    const read = h.usage.headroom.bind(h.usage)
    // Another turn spends the brand's room between this call's room read and its extend.
    h.usage.headroom = async id => { const a = await read(id); h.usage.spent = 9_800_000; return a }
    const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(1_000_000) })
    await settle()
    expect(r.v).toMatchObject({ count: true })
    expect(h.turn(t)).toMatchObject({ state: 'live', fenced: 0 })
    expect(h.usage.holds.get(t)).toBe(250_000)
  }))

  it('over a quarter of the turn\'s room: counted, with no row and no extend', () => inAgent(async h => {
    // $10 − $8 spent − $0.25 start hold = $1.75 headroom; the room is $1.75 + $0.25 hold = $2.00, a quarter $0.50.
    capMode(h, 8_000_000)
    const t = await liveTurn(h)
    const over = ask(h, t, 'c1', { kind: 'bytes', worst: W(500_001) })
    await settle()
    expect(over.v).toMatchObject({ count: true })
    expect(row(h, t, 'c1')).toBeUndefined()
    expect(ledgerOps(h)).toEqual(['headroom'])
    const at = ask(h, t, 'c2', { kind: 'bytes', worst: W(500_000) })
    await settle()
    expect(at.v).toMatchObject({ granted: true })
  }))

  it('four arriving together while a ledger close is out: those still waiting count against the room, so they can\'t each take a quarter of it', () => inAgent(async h => {
    // $10 − $8 spent − $0.25 start hold = $1.75 headroom; the room is $2.00.
    capMode(h, 8_000_000)
    const t = await liveTurn(h)
    const c0 = ask(h, t, 'c0', { kind: 'bytes', worst: W(100_000) })
    await settle()
    expect(c0.v).toMatchObject({ granted: true })
    // c0 ends; its close goes to the ledger and is held there, so the next calls wait in the queue behind it.
    const held = deferred()
    const close = h.usage.close.bind(h.usage)
    h.usage.close = async (...a) => { await held.promise; return close(...a) }
    expect(await h.core.releaseModelCall(t, 'c0', { usage: U(0), cut: false })).toEqual({ ok: true })
    await settle()
    const burst = ['c1', 'c2', 'c3', 'c4'].map(id => ask(h, t, id, { kind: 'bytes', worst: W(400_000) }))
    await settle()
    // c1 sees $2.00 (a quarter $0.50), c2 $1.60 less c1's $0.40 waiting ($0.40, it fits); c3 sees $1.20 and c4 $1.20: counted.
    expect(burst.map(b => b.v)).toEqual([undefined, undefined, expect.objectContaining({ count: true }), expect.objectContaining({ count: true })])
    expect(['c1', 'c2', 'c3', 'c4'].map(id => row(h, t, id)?.state)).toEqual(['waiting', 'waiting', undefined, undefined])
    held.resolve()
    await settle()
    expect(burst.slice(0, 2).map(b => b.v)).toEqual([expect.objectContaining({ granted: true }), expect.objectContaining({ granted: true })])
  }))

  it('the room unreadable (D1 down): counted, and logged', () => inAgent(async h => {
    const t = await liveTurn(h)
    h.usage.headroom = async () => { throw new Error('D1 down') }
    const errors: unknown[] = []
    const orig = console.error
    console.error = (e: unknown) => void errors.push(e)
    try {
      const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(100_000) })
      await settle()
      expect(r.v).toMatchObject({ count: true })
    } finally {
      console.error = orig
    }
    expect(errors).toContainEqual(expect.objectContaining({ event: 'model_loose_room_failed', turnId: t }))
  }))

  it('a loose call is never clamped, even alone at a tight cap', () => inAgent(async h => {
    capMode(h, 9_000_000)
    const t = await liveTurn(h)
    // Room $0.75 + $0.25 = $1.00: $0.20 fits under a quarter, granted as asked with its full max_tokens.
    const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(200_000) })
    await settle()
    expect(r.v).toMatchObject({ granted: true, worst: W(200_000) })
  }))
})

describe('a loose call rides beside its extend (failure 8)', () => {
  it('the turn\'s first call inside its start hold: granted from memory, with no ledger call of any kind, even with D1 down', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    for (const m of ['headroom', 'extend'] as const) {
      ;(h.usage as unknown as Record<string, unknown>)[m] = async (...a: unknown[]) => {
        h.usage.calls.push({ method: m, args: a })
        throw new StoreUnavailableError('usage ledger', new Error('D1 down'))
      }
    }
    const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(200_000) })
    await settle()
    // Held already (no `unheld`): the start hold covers it, and the reserve told the turn its room.
    expect(r.v).toEqual({ granted: true, grant: expect.objectContaining({ turnId: t }), worst: W(200_000) })
    expect(row(h, t, 'c1')).toMatchObject({ state: 'inflight', loose: 1 })
    expect(ledgerOps(h)).toEqual([])
    expect(await h.core.gate.held(t, 'c1')).toEqual({ ok: true })
  }))

  it('a first call over its start hold (Claude Code\'s usual $0.65): granted before its extend is answered, the room never read; its renew answers once the ledger holds it', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    const out = holdExtends(h)
    const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(650_000) })
    await settle()
    expect(r.v).toMatchObject({ granted: true, unheld: true, worst: W(650_000) })
    expect(row(h, t, 'c1')).toMatchObject({ state: 'inflight', loose: 1 })
    expect(rideOf(h, t, 'c1')).toBe('out')
    expect(ledgerOps(h)).toEqual([])
    const word = held(h, t, 'c1')
    await settle()
    expect(word.v).toBeUndefined()
    out()
    await settle()
    expect(word.v).toEqual({ ok: true })
    expect(ledgerOps(h)).toEqual(['extend'])
    // The extend as it always was: the call's worst case less the start hold, so the ledger holds the call.
    expect(h.usage.calls.find(c => c.method === 'extend')!.args.slice(1)).toEqual(['c1', 400_000])
    expect(h.usage.holds.get(t)).toBe(650_000)
    expect(rideOf(h, t, 'c1')).toBe('held')
  }))

  it('its extend refused (another turn spent the room meanwhile): the call is cut at its worst case, its renew answers gone, the turn lives and rides no more', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    const out = holdExtends(h)
    const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(650_000) })
    await settle()
    expect(r.v).toMatchObject({ granted: true, unheld: true })
    const word = held(h, t, 'c1')
    h.usage.spent = 9_800_000
    out()
    await settle()
    expect(word.v).toEqual({ gone: true })
    expect(h.sql.exec<{ state: string; micro: number }>("SELECT state, micro FROM model_calls WHERE call_id = 'c1'").one()).toEqual({ state: 'cut', micro: 650_000 })
    expect(rideOf(h, t, 'c1')).toBe('refused')
    // Its close told the ledger the cut's price; the egress's own close later changes nothing (priced once).
    expect(h.usage.closed.get(`${t} c1`)).toBe(650_000)
    expect(await h.core.releaseModelCall(t, 'c1', { usage: U(1_000), cut: true })).toEqual({ gone: true })
    expect(h.turn(t)).toMatchObject({ state: 'live', fenced: 0 })
    // The turn's next loose call is decided with its extend answered first: refused, it is counted, never cut.
    const next = ask(h, t, 'c2', { kind: 'bytes', worst: W(100_000) })
    await settle()
    expect(next.v).toMatchObject({ count: true })
    expect(h.sql.exec<{ state: string; ride: string | null }>("SELECT state, ride FROM model_calls WHERE call_id = 'c2'").one()).toEqual({ state: 'freed', ride: null })
    expect(h.turn(t)).toMatchObject({ state: 'live', fenced: 0 })
  }))

  it('refused before the egress confirmed it: freed at 0 (nothing went upstream), and its confirm answers gone', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    const out = holdExtends(h)
    let a: unknown
    void h.core.gate.admitBytes(t, 'c1', W(650_000)).then(v => { a = v })
    await settle()
    expect(a).toEqual({ granted: true, unheld: true })
    expect(row(h, t, 'c1')).toMatchObject({ state: 'granted' })
    h.usage.spent = 9_800_000
    out()
    await settle()
    expect(h.sql.exec<{ state: string; micro: number }>("SELECT state, micro FROM model_calls WHERE call_id = 'c1'").one()).toEqual({ state: 'freed', micro: 0 })
    expect(h.core.renewModelCall(t, 'c1', U(0))).toEqual({ gone: true })
  }))

  it('one ride out at a time: a second loose call waits for the first\'s extend, then rides on its own', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    const out = holdExtends(h)
    const first = ask(h, t, 'c1', { kind: 'bytes', worst: W(650_000) })
    await settle()
    expect(first.v).toMatchObject({ granted: true, unheld: true })
    const second = ask(h, t, 'c2', { kind: 'bytes', worst: W(650_000) })
    await settle()
    expect(second.v).toBeUndefined()
    expect(row(h, t, 'c2')).toMatchObject({ state: 'waiting' })
    out()
    await settle()
    expect(second.v).toMatchObject({ granted: true, unheld: true })
    expect(['c1', 'c2'].map(id => rideOf(h, t, id))).toEqual(['held', 'held'])
    expect(h.usage.holds.get(t)).toBe(1_300_000)
  }))

  it('a turn fenced after its refused ride settles past its hold by that ride at most: the brand passes its cap by one call', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    const out = holdExtends(h)
    ask(h, t, 'c1', { kind: 'bytes', worst: W(650_000) })
    await settle()
    h.usage.spent = 9_700_000
    out()
    await settle()
    expect(rideOf(h, t, 'c1')).toBe('refused')
    // The next counted call can't fit what's left: refused, and the turn fenced at the cap.
    const counted = ask(h, t, 'c2', { kind: 'counted', worst: W(100_000), clamp: null })
    await settle()
    expect(counted.v).toEqual({ refused: 'cap_reached' })
    h.push(t, ev.started(), ev.finished('error_during_execution'), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
    await settle()
    await h.tick(1 * SEC)
    // Booked from its tally: the cut ride at $0.65 against a $0.25 hold, $0.40 past it, under the ride's price.
    expect(h.usage.booked.get(t)).toBe(650_000)
    expect(h.usage.spent - 9_700_000 - 250_000).toBe(400_000)
    expect(h.usage.spent + h.usage.monthReserved).toBeLessThanOrEqual(10_000_000 + 650_000)
  }))

  it('a reach older than REACH_FRESH_MS is read again: near the cap after other turns spent, a $0.65 loose call is counted, never ridden', () => inAgent(async h => {
    // $10 cap, $5.75 spent: the reserve leaves $4.00 of room, a reach of $4.25.
    capMode(h, 5_750_000)
    const t = await liveTurn(h)
    // Other turns spend down to $0.30 of room while this turn's tools run.
    h.usage.spent = 9_450_000
    await h.tick(REACH_FRESH_MS + 1)
    const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(650_000) })
    await settle()
    // The room read again ($0.30 + $0.25 hold): $0.65 is over a quarter, so counted, as before rides.
    expect(r.v).toMatchObject({ count: true })
    expect(row(h, t, 'c1')).toBeUndefined()
    expect(ledgerOps(h)).toEqual(['headroom'])
  }))

  it('a room read while the turn\'s own close is out decides that call only: the reach isn\'t kept with the close counted twice', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    const c0 = ask(h, t, 'c0', { kind: 'bytes', worst: W(650_000) })
    await settle()
    expect(c0.v).toMatchObject({ granted: true, unheld: true })
    expect(h.usage.holds.get(t)).toBe(650_000)
    await h.tick(REACH_FRESH_MS + 1)
    const reachOf = () => h.sql.exec<{ r: number }>('SELECT ledger_reach_micro AS r FROM turns WHERE turn_id = ?', t).one().r
    const before = reachOf()
    // c0's close lands in the ledger (the hold back to $0.25), and its answer is held on the way back.
    const back = deferred()
    const close = h.usage.close.bind(h.usage)
    h.usage.close = async (...a) => { const x = await close(...a); await back.promise; return x }
    expect(await h.core.releaseModelCall(t, 'c0', { usage: U(0), cut: false })).toEqual({ ok: true })
    await settle()
    // c1 reads a room that already has c0's hold back, while the turn still counts its $0.65 hold.
    const c1 = ask(h, t, 'c1', { kind: 'bytes', worst: W(100_000) })
    await settle()
    expect(ledgerOps(h)).toContain('headroom')
    expect(reachOf()).toBe(before)
    back.resolve()
    await settle()
    expect(c1.v).toMatchObject({ granted: true })
  }))

  it('a call asked while the turn\'s own close is out is decided as it would be after it, the freed hold counted once', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    const c0 = ask(h, t, 'c0', { kind: 'bytes', worst: W(650_000) })
    await settle()
    expect(c0.v).toMatchObject({ granted: true, unheld: true })
    await h.tick(REACH_FRESH_MS + 1)
    const back = deferred()
    const close = h.usage.close.bind(h.usage)
    h.usage.close = async (...a) => { const x = await close(...a); await back.promise; return x }
    expect(await h.core.releaseModelCall(t, 'c0', { usage: U(0), cut: false })).toEqual({ ok: true })
    await settle()
    // The ledger has the hold back at $0.25 while the turn still counts $0.65: the room is $10.00, not $10.40, so a
    // $2.55 call is over a quarter of it both while the close is out and after it lands.
    expect(h.usage.holds.get(t)).toBe(250_000)
    const during = ask(h, t, 'c1', { kind: 'bytes', worst: W(2_550_000) })
    await settle()
    expect(during.v).toMatchObject({ count: true })
    back.resolve()
    await settle()
    const after = ask(h, t, 'c2', { kind: 'bytes', worst: W(2_550_000) })
    await settle()
    expect(after.v).toMatchObject({ count: true })
    expect(h.usage.holds.get(t)).toBe(250_000)
  }))

  it('storage down for a ride\'s extend: the call is cut at once, never left to run unheld; the extend is sent again and the close follows it', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    const extend = h.usage.extend.bind(h.usage)
    let down = true
    h.usage.extend = async (...a) => {
      if (!down) return extend(...a)
      down = false
      h.usage.calls.push({ method: 'extend', args: a })
      throw new StoreUnavailableError('usage ledger', new Error('D1 down'))
    }
    const errors = console.error
    console.error = () => {}
    try {
      const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(650_000) })
      await settle()
      expect(r.v).toMatchObject({ granted: true, unheld: true })
      expect(h.sql.exec<{ state: string; micro: number; ride: string }>("SELECT state, micro, ride FROM model_calls WHERE call_id = 'c1'").one()).toEqual({ state: 'cut', micro: 650_000, ride: 'refused' })
      expect(await h.core.renewModelCallHeld(t, 'c1', U(0))).toEqual({ gone: true })
      await h.tick(LEDGER_RETRY_MS)
    } finally {
      console.error = errors
    }
    expect(h.usage.calls.filter(c => c.method === 'extend' || c.method === 'close').map(c => [c.method, c.args[1]])).toEqual([['extend', 'c1'], ['extend', 'c1'], ['close', 'c1']])
    expect(h.turn(t)).toMatchObject({ state: 'live', fenced: 0 })
  }))

  it('a ride\'s renew doesn\'t extend its lease while its extend is out: an extend that never answers ends in the lease\'s cut', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    h.usage.extend = (...a) => { h.usage.calls.push({ method: 'extend', args: a }); return new Promise(() => {}) }
    const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(650_000) })
    await settle()
    expect(r.v).toMatchObject({ granted: true, unheld: true })
    const words: (LeaseAnswer | undefined)[] = []
    for (const i of [0, 1, 2]) {
      await h.tick(20 * SEC)
      void h.core.renewModelCallHeld(t, 'c1', U(0)).then(v => { words[i] = v })
    }
    await h.tick(1 * SEC)
    expect(h.sql.exec<{ state: string; micro: number }>("SELECT state, micro FROM model_calls WHERE call_id = 'c1'").one()).toEqual({ state: 'cut', micro: 650_000 })
    await settle()
    expect(words).toEqual([{ gone: true }, { gone: true }, { gone: true }])
  }))

  it('a reset with a ride\'s extend out: sent again after the reset; refused, the running call is cut and the turn isn\'t fenced', () => inAgent(async h => {
    h.usage.headroomAnswer = 10_000_000
    const t = await liveTurn(h)
    const extend = h.usage.extend.bind(h.usage)
    h.usage.extend = (...a) => { h.usage.calls.push({ method: 'extend', args: a }); return new Promise(() => {}) }
    const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(600_000) })
    await settle()
    expect(r.v).toMatchObject({ granted: true, unheld: true })
    h.usage.extend = extend
    h.usage.extendRefusal = 'cap_reached'
    const h2 = h.restart()
    await h2.tick(0)
    expect(h2.usage.calls.filter(c => c.method === 'extend').map(c => c.args[1])).toEqual(['c1', 'c1'])
    expect(h2.sql.exec<{ state: string; micro: number; ride: string }>("SELECT state, micro, ride FROM model_calls WHERE call_id = 'c1'").one()).toEqual({ state: 'cut', micro: 600_000, ride: 'refused' })
    expect(h2.turn(t)).toMatchObject({ state: 'live', fenced: 0 })
  }))
})

describe('the confirm merged in (failure 4)', () => {
  it('an answer lost on the way: the lease cuts the call at its worst case after 60 s (over, never under)', () => inAgent(async h => {
    const t = await liveTurn(h)
    h.usage.headroomAnswer = 10_000_000
    const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(300_000) })
    await settle()
    expect(r.v).toMatchObject({ granted: true })
    // Nothing more from the egress: no renew, no release.
    await h.tick(61 * SEC)
    expect(h.sql.exec<{ state: string; micro: number }>("SELECT state, micro FROM model_calls WHERE call_id = 'c1'").one()).toEqual({ state: 'cut', micro: 300_000 })
  }))

  it('the caller gone on return: the egress releases it unsent, at zero', () => inAgent(async h => {
    const t = await liveTurn(h)
    h.usage.headroomAnswer = 10_000_000
    const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(300_000) })
    await settle()
    expect(r.v).toMatchObject({ granted: true })
    expect(await h.core.releaseModelCall(t, 'c1', { usage: { ...U(0), inputTokens: 0, outputTokens: 0 }, cut: false })).toEqual({ ok: true })
    expect(h.sql.exec<{ state: string; micro: number }>("SELECT state, micro FROM model_calls WHERE call_id = 'c1'").one()).toEqual({ state: 'done', micro: 0 })
  }))
})

describe('a cut on the loose byte bound, priced on its real input (failure 6)', () => {
  it('a loose call cut with `cutWorst`: booked at it (never under its usage); a counted one keeps its worst case', () => inAgent(async h => {
    const t = await liveTurn(h)
    h.usage.headroomAnswer = 10_000_000
    const loose = ask(h, t, 'c1', { kind: 'bytes', worst: W(900_000) })
    const counted = ask(h, t, 'c2', { kind: 'counted', worst: W(400_000), clamp: null })
    const under = ask(h, t, 'c3', { kind: 'bytes', worst: W(900_000) })
    await settle()
    for (const r of [loose, counted, under]) expect(r.v).toMatchObject({ granted: true })
    const micro = (id: string) => h.sql.exec<{ state: string; micro: number }>('SELECT state, micro FROM model_calls WHERE call_id = ?', id).one()
    expect(await h.core.releaseModelCall(t, 'c1', { usage: U(20_000), cut: true, cutWorst: 150_000 })).toEqual({ ok: true })
    expect(micro('c1')).toEqual({ state: 'cut', micro: 150_000 })
    // `cutWorst` means nothing on a counted call: it is held on its count already.
    expect(await h.core.releaseModelCall(t, 'c2', { usage: U(20_000), cut: true, cutWorst: 150_000 })).toEqual({ ok: true })
    expect(micro('c2')).toEqual({ state: 'cut', micro: 400_000 })
    // Never under what the call used.
    expect(await h.core.releaseModelCall(t, 'c3', { usage: U(200_000), cut: true, cutWorst: 150_000 })).toEqual({ ok: true })
    expect(micro('c3')).toEqual({ state: 'cut', micro: 200_000 })
  }))
})

describe('a reset and an older table (failure 7)', () => {
  it('a reset with a loose call still deciding: its extend refused after the reset frees it, and the turn isn\'t fenced', () => inAgent(async h => {
    const t = await liveTurn(h)
    ridesRefused(h, t)
    h.usage.headroomAnswer = 10_000_000
    const extend = h.usage.extend.bind(h.usage)
    // The extend goes out and the object resets before it is answered.
    h.usage.extend = (...a) => { h.usage.calls.push({ method: 'extend', args: a }); return new Promise(() => {}) }
    ask(h, t, 'c1', { kind: 'bytes', worst: W(600_000) })
    await settle()
    expect(row(h, t, 'c1')).toMatchObject({ state: 'deciding', loose: 1 })
    h.usage.extend = extend
    h.usage.extendRefusal = 'cap_reached'
    const h2 = h.restart()
    await h2.tick(0)
    expect(h2.usage.calls.filter(c => c.method === 'extend').map(c => c.args[1])).toEqual(['c1', 'c1'])
    expect(row(h2, t, 'c1')).toMatchObject({ state: 'freed', loose: 1 })
    expect(h2.turn(t)).toMatchObject({ state: 'live', fenced: 0 })
  }))

  it('`model_calls` from before the loose column: the column is added, its rows counted calls (0)', () => inAgent(async h => {
    h.sql.exec('DROP TABLE model_calls')
    h.sql.exec(`CREATE TABLE model_calls (turn_id TEXT NOT NULL, call_id TEXT NOT NULL, n INTEGER NOT NULL,
      model TEXT NOT NULL, input_tokens INTEGER NOT NULL, max_tokens INTEGER NOT NULL, modifiers_json TEXT NOT NULL,
      worst_micro INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('waiting', 'deciding', 'granted', 'inflight', 'done', 'cut', 'freed')),
      money_wait INTEGER NOT NULL DEFAULT 0, arrived_at_ms INTEGER NOT NULL, admitted_at_ms INTEGER, granted_at_ms INTEGER,
      lease_until_ms INTEGER, closed_at_ms INTEGER, close_sent INTEGER NOT NULL DEFAULT 0,
      close_answered INTEGER NOT NULL DEFAULT 0, usage_json TEXT, micro INTEGER,
      PRIMARY KEY (turn_id, call_id), UNIQUE (turn_id, n))`)
    h.sql.exec(`INSERT INTO model_calls (turn_id, call_id, n, model, input_tokens, max_tokens, modifiers_json, worst_micro, state, arrived_at_ms)
      VALUES ('t_old', 'c1', 1, ?, 1000, 32000, '{}', 300000, 'inflight', 1)`, SONNET)
    createAgentTables(h.sql)
    createAgentTables(h.sql)
    expect(h.sql.exec<{ loose: number }>("SELECT loose FROM model_calls WHERE call_id = 'c1'").one().loose).toBe(0)
    // The ride column the same way: NULL, a call held before it was granted.
    expect(h.sql.exec<{ ride: string | null }>("SELECT ride FROM model_calls WHERE call_id = 'c1'").one().ride).toBeNull()
    // And the tool column: 0, a model call.
    expect(h.sql.exec<{ tool: number }>("SELECT tool FROM model_calls WHERE call_id = 'c1'").one().tool).toBe(0)
  }))
})

describe('the counted worst case as before (failure 5)', () => {
  it('a lone counted call is clamped to the room, priced at the clamp, and granted', () => inAgent(async h => {
    // House's $10 cap, $9.70 spent: room $0.30. A Sonnet call of 1,000 input tokens at 32,000 output is $0.322.
    capMode(h, 9_700_000)
    const t = await liveTurn(h)
    const worst: ModelCallWorst = { model: SONNET, inputTokens: 1000, maxTokens: 32_000, modifiers: {}, micro: 322_000 }
    const r = ask(h, t, 'c1', { kind: 'counted', worst, clamp: { rate: 'input', modifiers: { fast: false, geo: null } } })
    await settle()
    // Clamped to what fits $0.30: (300,000 − 2,000) / 10 = 29,800 output tokens.
    expect(r.v).toMatchObject({ granted: true, worst: { maxTokens: 29_800, micro: 300_000 } })
    expect(row(h, t, 'c1')).toMatchObject({ state: 'inflight', loose: 0 })
  }))
  it('the same on a former model id, which a turn from before the move still runs on', () => inAgent(async h => {
    const former = 'claude-sonnet-5-5'
    capMode(h, 9_700_000)
    const t = await liveTurn(h)
    const parts = partsOf(h)
    const checkRunToken: typeof parts.checkRunToken = (hash, route) => {
      const grant = parts.checkRunToken(hash, route)
      return 'refused' in grant ? grant : { ...grant, model: former }
    }
    const worst: ModelCallWorst = { model: former, inputTokens: 1000, maxTokens: 32_000, modifiers: {}, micro: 322_000 }
    const r = await admitModel({ ...parts, checkRunToken }, {
      tokenHash: hashOf(h, t), callId: 'c1', model: former, searches: false,
      call: { kind: 'counted', worst, clamp: { rate: 'input', modifiers: { fast: false, geo: null } } },
    })
    expect(r).toMatchObject({ granted: true, worst: { maxTokens: 29_800, micro: 300_000 } })
  }))
})
