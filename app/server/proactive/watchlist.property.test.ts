// Stage 1 M5-W (N56): the watchlist's store against a model, over random sequences of suggestions, accepts, edits, declines
// and removals, each at the revision just read. A differential test: the model is the plan's rules written again from
// scratch (20 waiting, 10 active, 150 planned polls a day over the enabled active checks, the five states and who may
// move where), and the store must answer every call as the model says. Ways it can fail, written first:
//  1. a call the model refuses (a cap, a wrong state) succeeds, or one it allows is refused, or the reason differs;
//  2. after any call the counts pass a cap, a `rev` moves without a change (or doesn't move with one), or a state moves
//     where the rules have no edge;
//  3. a check's script, hash, rule, entity or tools ever change after the suggestion.
import { env } from 'cloudflare:workers'
import fc from 'fast-check'
import { beforeAll, describe, expect, it } from 'vitest'
import type { WatchDefinition } from '../../shared/contract/watchlist.ts'
import { openStores } from '../db/stores.ts'
import { person, reqId } from '../db/test-support.ts'
import { plannedPolls, watchlistStore } from './watchlist.ts'
import type { WriteOutcome } from './watchlist.ts'

const db = env.DB
const NOW = 1_800_000_000_000
const store = watchlistStore({ db })
let admin: string

beforeAll(async () => {
  const stores = openStores(env)
  const id = Math.random().toString(36).slice(2, 8)
  admin = await person(stores, { email: `prop-${id}@example.test`, subject: `prop-${id}`, role: 'admin' })
})

type State = 'suggested' | 'active' | 'declined' | 'removed'
interface Model { id: string; state: State; every: number; enabled: boolean; urgent: boolean; rev: number; script: string }

const EVERY = fc.constantFrom(30, 45, 60, 120, 240, 720, 1440)
type Op =
  | { op: 'suggest'; every: number }
  | { op: 'accept'; i: number; every: number | undefined; enabled: boolean | undefined }
  | { op: 'update'; i: number; every: number | undefined; enabled: boolean | undefined; urgent: boolean | undefined }
  | { op: 'decline'; i: number }
  | { op: 'remove'; i: number }
const OP: fc.Arbitrary<Op> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ op: fc.constant('suggest' as const), every: EVERY }) },
  { weight: 4, arbitrary: fc.record({ op: fc.constant('accept' as const), i: fc.nat(40), every: fc.option(EVERY, { nil: undefined }), enabled: fc.option(fc.boolean(), { nil: undefined }) }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant('update' as const), i: fc.nat(40), every: fc.option(EVERY, { nil: undefined }), enabled: fc.option(fc.boolean(), { nil: undefined }), urgent: fc.option(fc.boolean(), { nil: undefined }) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('decline' as const), i: fc.nat(40) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('remove' as const), i: fc.nat(40) }) },
)

const CAPS = { suggested: 20, active: 10, polls: 150 }
/** What the model says a call does: the new row, or the refusal's reason. */
type Verdict = { ok: true } | { reason: string }

const planned = (rows: Model[], except?: string) => rows.filter(r => r.state === 'active' && r.enabled && r.id !== except).reduce((n, r) => n + plannedPolls(r.every), 0)

function modelAccept(rows: Model[], m: Model, every: number, enabled: boolean): Verdict {
  if (m.state === 'removed') return { reason: 'removed' }
  if (m.state !== 'suggested') return { reason: 'not_suggested' }
  if (rows.filter(r => r.state === 'active').length >= CAPS.active) return { reason: 'too_many_active' }
  if (enabled && planned(rows) + plannedPolls(every) > CAPS.polls) return { reason: 'too_many_polls' }
  return { ok: true }
}

const def = (every: number, n: number): WatchDefinition => ({
  name: `check ${n}`, script: `return { complete: true, items: [], n: ${n} }`, mode: n % 2 === 0 ? 'threshold' : 'triage',
  rule: { field: 'daysOfStock', op: '<', value: n }, entity: 'variantId', watch: ['title'], every, urgent: false,
})

function verdictOf(o: WriteOutcome): Verdict {
  if ('ok' in o) return { ok: true }
  if ('notFound' in o) return { reason: 'not_found' }
  return { reason: o.reason ?? 'stale' }
}

/** Sequences that reach each cap on purpose, so a green run is never one that never met a cap (the random ones rarely do). */
const reaching: Op[][] = [
  // 21 suggestions: the 21st is refused.
  Array.from({ length: 21 }, () => ({ op: 'suggest', every: 1440 }) as Op),
  // 11 suggestions at one a day, all accepted in turn: the 11th accept is `too_many_active`; then an edit, a decline and a removal.
  [...Array.from({ length: 11 }, () => ({ op: 'suggest', every: 1440 }) as Op), ...Array.from({ length: 11 }, (_, i) => ({ op: 'accept', i, every: undefined, enabled: undefined }) as Op),
    { op: 'update', i: 0, every: 30, enabled: undefined, urgent: true }, { op: 'decline', i: 10 }, { op: 'remove', i: 0 }, { op: 'accept', i: 10, every: undefined, enabled: undefined }],
  // Four checks every 30 minutes: the 4th accept is `too_many_polls`; turned off it fits; turned on again it doesn't.
  [...Array.from({ length: 4 }, () => ({ op: 'suggest', every: 30 }) as Op), ...Array.from({ length: 4 }, (_, i) => ({ op: 'accept', i, every: undefined, enabled: undefined }) as Op),
    { op: 'accept', i: 3, every: undefined, enabled: false }, { op: 'update', i: 3, every: undefined, enabled: true, urgent: undefined }, { op: 'update', i: 2, every: 45, enabled: undefined, urgent: undefined },
    { op: 'update', i: 3, every: undefined, enabled: true, urgent: undefined }],
]

describe('the store against the model (failures 1 to 3)', () => {
  it('answers every call as the model does, and never passes a cap or moves what is pinned', async () => {
    await fc.assert(fc.asyncProperty(fc.array(OP, { minLength: 1, maxLength: 28 }), async ops => {
      await db.batch([db.prepare('DELETE FROM watch_checks'), db.prepare("DELETE FROM notices WHERE id LIKE 'ws_%'")])
      const rows: Model[] = []
      const pinned = new Map<string, Record<string, unknown>>()
      let n = 0
      const pick = (i: number) => (rows.length === 0 ? undefined : rows[i % rows.length])
      for (const o of ops) {
        const at = { actorId: admin, requestId: reqId(), nowMs: NOW + n }
        if (o.op === 'suggest') {
          n += 1
          const waiting = rows.filter(r => r.state === 'suggested').length
          const made = await store.suggest(def(o.every, n), ['orders_search'], { ...at, chatId: `c_${n}` })
          if (waiting >= CAPS.suggested) {
            expect(made, `suggest over the cap`).toEqual({ refused: 'too_many_suggested' })
          } else {
            if (!('ok' in made)) throw new Error('suggest refused under the cap')
            expect(made.ok).toMatchObject({ state: 'suggested', enabled: false, rev: 1 })
            rows.push({ id: made.ok.id, state: 'suggested', every: o.every, enabled: false, urgent: false, rev: 1, script: made.ok.script! })
          }
        } else {
          const m = pick(o.i)
          if (!m) continue
          if (o.op === 'accept') {
            const every = o.every ?? m.every
            const enabled = o.enabled ?? true
            const want = modelAccept(rows, m, every, enabled)
            const hash = (await store.get(m.id))!.scriptHash
            const got = verdictOf(await store.accept(m.id, { scriptHash: hash, ifRev: m.rev, every: o.every, enabled: o.enabled }, at))
            expect(got, `accept ${o.i}`).toEqual(want)
            if ('ok' in want) { m.state = 'active'; m.every = every; m.enabled = enabled; m.rev += 1 }
          } else if (o.op === 'decline') {
            const want: Verdict = m.state === 'suggested' ? { ok: true } : { reason: m.state === 'removed' ? 'removed' : 'not_suggested' }
            expect(verdictOf(await store.decline(m.id, m.rev, at)), `decline ${o.i}`).toEqual(want)
            if ('ok' in want) { m.state = 'declined'; m.rev += 1 }
          } else if (o.op === 'remove') {
            const want: Verdict = m.state === 'removed' ? { reason: 'removed' } : { ok: true }
            expect(verdictOf(await store.remove(m.id, m.rev, at)), `remove ${o.i}`).toEqual(want)
            if ('ok' in want) { m.state = 'removed'; m.enabled = false; m.rev += 1 }
          } else {
            const every = o.every ?? m.every
            const enabled = o.enabled ?? m.enabled
            const urgent = o.urgent ?? m.urgent
            const body = { ifRev: m.rev, ...(o.every !== undefined ? { every: o.every } : {}), ...(o.enabled !== undefined ? { enabled: o.enabled } : {}), ...(o.urgent !== undefined ? { urgent: o.urgent } : {}) }
            if (Object.keys(body).length === 1) continue
            let want: Verdict
            let moves = false
            if (m.state !== 'active') want = { reason: m.state === 'removed' ? 'removed' : 'not_active' }
            else if (every === m.every && enabled === m.enabled && urgent === m.urgent) want = { ok: true }
            else if (enabled && planned(rows, m.id) + plannedPolls(every) > CAPS.polls) want = { reason: 'too_many_polls' }
            else { want = { ok: true }; moves = true }
            expect(verdictOf(await store.update(m.id, body, at)), `update ${o.i}`).toEqual(want)
            if (moves) { m.every = every; m.enabled = enabled; m.urgent = urgent; m.rev += 1 }
          }
        }
        // After every call: the store's rows are the model's, the caps hold, and what was pinned hasn't moved.
        const stored = (await db.prepare('SELECT id, state, every_min, enabled, urgent, rev, script, script_hash, tools_json, rule_json, entity, mode FROM watch_checks').all<Record<string, unknown>>()).results
        expect(stored).toHaveLength(rows.length)
        for (const r of rows) {
          const s = stored.find(x => x.id === r.id)!
          expect(s, r.id).toMatchObject({ state: r.state, every_min: r.every, enabled: r.enabled ? 1 : 0, urgent: r.urgent ? 1 : 0, rev: r.rev })
          const fixed = { script: s.script, script_hash: s.script_hash, tools_json: s.tools_json, rule_json: s.rule_json, entity: s.entity, mode: s.mode }
          if (!pinned.has(r.id)) pinned.set(r.id, fixed)
          expect(fixed, `pinned ${r.id}`).toEqual(pinned.get(r.id))
        }
        expect(rows.filter(r => r.state === 'suggested').length).toBeLessThanOrEqual(CAPS.suggested)
        expect(rows.filter(r => r.state === 'active').length).toBeLessThanOrEqual(CAPS.active)
        expect(planned(rows)).toBeLessThanOrEqual(CAPS.polls)
        const list = await store.list({ scripts: false })
        expect(list.plannedPollsPerDay).toBe(planned(rows))
      }
    }), { numRuns: 25, examples: reaching.map(o => [o] as [Op[]]) })
  }, 120_000)
})
