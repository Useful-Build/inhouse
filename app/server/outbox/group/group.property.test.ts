// The whole fix's property suite: random cards of 2 to 5 steps (single actions, batches, a connected tool's write), a tool that
// answers each call its own way, and answers, sends, crashes, sweeps, Pauses, the clock and a person's word on an unclear step in
// any order, on real D1. A crash is the process gone at the n-th D1 call of a send, a sweep or an answer: nothing after it
// runs, whatever was asked for before it. Invariants, written before the code:
//  G1. no call before the card's approval, none for one that a Pause or a No has since taken back, and none for a step claimed
//      more than the approval's age after the later of the yes and the end of the step before it;
//  G2. no step is called while an earlier one hasn't done what was approved (the fake tool reads the group at call time);
//  G3. no call twice: one a step, one an item, and a step that made one never waits or is queued again;
//  G4. nothing after a stop: once a step ended failed, unclear or with its tool's own error, no later one is ever called;
//  G5. no step stays queued behind one that stopped, at any moment, a crash's included;
//  G6. a step that made no call is never `sent`, and one the tool was never asked for is never `failed`, unless a person said so
//      of one that crashed before anyone knew;
//  G7. a group is answered whole: its steps are all waiting, or none is, at every moment; and once one ran, none waits again;
//  G8. the crash is the only thing that ever leaves work behind: after it, the sweep and the task alone bring every approved
//      group to an end;
//  G9. a step counts as done exactly when all that was approved was done: never one that did only part of it, before or after a
//      person has seen that, and a card is "sent" only when every step is; what needs a person's word is what nobody knows.
import { fc } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { floorAt, runs } from '../../../shared/testing/prop-runs.ts'
import { plantFault } from '../../testing/planted-faults.ts'
import { seedRandom, seededRandomForFile } from '../../testing/seeded-random.ts'
import { sendAction } from '../dispatch.ts'
import { syncGate } from '../gate.ts'
import { sweepOutbox } from '../sweep.ts'
import { ADMIN, fresh, notices, PART_HELD } from '../test-support.ts'
import { timing } from '../timing.ts'
import type { OutboxActionRow } from '../types.ts'
import { cardRow, stepsOfOne } from './read.ts'
import { askSteps, FIX, fixWorld, note, port, rowsOf, stepHub, tag } from './test-support.ts'
import type { StepMode } from './test-support.ts'

declare global {
  var __INHOUSE_HUB_TEST__: boolean
}
globalThis.__INHOUSE_HUB_TEST__ = false

const db = plantFault(env.DB)
seededRandomForFile('server/outbox/group/group.property.test.ts')
const T0 = 1_800_000_000_000
const AN_ADMIN = { memberId: ADMIN, role: 'admin' as const }

type Kind = 'single' | 'batch' | 'mcp'
type Move =
  | { k: 'answer'; choice: 'approve' | 'deny'; stale: boolean; crashAt: number }
  | { k: 'send'; crashAt: number; passes: number }
  | { k: 'sweep'; crashAt: number }
  | { k: 'tick'; ms: number }
  | { k: 'pause'; hookFails: boolean }
  | { k: 'late'; answer: 'ok' | 'no' | 'part' }
  | { k: 'resolve'; outcome: 'sent' | 'failed' }

const YES: Move = { k: 'answer', choice: 'approve', stale: false, crashAt: 0 }

const crashAt = fc.oneof({ weight: 3, arbitrary: fc.constant(0) }, { weight: 2, arbitrary: fc.integer({ min: 1, max: 14 }) })
const moveArb: fc.Arbitrary<Move> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ k: fc.constant('answer' as const), choice: fc.constantFrom('approve' as const, 'approve' as const, 'approve' as const, 'deny' as const), stale: fc.constantFrom(false, false, false, true), crashAt }) },
  { weight: 12, arbitrary: fc.record({ k: fc.constant('send' as const), crashAt, passes: fc.integer({ min: 1, max: 6 }) }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('sweep' as const), crashAt }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('tick' as const), ms: fc.constantFrom(1_000, 31_000, timing().staleSendingMs, timing().approvalMaxAgeMs) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('pause' as const), hookFails: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('late' as const), answer: fc.constantFrom('ok' as const, 'no' as const, 'part' as const) }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('resolve' as const), outcome: fc.constantFrom('sent' as const, 'failed' as const) }) },
)
const modeArb = fc.oneof(
  { weight: 9, arbitrary: fc.constantFrom<StepMode>('ok', 'ok', 'ok', 'already', 'already_held') },
  // `part` comes up most: it's the start of the rarest thing counted below, a step done in part that a person then marks as seen.
  { weight: 5, arbitrary: fc.constantFrom<StepMode>('no', 'nothing_to_hold', 'unknown', 'throw', 'hang', 'toolError', 'part', 'part', 'part', 'part', 'part') },
)
interface Case { kinds: Kind[]; modes: StepMode[]; moves: Move[] }
const caseArb: fc.Arbitrary<Case> = fc.record({
  kinds: fc.array(fc.constantFrom<Kind>('single', 'single', 'single', 'batch', 'mcp'), { minLength: 2, maxLength: 5 }),
  // In some cases no tool says no, so whole fixes get done; in the rest something usually goes wrong.
  modes: fc.oneof({ weight: 1, arbitrary: fc.constant(Array<StepMode>(12).fill('ok')) }, { weight: 2, arbitrary: fc.array(modeArb, { minLength: 12, maxLength: 12 }) }),
  // Half the cases open with a plain yes. Most random orders never give one that stands, so nothing is sent and what follows
  // a call hardly comes up, least of all a step done in part and then seen.
  moves: fc.tuple(fc.boolean(), fc.array(moveArb, { minLength: 3, maxLength: 14 })).map(([yesFirst, moves]) => (yesFirst ? [YES, ...moves] : moves)),
})

/** The process gone: every D1 call from the n-th on never happens. 0: never. */
class Crash extends Error {}
function crashing(real: D1Database, n: number): D1Database {
  if (n === 0) return real
  let calls = 0
  const step = () => { if (++calls >= n) throw new Crash() }
  const inner = new WeakMap<object, D1PreparedStatement>()
  const wrap = (st: D1PreparedStatement): D1PreparedStatement => {
    const proxy = new Proxy(st, {
      get(t, key) {
        if (key === 'bind') return (...v: unknown[]) => wrap(t.bind(...v))
        const v = Reflect.get(t, key) as unknown
        if (typeof v !== 'function') return v
        return (...a: unknown[]) => {
          if (key === 'first' || key === 'all' || key === 'run' || key === 'raw') step()
          return (v as (...x: unknown[]) => unknown).apply(t, a)
        }
      },
    })
    inner.set(proxy, st)
    return proxy
  }
  return new Proxy(real, {
    get(t, key) {
      if (key === 'prepare') return (sql: string) => wrap(t.prepare(sql))
      if (key === 'batch') return async (stmts: D1PreparedStatement[]) => { step(); return t.batch(stmts.map(s => inner.get(s) ?? s)) }
      const v = Reflect.get(t, key) as unknown
      return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v
    },
  })
}

/** Runs `work`, swallowing the crash it was told to have and nothing else. */
async function crashed(work: () => Promise<unknown>): Promise<void> {
  try {
    await work()
  } catch (err) {
    for (let e: unknown = err; e instanceof Error; e = e.cause) if (e instanceof Crash) return
    throw err
  }
}

interface Item { action_id: string; n: number; state: string; already: number; part: number }
const did = (r: OutboxActionRow, items: Item[]): boolean => {
  const said = r.result_json === null ? {} : JSON.parse(r.result_json) as { already?: true; already_held?: true; toolError?: true; part?: object }
  if (r.kind === 'batch') return ['sent', 'failed'].includes(r.state) && items.length > 0 && items.every(i => (i.state === 'sent' && i.part === 0) || i.already === 1)
  return (r.state === 'sent' && !said.toolError && !said.part) || (r.state === 'failed' && (said.already === true || said.already_held === true))
}

/** What the cases reached, for the floors below. */
const reached = { allDone: 0, stopped: 0, lapsedWhole: 0, partSeen: 0 }

async function runCase({ kinds, modes, moves }: Case): Promise<void> {
  seedRandom(JSON.stringify({ kinds, modes, moves }))
  await fixWorld(db)
  let now = T0
  const object = { paused: false, pauseGen: 0 }
  const problems: string[] = []
  const told = notices()
  const late: Promise<void>[] = []
  const proposed = kinds.map((k, i) => (k === 'mcp' ? note(`note ${i}`) : tag(k === 'batch' ? [1, 2, 3, 4].map(o => o + i * 10) : [i * 10 + 1], `t${i}`)))
  const made = await askSteps(db, () => now, proposed, { asker: AN_ADMIN })
  if (made.outcome !== 'waiting') throw new Error(made.outcome === 'refused' ? made.text : made.outcome)
  const id = made.action.id
  /** Whether a person's yes stands now: given, and no Pause since. */
  let yes = false
  let stopped = false
  let n = 0
  const hub = stepHub(db, () => modes[n++ % modes.length]!, async req => {
    if (!yes) problems.push('G1: a call with no approval that stands')
    const steps = await rowsOf(db, id)
    const at = steps.findIndex(s => s.id === req.actionId)
    const from = Math.max(steps[at]!.approved_at_ms!, ...steps.slice(0, at).map(s => s.final_at_ms ?? 0))
    if (steps[at]!.claimed_at_ms! - from >= timing().approvalMaxAgeMs) problems.push(`G1: step ${at + 1} claimed ${steps[at]!.claimed_at_ms! - from} ms after its approval's age began`)
    if (stopped) problems.push('G4: a call after a stop')
  })

  const check = async (after: string) => {
    const rows = await rowsOf(db, id)
    const items = (await db.prepare("SELECT action_id, n, state, COALESCE(json_extract(result_json, '$.already'), json_extract(result_json, '$.already_held'), 0) AS already, json_extract(result_json, '$.part') IS NOT NULL AS part FROM outbox_items WHERE chat_id = ?").bind(FIX).all<Item>()).results
    const done = rows.map(r => did(r, items.filter(i => i.action_id === r.id)))
    const stop = rows.findIndex((r, i) => !done[i] && ['sent', 'failed', 'needs_check'].includes(r.state))
    if (stop >= 0) {
      stopped = true
      if (rows.slice(stop + 1).some(r => ['approved', 'sending', 'waiting'].includes(r.state))) problems.push(`G5 (${after}): a step still queued behind a stopped one: ${rows.map(r => r.state)}`)
    }
    const waiting = rows.filter(r => r.state === 'waiting').length
    if (waiting !== 0 && waiting !== rows.length) problems.push(`G7 (${after}): part of the group waits: ${rows.map(r => r.state)}`)
    for (const [i, r] of rows.entries()) {
      const calls = hub.calls.filter(c => c.actionId === r.id)
      if (['sent', 'failed'].includes(r.state) && calls.length === 0 && r.resolved_by === null) problems.push(`G6 (${after}): step ${i + 1} ${r.state} with no call`)
      if (['waiting', 'approved'].includes(r.state) && calls.length > 0) problems.push(`G3 (${after}): step ${i + 1} is ${r.state} again after its call`)
      const each = new Map<number, number>()
      for (const c of calls) each.set(c.item ?? 0, (each.get(c.item ?? 0) ?? 0) + 1)
      if ([...each.values()].some(k => k > 1)) problems.push(`G3 (${after}): step ${i + 1} called twice`)
    }
    for (const [i, s] of (await stepsOfOne(db, id)).entries()) {
      if ((s.done === 1) !== done[i]) problems.push(`G9 (${after}): step ${i + 1}, ${s.state} with ${s.result_json}, reads as ${s.done ? '' : 'not '}done`)
      const own = items.filter(it => it.action_id === s.id)
      const open = s.kind === 'batch' ? own.some(it => it.state === 'needs_check' && it.part === 0) : !s.result_json?.includes('"part"')
      if ((s.unclear === 1) !== (s.state === 'needs_check' && open)) problems.push(`G9 (${after}): step ${i + 1}, ${s.state} with ${s.result_json}, reads as ${s.unclear ? '' : 'not '}unclear`)
    }
    if (((await cardRow(db, id))!.state === 'sent') !== done.every(Boolean)) problems.push(`G9 (${after}): the card's state with ${rows.map(r => r.state)}`)
    if (rows[0]!.state === 'waiting' && rows[0]!.lapsed_reason !== null) reached.lapsedWhole++
    return { rows, done }
  }
  const sync = () => syncGate({ db, state: () => ({ ...object }), nowMs: now, requestId: fresh('sync'), notify: told.notify })
  /** The card's task, run again as often as it asks, up to `passes`; a crash ends it, and what it asked for is lost. */
  const send = async (at: number, passes: number) => {
    const d1 = crashing(db, at)
    for (let more = true, i = 0; more && i < passes; i++) {
      more = false
      await sendAction(id, {
        db: d1, nowMs: now, hub: hub.gateway, notify: told.notify, requestId: fresh('send'), again: () => { more = true }, timeoutMs: 1,
        gate: { get paused() { return object.paused }, get pauseGen() { return object.pauseGen } }, onLate: p => late.push(p),
      })
    }
  }
  /** A person's word on an unclear step, or on the first unclear item of a batch. */
  const settle = async (step: OutboxActionRow, outcome: 'sent' | 'failed') => {
    const item = step.kind === 'single' ? null
      : await db.prepare("SELECT n, result_json FROM outbox_items WHERE action_id = ? AND state = 'needs_check' ORDER BY n LIMIT 1").bind(step.id).first<{ n: number; result_json: string | null }>()
    const part = (item ?? step).result_json?.includes('"part"') === true
    const said = await port(db, () => now).resolve(AN_ADMIN, step.id, { outcome, ifRev: step.rev, ...(item ? { item: item.n } : {}) })
    // Part of it was done, so "it didn't go out" is refused: it can only be seen.
    if (part && outcome === 'failed') expect(said).toEqual({ refused: { code: 'invalid' } })
    else expect(said).toHaveProperty('action')
    if (part && outcome === 'sent') reached.partSeen++
  }
  const sweep = (at: number) => sweepOutbox({ db: crashing(db, at), nowMs: now, state: () => ({ ...object }), scheduler: { ensure: () => {} }, notify: told.notify, requestId: fresh('sweep') })

  for (const m of moves) {
    switch (m.k) {
      case 'answer': {
        const card = (await cardRow(db, id))!
        const before = (await rowsOf(db, id)).map(r => r.state)
        await crashed(() => port(crashing(db, m.crashAt), () => now).answer(AN_ADMIN, id, { choice: m.choice, ifRev: m.stale ? card.rev - 1 : card.rev, steps: kinds.length }))
        const rows = await rowsOf(db, id)
        if (rows.every(r => r.state === 'approved') && card.state === 'waiting') yes = true
        if (m.stale && rows.some((r, i) => r.state !== before[i])) problems.push('a stale answer changed a step')
        break
      }
      case 'send': await crashed(() => send(m.crashAt, m.passes)); break
      case 'sweep': await crashed(() => sweep(m.crashAt)); break
      case 'tick': now += m.ms; break
      case 'pause':
        object.paused = !object.paused
        object.pauseGen++
        yes = false
        if (!m.hookFails) await sync()
        break
      case 'late':
        hub.release(m.answer === 'ok' ? { ok: true, value: { ref: 'late' } } : m.answer === 'part' ? PART_HELD : { ok: false, error: { code: 'upstream_rejected', message: 'refused' }, sent: 'no' })
        await Promise.all(late.splice(0))
        break
      case 'resolve': {
        const step = (await rowsOf(db, id)).find(r => r.state === 'needs_check')
        if (step) await settle(step, m.outcome)
        break
      }
    }
    await check(m.k)
    if ((await cardRow(db, id))!.state === 'waiting') yes = false
    if (problems.length > 0) break
  }

  // G8: whatever crashed, the sweep and the task alone end every group that was approved.
  if (problems.length === 0) {
    if (object.paused) { object.paused = false; object.pauseGen++; yes = false }
    await sync()
    for (let i = 0; i < 4; i++) {
      await send(0, 40)
      now += timing().staleSendingMs
      await sweep(0)
      await check('the end')
    }
    // A person settles whatever is still unclear, and has seen every part.
    for (let step = (await stepsOfOne(db, id)).find(s => s.state === 'needs_check'); step; step = (await stepsOfOne(db, id)).find(s => s.state === 'needs_check')) {
      await settle(step, 'sent')
      await check('the end, seen')
    }
    const { rows, done } = await check('the end')
    if (rows.some(r => ['approved', 'sending'].includes(r.state))) problems.push(`G8: left behind: ${rows.map(r => r.state)}`)
    if (done.every(Boolean)) reached.allDone++
    else if (stopped) reached.stopped++
  }
  hub.release({ ok: true, value: { ref: 'late' } })
  await Promise.all(late)
  expect([...problems, ...hub.violations.map(v => `G2: ${v}`)]).toEqual([])
}

const OK: StepMode[] = Array<StepMode>(12).fill('ok')

describe('a whole fix, under any order of things', () => {
  // Every D1 call of an answer, of one full run of the task and of the sweep after it, each as the one it crashes at.
  it.each(Array.from({ length: 24 }, (_, i) => i + 1))('a crash at D1 call %i of the answer, the task and the sweep', async at => {
    for (const modes of [OK, ['ok', 'no', ...OK], ['ok', 'unknown', ...OK], ['ok', 'part', ...OK]] as StepMode[][]) {
      for (const kinds of [['single', 'single', 'single'], ['single', 'batch', 'mcp']] as Kind[][]) {
        await runCase({ kinds, modes, moves: [{ ...YES, crashAt: at }, YES, { k: 'send', crashAt: at, passes: 40 }, { k: 'sweep', crashAt: at }, { k: 'send', crashAt: 0, passes: 40 }, { k: 'resolve', outcome: 'sent' }, { k: 'send', crashAt: 0, passes: 40 }] })
      }
    }
  })

  it('holds G1 to G9 for random cards, tools and orders', async () => {
    Object.assign(reached, { allDone: 0, stopped: 0, lapsedWhole: 0, partSeen: 0 })
    const ran = runs('outbox.group')
    await fc.assert(fc.asyncProperty(caseArb, runCase), { numRuns: ran })
    // The draws really got to what they are about (the fixed cases above always do).
    const floor = floorAt(3, 150, ran)
    if (floor !== null) for (const [what, n] of Object.entries(reached)) expect(n, `${what} in ${ran} runs (floor ${floor})`).toBeGreaterThan(floor)
  }, 120_000)
})
