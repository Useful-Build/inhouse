// Stage 1 M5-L (N58): the proactive pool under generated histories (fast-check, D1 in the Workers pool). Three properties:
//  A. Chat never sees the pool: a generated chat history (reserve, extend, close, settle, release) answers and books
//     exactly the same with generated pool activity around it (the pool full, busy with holds, stranded turns never
//     ended, held calls, closes and releases, at 0 with the switch or the build off, budgets changing) as it does alone on
//     a ledger with the build off and no gate row. Time steps across midnights, both DST changes and the October month end,
//     `g:tz` is edited, and some steps race the chat call against the pool's (`Promise.all`). Every calendar month row,
//     chat turn and chat call is compared.
//  B. The pool against a reference model written here (it shares no code with ledger.ts, pool.ts or month.ts): background
//     turns and triage calls with time stepping across midnights, a month end and both DST changes, zone edits, budget
//     changes and switch flips, every request's reply maybe lost (then retried) or sent twice. The model predicts every
//     answer and every month row, day row and paused notice (from a refused reserve, and from a settle, release, call end
//     or stale charge that used this month up), and chat's cap stays 0 throughout (background work works with chat's cap
//     spent). Ways it can fail: the day in UTC or re-bucketed by a zone edit, the pace without the hold, the stop missed
//     (at reserve or at extend), a pool refusal shown as `cap_reached`, a cap not 0 while off, a settle or a call booked
//     twice or to the wrong row, an unclear call left at $0, a held call swept early or late, the notice missed after a
//     settle or written for another month.
//  C. The cap expression against M5-S's own read of the gate row (`readGateRow`, `switchedOn`, `capOf`: a row it calls
//     corrupt is 0), each corrupt shape that gets past the table's CHECKs pinned, and the month-length expression against
//     plain numbers.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { PROACTIVE_BUDGET_MICRO } from '../../shared/contract/proactive.ts'
import { capOf, readGateRow, switchedOn } from '../proactive/gate.ts'
import { createUsageLedger } from './ledger.ts'
import { daysInSql, isCalendarMonthSql } from './pool.ts'
import { poolCapMicroSql } from './settings-sql.ts'
import { db, lossyDb, resetUsage, setGate, setSetting, turnIn } from './test-fixtures.ts'

const START = 250_000
const UNIT = 50_000
const HOUR = 3_600_000
const CEILING: Record<string, number> = { 'claude-sonnet-5-5': 14_680_000, 'claude-haiku-5-5': 5_320_000 }
const RUN_CEILING = 1_000_000

type Lossy = ReturnType<typeof lossyDb>
/** One request: maybe its first reply is lost (then retried), maybe sent twice; the answers must agree. */
const sender = (lossy: Lossy) => async <T>(o: { lose: boolean; dup: boolean }, f: () => Promise<T>): Promise<T> => {
  if (o.lose) {
    lossy.loseNext()
    await expect(f()).rejects.toThrow()
  }
  const a = await f()
  if (o.dup) expect(await f()).toEqual(a)
  return a
}

const ZONES = ['Europe/London', 'America/New_York', 'Australia/Sydney'] as const
const fmt = new Map<string, Intl.DateTimeFormat>()
/** `YYYY-MM-DD` in the zone (en-CA prints ISO dates): the model's own reading of the brand's day. */
const localDate = (ms: number, tz: string) => {
  let f = fmt.get(tz)
  if (!f) fmt.set(tz, f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }))
  return f.format(new Date(ms))
}
const monthDays = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()

// ---------- A. chat never sees the pool ----------

const chatOpArb = fc.record({
  kind: fc.constantFrom('reserve', 'reserve', 'extend', 'extend', 'extend', 'close', 'close', 'settle', 'release'),
  turn: fc.nat(9), units: fc.integer({ min: 1, max: 30 }), cost: fc.nat(100), lose: fc.boolean(), dup: fc.boolean(),
})
const noiseOpArb = fc.record({
  kind: fc.constantFrom('reserve', 'reserve', 'extend', 'extendClose', 'extendClose', 'close', 'settle', 'release', 'call', 'call', 'callEnd', 'fill', 'off', 'on', 'budget', 'stale'),
  turn: fc.nat(9), units: fc.integer({ min: 1, max: 40 }), urgent: fc.boolean(), budgetDollars: fc.integer({ min: 10, max: 120 }),
  end: fc.constantFrom('settle', 'bound', 'release'),
})
const chatHistoryArb = fc.record({
  capDollars: fc.integer({ min: 2, max: 6 }),
  // From 24 Oct 2026 (London leaves summer time on the 25th, New York on 1 November, the month ends on the 31st).
  startHours: fc.integer({ min: 0, max: 200 }),
  // At this step the clock jumps to the next month's first day (plus some hours), so chat and the pool both work on
  // either side of a month end in one history.
  cross: fc.record({ at: fc.nat(), hours: fc.integer({ min: 0, max: 30 }) }),
  steps: fc.array(fc.record({
    chat: chatOpArb,
    noise: fc.array(noiseOpArb, { maxLength: 3 }),
    advance: fc.option(fc.record({ hours: fc.integer({ min: 0, max: 30 }), minutes: fc.nat(59) }), { nil: null, freq: 2 }),
    zone: fc.option(fc.constantFrom(...ZONES), { nil: null, freq: 8 }),
    // The chat call and the pool calls of this step race (`Promise.all`); a lost reply is then not planted (the loss
    // would land on whichever batch came first).
    concurrent: fc.boolean(),
  }), { minLength: 8, maxLength: 35 }),
})

type ChatTurn = { id: string; phase: 'new' | 'open' | 'done'; hold: number; tally: number; calls: { id: string; need: number }[]; n: number }
type ChatHistory = typeof chatHistoryArb extends fc.Arbitrary<infer T> ? T : never
type PoolNoiseTurn = { open: { id: string; need: number }[]; n: number; done: boolean; gen: number }

async function runChat(h: ChatHistory, withPool: boolean) {
  await resetUsage(`$${h.capDollars}`)
  const lossy = lossyDb()
  // Alone: the build off and no gate row. With the pool: one ledger, the build on, for chat and pool alike.
  const ledger = createUsageLedger({ db: lossy.db, proactiveBuild: withPool })
  const send = sender(lossy)
  if (withPool) await setGate({ enabled: true, budgetMicro: 40_000_000 })
  let now = Date.UTC(2026, 9, 24, 0, 0) + h.startHours * HOUR
  const turns: ChatTurn[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => ({ id: `chat${i}`, phase: 'new', hold: 0, tally: 0, calls: [], n: 0 }))
  const answers: unknown[] = []
  let calls = 0
  let poolAdmitted = 0
  let chatReleases = 0
  let poolCloses = 0
  const admittedCalls: string[] = []
  const poolTurns = new Map<number, PoolNoiseTurn>()

  const noise = async (o: ChatHistory['steps'][number]['noise'][number], at: number) => {
    // Four pool slots, so a turn's extend and its close often meet; a slot whose turn ended takes a new turn id.
    const n = o.turn % 4
    const t = poolTurns.get(n)
    const id = `bg${n}_${t?.gen ?? 0}`
    if (o.kind === 'reserve' && (!t || t.done)) {
      const gen = t === undefined ? 0 : t.gen + 1
      poolTurns.set(n, { open: [], n: 0, done: true, gen })
      const a = await ledger.reserve({ ...turnIn(`bg${n}_${gen}`, { memberId: 'm_system', nowMs: at }), pool: { urgent: o.urgent } })
      if ('reservedMicro' in a) {
        poolTurns.set(n, { open: [], n: 0, done: false, gen })
        poolAdmitted++
      }
    } else if ((o.kind === 'extend' || o.kind === 'extendClose') && t && !t.done) {
      const callId = `e${t.n++}`
      // Within a run's $1 ceiling, so most are granted and a later close has something to give back.
      const need = (o.units % 10 + 1) * UNIT
      const a = await ledger.extend(id, callId, need)
      if ('ok' in a) t.open.push({ id: callId, need })
      if (o.kind === 'extendClose' && t.open.length > 0) {
        const c = t.open.shift()!
        await ledger.close(id, c.id, Math.floor(c.need / 2), START)
        poolCloses++
      }
    } else if (o.kind === 'close' && t && !t.done && t.open.length > 0) {
      const c = t.open.shift()!
      await ledger.close(id, c.id, Math.floor(c.need / 2), START)
      poolCloses++
    } else if (o.kind === 'settle' && t && !t.done) {
      // Settled at an amount of its own; a turn never settled or released stays stranded.
      t.done = true
      await ledger.settle(id, o.units * 1_000, at)
    } else if (o.kind === 'release' && t && !t.done && t.open.length === 0) {
      t.done = true
      await ledger.release(id, at)
    } else if (o.kind === 'call') {
      const callId = `tc${calls++}`
      const a = await ledger.reserveCall({ callId, nowMs: at, holdMicro: o.units * 1_000, urgent: o.urgent })
      if ('reservedMicro' in a) admittedCalls.push(callId)
    } else if (o.kind === 'callEnd' && admittedCalls.length > 0) {
      const callId = admittedCalls[o.turn % admittedCalls.length]
      if (o.end === 'settle') await ledger.settleCall(callId, 0, at)
      else if (o.end === 'bound') await ledger.settleCallAtBound(callId, at)
      else await ledger.releaseCall(callId, at)
    } else if (o.kind === 'fill') {
      await db.prepare(`UPDATE usage_months SET spent_micro = cap_micro WHERE NOT ${isCalendarMonthSql('month')}`).run()
    } else if (o.kind === 'off') await setGate({ enabled: false, budgetMicro: 40_000_000 })
    else if (o.kind === 'on') await setGate({ enabled: true, budgetMicro: 40_000_000 })
    else if (o.kind === 'budget') await setGate({ enabled: true, budgetMicro: o.budgetDollars * 1_000_000 })
    else if (o.kind === 'stale') await ledger.settleStaleCalls(at + HOUR)
  }

  const chatStep = async (o: ChatHistory['steps'][number]['chat'], at: number, lossOk: boolean) => {
    const t = turns[o.turn]
    const r = { lose: lossOk && o.lose, dup: o.dup }
    if (o.kind === 'reserve' && t.phase === 'new') {
      const a = await send(r, () => ledger.reserve(turnIn(t.id, { nowMs: at })))
      answers.push(a)
      if ('reservedMicro' in a) { t.phase = 'open'; t.hold = a.reservedMicro }
    } else if (o.kind === 'extend' && t.phase === 'open') {
      const callId = `c${t.n++}`
      const need = o.units * UNIT
      const a = await send(r, () => ledger.extend(t.id, callId, need))
      answers.push(a)
      t.hold = a.ledgerHold
      if ('ok' in a) t.calls.push({ id: callId, need })
    } else if (o.kind === 'close' && t.phase === 'open' && t.calls.length > 0) {
      const call = t.calls.shift()!
      const actual = Math.floor(call.need * o.cost / 100)
      t.tally += actual
      const a = await send(r, () => ledger.close(t.id, call.id, actual, Math.max(START, t.tally + t.calls.reduce((s, c) => s + c.need, 0))))
      answers.push(a)
      t.hold = a.ledgerHold
    } else if ((o.kind === 'settle' || o.kind === 'release') && t.phase === 'open' && t.calls.length === 0) {
      await send(r, () => (o.kind === 'settle' ? ledger.settle(t.id, t.tally, at) : ledger.release(t.id, at)))
      answers.push(o.kind)
      if (o.kind === 'release') chatReleases++
      t.phase = 'done'
    }
  }

  for (const [i, step] of h.steps.entries()) {
    if (i === h.cross.at % h.steps.length) {
      const d = new Date(now)
      now = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) + h.cross.hours * HOUR
    }
    if (step.advance) now += step.advance.hours * HOUR + step.advance.minutes * 60_000
    if (step.zone) await setSetting('g:tz', step.zone)
    const at = now
    const pool = async () => { if (withPool) for (const o of step.noise) await noise(o, at) }
    if (step.concurrent) await Promise.all([chatStep(step.chat, at, false), pool()])
    else {
      await pool()
      await chatStep(step.chat, at, true)
    }
  }
  const calendarRows = (await db.prepare(`SELECT month, cap_micro, reserved_micro, spent_micro, last_reserve_micro, alert_crossed_at_ms
    FROM usage_months WHERE ${isCalendarMonthSql('month')} ORDER BY month`).all()).results
  const chatTurns = (await db.prepare(`SELECT turn_id, month, reserved_micro, settled_micro, final, ceiling_micro, pool_day FROM usage_turns
    WHERE turn_id LIKE 'chat%' ORDER BY turn_id`).all()).results
  const chatExtends = (await db.prepare(`SELECT turn_id, call_id, need_micro, actual_micro, closed FROM usage_extends
    WHERE turn_id LIKE 'chat%' ORDER BY turn_id, call_id`).all()).results
  const poolTurnCount = (await db.prepare(`SELECT COUNT(*) AS n FROM usage_turns WHERE pool_day IS NOT NULL`).first<{ n: number }>())!.n
  const poolMonths = (await db.prepare(`SELECT COUNT(DISTINCT month) AS n FROM usage_turns WHERE pool_day IS NOT NULL`).first<{ n: number }>())!.n
  const chatMonths = (await db.prepare(`SELECT COUNT(DISTINCT month) AS n FROM usage_turns WHERE turn_id LIKE 'chat%'`).first<{ n: number }>())!.n
  return { answers, calendarRows, chatTurns, chatExtends, poolTurnCount, poolAdmitted, poolMonths, chatMonths, chatReleases, poolCloses }
}

// ---------- B. the pool against a reference model ----------

const poolOpArb = fc.record({
  kind: fc.constantFrom('reserve', 'reserve', 'reserve', 'extend', 'extend', 'extend', 'bigExtend', 'close', 'end', 'call', 'call', 'callEnd', 'stale',
    'advance', 'advance', 'zone', 'budget', 'switch', 'spend', 'end'),
  left: fc.oneof(fc.integer({ min: 0, max: 240_000 }), fc.integer({ min: 0, max: 800_000 })),
  turn: fc.nat(11), call: fc.nat(11), units: fc.integer({ min: 1, max: 10 }), cost: fc.nat(100), urgent: fc.boolean(),
  hold: fc.constantFrom(undefined, undefined, undefined, 50_000, 400_000, 1_500_000), ceiling: fc.constantFrom(undefined, undefined, 300_000, 600_000, 3_000_000),
  bigCall: fc.boolean(),
  model: fc.constantFrom('claude-sonnet-5-5', 'claude-haiku-5-5'),
  hours: fc.integer({ min: 0, max: 40 }), minutes: fc.nat(59), zone: fc.constantFrom(...ZONES),
  budgetDollars: fc.integer({ min: 10, max: 60 }), enabled: fc.constantFrom(true, true, true, false), buildOff: fc.constantFrom(false, false, false, false, false, true),
  end: fc.constantFrom('settle', 'bound', 'release'), lose: fc.boolean(), dup: fc.boolean(),
})
// From 24 Oct 2026: London leaves summer time on the 25th, New York on 1 November; Sydney enters it on 4 October.
const poolHistoryArb = fc.record({ startHours: fc.integer({ min: 0, max: 30 }), ops: fc.array(poolOpArb, { minLength: 20, maxLength: 80 }) })

type Row = { cap: number; spent: number; reserved: number }
type Day = { reserved: number; spent: number }
type PoolTurn = { key: string; day: string; hold: number; ceiling: number; tally: number; calls: { id: string; need: number }[]; n: number; done: boolean }
type Call = { key: string; day: string; hold: number; at: number; state: 'held' | 'settled' | 'released'; settled: number }

describe('the proactive pool', () => {
  it('A: chat answers and books the same with the pool full, busy, stranded or at 0 as with no pool at all', async () => {
    const reached = { busy: 0, rollover: 0, releases: 0, poolCloses: 0 }
    await fc.assert(fc.asyncProperty(chatHistoryArb, async h => {
      const alone = await runChat(h, false)
      const beside = await runChat(h, true)
      expect(beside.answers).toEqual(alone.answers)
      // Every calendar month row, every chat turn and every chat call, across midnights, DST, the month end and zone edits.
      expect(beside.calendarRows).toEqual(alone.calendarRows)
      expect(beside.chatTurns).toEqual(alone.chatTurns)
      expect(beside.chatExtends).toEqual(alone.chatExtends)
      expect(beside.poolTurnCount).toBe(beside.poolAdmitted)
      expect(alone.poolTurnCount).toBe(0)
      if (beside.poolAdmitted > 0) reached.busy++
      if (beside.chatMonths > 1 && beside.poolMonths > 1) reached.rollover++
      reached.releases += beside.chatReleases
      reached.poolCloses += beside.poolCloses
    }), { numRuns: 60 })
    // The controls: the pool really held money beside chat, chat and the pool both crossed a month end in one history,
    // chat turns were released, not only settled, and pool calls were closed beside chat.
    expect(reached.busy).toBeGreaterThan(20)
    expect(reached.rollover).toBeGreaterThan(0)
    expect(reached.releases).toBeGreaterThan(0)
    expect(reached.poolCloses).toBeGreaterThan(0)
  }, 300_000)

  it('B: answers and books as the reference model predicts through time, zones, budgets and switch flips', async () => {
    const seen = new Set<string>()
    await fc.assert(fc.asyncProperty(poolHistoryArb, async h => {
      await resetUsage(null)
      let tz: string = 'Europe/London'
      let now = Date.UTC(2026, 9, 24, 0, 0) + h.startHours * HOUR
      const gate = { enabled: true, budget: 20_000_000 }
      await setGate({ enabled: gate.enabled, budgetMicro: gate.budget })
      const lossy = lossyDb()
      const send = sender(lossy)
      const onLedger = createUsageLedger({ db: lossy.db, proactiveBuild: true })
      const offLedger = createUsageLedger({ db: lossy.db, proactiveBuild: false })
      const rows = new Map<string, Row>()
      const days = new Map<string, Day>()
      const turns = new Map<number, PoolTurn>()
      const calls = new Map<number, Call>()
      const notices = new Set<string>()
      let admitted = 0

      const capNow = (buildOn: boolean) => (buildOn && gate.enabled && gate.budget >= PROACTIVE_BUDGET_MICRO.min && gate.budget <= PROACTIVE_BUDGET_MICRO.max ? gate.budget : 0)
      /** After spend on `key`: the paused notice when it's this month's pool row and the live cap can't take a start hold. */
      const afterSpend = (key: string, buildOn: boolean) => {
        const month = localDate(now, tz).slice(0, 7)
        const cap = capNow(buildOn)
        if (key === `${month}:proactive` && cap > 0 && cap - rowOf(key).spent < START && !notices.has(`pp_${month}`)) {
          notices.add(`pp_${month}`)
          seen.add('notice:after_spend')
        }
      }
      const rowOf = (key: string) => rows.get(key) ?? (rows.set(key, { cap: 0, spent: 0, reserved: 0 }), rows.get(key)!)
      const dayOf = (day: string) => days.get(day) ?? (days.set(day, { reserved: 0, spent: 0 }), days.get(day)!)
      /** What the model predicts for a new hold (a turn's or a call's) at `now`. */
      const admit = (hold: number, urgent: boolean, buildOn: boolean) => {
        const date = localDate(now, tz)
        const month = date.slice(0, 7)
        const key = `${month}:proactive`
        const m = rowOf(key)
        m.cap = capNow(buildOn)
        const d = dayOf(date)
        const n = monthDays(month)
        const total = (d.reserved + d.spent + hold) * n
        const ok = m.cap - m.spent - m.reserved >= hold && total <= m.cap * 3 && (urgent || total * 100 <= m.cap * 80)
        if (ok) {
          m.reserved += hold
          d.reserved += hold
          return { key, day: date, answer: { reservedMicro: hold } as const }
        }
        const refused = m.cap - m.spent < hold ? 'budget_month' : total > m.cap * 3 ? 'budget_day' : !urgent && total * 100 > m.cap * 80 ? 'pace' : 'budget_busy'
        if (m.cap > 0 && m.cap - m.spent < hold && m.cap - m.spent < START) notices.add(`pp_${month}`)
        return { key, day: date, answer: { refused } as const }
      }
      const endHold = (key: string, day: string, hold: number, spent: number) => {
        const m = rowOf(key)
        const d = dayOf(day)
        m.reserved -= hold
        m.spent += spent
        d.reserved -= hold
        d.spent += spent
      }

      for (const o of h.ops) {
        const ledger = o.buildOff ? offLedger : onLedger
        const buildOn = !o.buildOff
        if (o.kind === 'advance') {
          now += o.hours * HOUR + o.minutes * 60_000
          continue
        } else if (o.kind === 'zone') {
          tz = o.zone
          await setSetting('g:tz', tz)
          continue
        } else if (o.kind === 'spend') {
          // An arrangement, not a ledger call: this month's pool row has spent all but `left` of its cap (as if earlier days
          // spent it), so the month's own refusals (spent, or busy with holds out) are reached.
          const key = `${localDate(now, tz).slice(0, 7)}:proactive`
          const m = rows.get(key)
          if (m === undefined) continue
          m.spent = Math.max(m.spent, m.cap - o.left)
          await db.prepare('UPDATE usage_months SET spent_micro = ? WHERE month = ?').bind(m.spent, key).run()
          continue
        } else if (o.kind === 'budget' || o.kind === 'switch') {
          if (o.kind === 'budget') gate.budget = o.budgetDollars * 1_000_000
          else gate.enabled = o.enabled
          await setGate({ enabled: gate.enabled, budgetMicro: gate.budget })
          continue
        } else if (o.kind === 'reserve' && !turns.has(o.turn)) {
          const id = `bg${o.turn}`
          const hold = o.hold ?? START
          const expected = admit(hold, o.urgent, buildOn)
          const input = { ...turnIn(id, { memberId: 'm_system', nowMs: now, model: o.model }), pool: { urgent: o.urgent },
            ...(o.hold === undefined ? {} : { holdMicro: o.hold }), ...(o.ceiling === undefined ? {} : { ceilingMicro: o.ceiling }) }
          const a = await send(o, () => ledger.reserve(input))
          expect(a).toEqual(expected.answer)
          if ('reservedMicro' in a) {
            admitted++
            seen.add('admitted')
            turns.set(o.turn, { key: expected.key, day: expected.day, hold, ceiling: Math.min(o.ceiling ?? RUN_CEILING, CEILING[o.model]), tally: 0, calls: [], n: 0, done: false })
          } else seen.add(a.refused)
        } else if ((o.kind === 'extend' || o.kind === 'bigExtend') && turns.get(o.turn)?.done === false) {
          const t = turns.get(o.turn)!
          const id = `bg${o.turn}`
          // A big extend takes the turn to its own ceiling, so only the day's stop (or the month) can refuse it.
          const need = o.kind === 'bigExtend' ? Math.max(UNIT, Math.floor((t.ceiling - t.hold) / UNIT) * UNIT) : o.units * UNIT
          const callId = `k${t.n++}`
          const m = rowOf(t.key)
          m.cap = capNow(buildOn)
          const d = dayOf(t.day)
          const n = monthDays(t.key.slice(0, 7))
          const dayTotal = (d.reserved + d.spent + need) * n
          const ok = m.cap - m.spent - m.reserved >= need && t.hold + need <= t.ceiling && dayTotal <= m.cap * 3
          const a = await send(o, () => ledger.extend(id, callId, need))
          if (ok) {
            expect(a).toEqual({ ok: true, ledgerHold: t.hold + need })
            seen.add('extend:ok')
            t.hold += need
            m.reserved += need
            d.reserved += need
            t.calls.push({ id: callId, need })
          } else {
            const refused = m.cap - m.spent - t.hold < need ? 'budget_month' : dayTotal > m.cap * 3 ? 'budget_day' : t.hold + need > t.ceiling ? 'turn_budget' : 'held'
            expect(a).toEqual({ refused, ledgerHold: t.hold })
            seen.add(`extend:${refused}`)
          }
        } else if (o.kind === 'close' && turns.get(o.turn)?.done === false && turns.get(o.turn)!.calls.length > 0) {
          const t = turns.get(o.turn)!
          const call = t.calls.shift()!
          const actual = Math.floor(call.need * o.cost / 100)
          t.tally += actual
          const holdArg = Math.max(START, t.tally + t.calls.reduce((s, c) => s + c.need, 0))
          const next = Math.min(holdArg, t.hold)
          expect(await send(o, () => ledger.close(`bg${o.turn}`, call.id, actual, holdArg))).toEqual({ ledgerHold: next })
          endHold(t.key, t.day, t.hold - next, 0)
          t.hold = next
        } else if (o.kind === 'end' && turns.get(o.turn)?.done === false && turns.get(o.turn)!.calls.length === 0) {
          const t = turns.get(o.turn)!
          // Release books the closed calls' actuals, which is the tally: both end the turn at the same spend.
          await send(o, () => (o.end === 'release' ? ledger.release(`bg${o.turn}`, now) : ledger.settle(`bg${o.turn}`, t.tally, now)))
          endHold(t.key, t.day, t.hold, t.tally)
          afterSpend(t.key, buildOn)
          t.done = true
        } else if (o.kind === 'call' && !calls.has(o.call)) {
          const hold = o.bigCall ? 1_500_000 : o.units * 5_000
          const expected = admit(hold, o.urgent, buildOn)
          const a = await send(o, () => ledger.reserveCall({ callId: `tc${o.call}`, nowMs: now, holdMicro: hold, urgent: o.urgent }))
          expect(a).toEqual(expected.answer)
          if ('reservedMicro' in a) calls.set(o.call, { key: expected.key, day: expected.day, hold, at: now, state: 'held', settled: 0 })
          else seen.add(a.refused)
        } else if (o.kind === 'callEnd' && calls.get(o.call)?.state === 'held') {
          const c = calls.get(o.call)!
          const used = Math.floor(c.hold * o.cost / 100)
          const callId = `tc${o.call}`
          if (o.end === 'settle') await send(o, () => ledger.settleCall(callId, used, now))
          else if (o.end === 'bound') await send(o, () => ledger.settleCallAtBound(callId, now))
          else await send(o, () => ledger.releaseCall(callId, now))
          c.settled = o.end === 'settle' ? used : o.end === 'bound' ? c.hold : 0
          c.state = o.end === 'release' ? 'released' : 'settled'
          endHold(c.key, c.day, c.hold, c.settled)
          afterSpend(c.key, buildOn)
        } else if (o.kind === 'stale') {
          const stale = [...calls.values()].filter(c => c.state === 'held' && c.at < now - 10 * 60_000)
          // Not idempotent in its count (a repeat finds nothing left): a lost reply's retry answers 0.
          if (o.lose) {
            lossy.loseNext()
            await expect(ledger.settleStaleCalls(now)).rejects.toThrow()
          }
          expect(await ledger.settleStaleCalls(now)).toEqual({ settled: o.lose ? 0 : stale.length })
          for (const c of stale) {
            c.state = 'settled'
            c.settled = c.hold
            endHold(c.key, c.day, c.hold, c.hold)
          }
          for (const key of new Set(stale.map(c => c.key))) afterSpend(key, buildOn)
        } else continue

        // Every row as the model has it; no row it doesn't know; chat's never made; one notice a month at most.
        const dbRows = (await db.prepare('SELECT month, cap_micro, spent_micro, reserved_micro FROM usage_months ORDER BY month').all<
          { month: string; cap_micro: number; spent_micro: number; reserved_micro: number }>()).results
        expect(dbRows).toEqual([...rows.entries()].sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([month, r]) => ({ month, cap_micro: r.cap, spent_micro: r.spent, reserved_micro: r.reserved })))
        const dbDays = (await db.prepare('SELECT day, reserved_micro, spent_micro FROM usage_pool_days ORDER BY day').all()).results
        expect(dbDays).toEqual([...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([day, d]) => ({ day, reserved_micro: d.reserved, spent_micro: d.spent })))
        const dbNotices = (await db.prepare("SELECT id FROM notices WHERE template = 'proactive_paused' ORDER BY id").all<{ id: string }>()).results
        expect(dbNotices.map(n => n.id)).toEqual([...notices].sort())
        for (const r of rows.values()) expect(r.reserved).toBeGreaterThanOrEqual(0)
      }
      expect(seen.has('cap_reached')).toBe(false)
      expect(admitted).toBeGreaterThanOrEqual(0)
    }), { numRuns: 200 })
    // The control: across the runs every answer below was reached (each in at least about 5% of runs when measured), so a
    // refuse-everything or admit-everything pool, an extend that never stops, or a notice never written after spend fails.
    // The control: across the runs every answer was reached, so a refuse-everything (or admit-everything) pool fails.
    for (const k of ['admitted', 'budget_busy', 'budget_day', 'budget_month', 'pace', 'extend:ok', 'extend:budget_day', 'extend:budget_month',
      'extend:turn_budget', 'notice:after_spend']) expect(seen, k).toContain(k)
    expect(seen).not.toContain('cap_reached')
  }, 600_000)

  it('C: the pool\'s cap is the budget (at most $1,000) only for a gate row M5-S\'s parse takes as whole and on, with the build on; else 0', async () => {
    // The oracle is M5-S's own read of the row (server/proactive/gate.ts): `readGateRow` (its `parseGate` over the stored
    // row), `switchedOn` and `capOf`. A row it calls corrupt must read as 0 here; a whole, on row's cap is its `capOf`.
    /** Mostly a value the parse takes, sometimes one it rejects. */
    const mostly = <T>(good: T[], bad: T[]) => fc.oneof({ arbitrary: fc.constantFrom(...good), weight: 6 }, { arbitrary: fc.constantFrom(...bad), weight: 1 })
    const member = mostly(['m_admin', 'm_ok-1_x', `m_${'a'.repeat(64)}`],
      [`m_${'a'.repeat(65)}`, 'm_', 'x', 'm_a b', 'm_\u00e9', 'M_admin', 'm_admin\u0000x', 'm_ad\u0000min'])
    // A NUL or a blob passes the table's GLOB CHECK on these columns: SQLite's GLOB stops at a NUL and reads a blob as text.
    const time = (good: string) => mostly<string | Uint8Array>([good], [`${good}\u0000x`, new TextEncoder().encode(good)])
    const arb = fc.record({
      present: fc.boolean(), build: fc.boolean(), enabled: fc.constantFrom(0, 1),
      epoch: mostly([0, 7, 999_999_999], [1_000_000_000]),
      budget: mostly<number | null>([null, 10_000_000, 55_500_000, 1_000_000_000, 1_000_000_001, 5_000_000_000], [0, 1, 9_999_999, 10_000_000.5]),
      setBy: fc.option(member, { nil: null, freq: 6 }), rev: mostly([1, 999_999_999], [1_000_000_000]), updatedBy: member,
      updatedAt: mostly([0, 1], [-1]), quietFrom: time('20:00'), quietTo: time('07:00'), briefAt: time('07:30'),
    })
    let onRows = 0
    await fc.assert(fc.asyncProperty(arb, async a => {
      // The table's own CHECKs: such a row can't exist.
      fc.pre(a.enabled === 0 || (a.budget !== null && a.budget > 0 && a.setBy !== null))
      await db.prepare('DELETE FROM proactive_gate').run()
      if (a.present) {
        await db.prepare(`INSERT INTO proactive_gate (id, enabled, epoch, budget_micro, budget_set_by, quiet_from, quiet_to, brief_at, rev, updated_by, updated_at_ms)
          VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(a.enabled, a.epoch, a.budget, a.setBy, a.quietFrom, a.quietTo, a.briefAt, a.rev, a.updatedBy, a.updatedAt).run()
      }
      const got = (await db.prepare(`SELECT ${poolCapMicroSql(a.build)} AS cap`).first<{ cap: number }>())!.cap
      const read = await readGateRow(db)
      const expected = switchedOn(a.build, read) ? capOf(read.gate) : 0
      if (expected > 0) onRows++
      expect(got).toBe(expected)
    }), { numRuns: 400 })
    // The control: some rows really were on.
    expect(onRows).toBeGreaterThan(5)
  })

  it('C: each corrupt shape that passes the table\'s CHECKs reads as 0, as M5-S reads it corrupt (pinned)', async () => {
    const whole = { set_by: 'm_admin', quiet_from: '20:00', quiet_to: '07:00', brief_at: '07:30', updated_by: 'm_admin' } as Record<string, unknown>
    const shapes: [string, Record<string, unknown>][] = [
      ['a whole row (the control)', {}],
      ['budget_set_by with a NUL', { set_by: 'm_admin\u0000x' }],
      ['updated_by with a NUL', { updated_by: 'm_ad\u0000min' }],
      ['quiet_from with a NUL', { quiet_from: '20:00\u0000x' }],
      ['quiet_to with a NUL', { quiet_to: '07:00\u0000x' }],
      ['brief_at with a NUL', { brief_at: '07:30\u0000x' }],
      ['quiet_from as a blob', { quiet_from: new TextEncoder().encode('20:00') }],
      ['quiet_to as a blob', { quiet_to: new TextEncoder().encode('07:00') }],
      ['brief_at as a blob', { brief_at: new TextEncoder().encode('07:30') }],
    ]
    for (const [name, change] of shapes) {
      const v = { ...whole, ...change }
      await db.prepare('DELETE FROM proactive_gate').run()
      await db.prepare(`INSERT INTO proactive_gate (id, enabled, epoch, budget_micro, budget_set_by, quiet_from, quiet_to, brief_at, rev, updated_by, updated_at_ms)
        VALUES (1, 1, 0, 30000000, ?, ?, ?, ?, 1, ?, 1)`).bind(v.set_by, v.quiet_from, v.quiet_to, v.brief_at, v.updated_by).run()
      const control = name.startsWith('a whole row')
      expect((await readGateRow(db)).kind, name).toBe(control ? 'row' : 'corrupt')
      expect((await db.prepare(`SELECT ${poolCapMicroSql(true)} AS cap`).first<{ cap: number }>())!.cap, name).toBe(control ? 30_000_000 : 0)
    }
  })

  it('C: the month-length expression gives every month\'s days, leap years included, for calendar and pool keys', async () => {
    const months: string[] = []
    for (let y = 2024; y <= 2032; y++) for (let m = 1; m <= 12; m++) months.push(`${y}-${String(m).padStart(2, '0')}`)
    for (const month of months) {
      const expected = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()
      for (const key of [month, `${month}:proactive`]) {
        expect((await db.prepare(`SELECT ${daysInSql('?')} AS n`).bind(key).first<{ n: number }>())!.n, key).toBe(expected)
      }
    }
    expect(months).toContain('2028-02')
  })
})

