// The one check before a model call (admit-model.ts, `ADMIT_ONE_CALL`) on the real gate and the ledger fake. Ways it can
// go wrong, written down first:
//  1. the token, the turn's model or its web search switch isn't checked, or is checked after money is held;
//  2. a byte-bound (loose) worst case waits for money, is clamped, refused or fences the turn, instead of being counted;
//  3. a loose worst case over a quarter of the turn's room is held anyway, or one the room can't be read for;
//  4. the grant isn't confirmed in the same call (an unconfirmed grant would be freed at 0 while the call runs), or an
//     answer lost on the way is never booked;
//  5. a counted call loses today's clamp to the room or its refusal and fence at the cap;
//  6. a cut on the loose byte bound is booked under its usage, or a counted cut is priced on anything but its worst case;
//  7. a reset with a loose call still deciding fences the turn when its extend is refused, or an older table lacks the flag.
import { describe, expect, it } from 'vitest'
import type { SendTurnResult } from '../../../shared/contract/runs.ts'
import { admitModel } from './admit-model.ts'
import { createAgentTables } from './schema.ts'
import type { ModelAdmitAnswer, ModelAdmitCall, ModelCallUsage, ModelCallWorst, Refusal } from './ports.ts'
import { SEC, fullAnswer, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import { hashOf, partsOf } from '../../testing/brand-agent/admit-parts.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'

const ok = (r: SendTurnResult | Refusal): SendTurnResult => {
  if ('refused' in r) throw new Error(`refused ${JSON.stringify(r.refused)}`)
  return r
}
const SONNET = 'claude-sonnet-5-5'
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
    expect(await admitModel(parts, { tokenHash: hashOf(h, t), callId: 'c1', model: 'claude-opus-5-5', searches: false, call: bytes })).toEqual({ wrongModel: true })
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
    let out!: () => void
    const held = new Promise<void>(r => { out = r })
    const close = h.usage.close.bind(h.usage)
    h.usage.close = async (...a) => { await held; return close(...a) }
    expect(await h.core.releaseModelCall(t, 'c0', { usage: U(0), cut: false })).toEqual({ ok: true })
    await settle()
    const burst = ['c1', 'c2', 'c3', 'c4'].map(id => ask(h, t, id, { kind: 'bytes', worst: W(400_000) }))
    await settle()
    // c1 sees $2.00 (a quarter $0.50), c2 $1.60 less c1's $0.40 waiting ($0.40, it fits); c3 sees $1.20 and c4 $1.20: counted.
    expect(burst.map(b => b.v)).toEqual([undefined, undefined, expect.objectContaining({ count: true }), expect.objectContaining({ count: true })])
    expect(['c1', 'c2', 'c3', 'c4'].map(id => row(h, t, id)?.state)).toEqual(['waiting', 'waiting', undefined, undefined])
    out()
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
      // Over the $0.25 start hold, so the room is read (one under it never reads the room: below).
      const r = ask(h, t, 'c1', { kind: 'bytes', worst: W(300_000) })
      await settle()
      expect(r.v).toMatchObject({ count: true })
    } finally {
      console.error = orig
    }
    expect(errors).toContainEqual(expect.objectContaining({ event: 'model_loose_room_failed', turnId: t }))
  }))

  it('inside the start hold: granted from what the turn holds, no ledger call at all, even with D1 down', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    const down = async (): Promise<never> => { throw new Error('D1 down') }
    h.usage.headroom = down
    h.usage.extend = down
    const loose = ask(h, t, 'c1', { kind: 'bytes', worst: W(150_000) })
    await settle()
    expect(loose.v).toMatchObject({ granted: true, worst: W(150_000) })
    expect(row(h, t, 'c1')).toMatchObject({ state: 'inflight', loose: 1 })
    // A counted call the hold still covers ($0.15 + $0.10 of $0.25) takes the same path.
    const counted = ask(h, t, 'c2', { kind: 'counted', worst: W(100_000), clamp: null })
    await settle()
    expect(counted.v).toMatchObject({ granted: true })
    expect(ledgerOps(h)).toEqual([])
  }))

  it('a start hold no longer free (spoken for, a ledger write out, the turn over): the room is read as before', () => inAgent(async h => {
    capMode(h, 0)
    const t = await liveTurn(h)
    const first = ask(h, t, 'c1', { kind: 'bytes', worst: W(200_000) })
    await settle()
    expect(first.v).toMatchObject({ granted: true })
    expect(ledgerOps(h)).toEqual([])
    // $0.05 of the hold is left: a $0.10 call reads the room and extends.
    const second = ask(h, t, 'c2', { kind: 'bytes', worst: W(100_000) })
    await settle()
    expect(second.v).toMatchObject({ granted: true })
    expect(ledgerOps(h)).toEqual(['headroom', 'extend'])
    // Both close; while those closes are out, even a call the hold would cover reads the room (a close may lower it).
    let out!: () => void
    const held = new Promise<void>(r => { out = r })
    const close = h.usage.close.bind(h.usage)
    h.usage.close = async (...a) => { await held; return close(...a) }
    for (const id of ['c1', 'c2']) expect(await h.core.releaseModelCall(t, id, { usage: U(0), cut: false })).toEqual({ ok: true })
    await settle()
    h.usage.calls = []
    const third = ask(h, t, 'c3', { kind: 'bytes', worst: W(50_000) })
    await settle()
    expect(ledgerOps(h)[0]).toBe('headroom')
    out()
    await settle()
    expect(third.v).toMatchObject({ granted: true })
    expect(await h.core.releaseModelCall(t, 'c3', { usage: U(0), cut: false })).toEqual({ ok: true })
    await settle()
    // The turn over and its hold settled: its token closed, as today, with no ledger call.
    h.push(t, ...fullAnswer('done', 2))
    await settle()
    expect(h.usage.final.has(t)).toBe(true)
    h.usage.calls = []
    const late = ask(h, t, 'c4', { kind: 'bytes', worst: W(50_000) })
    await settle()
    expect(late.v).toEqual({ token: 'closed' })
    expect(ledgerOps(h)).toEqual([])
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
})
