// Stage 1 M5-D (N62): findings over random poll sequences, on the real D1 in workerd. The oracle is a small model written
// here from N62's rules, with its fingerprints and keys written as literals the code under test never produced. Ways it
// can fail, written down first:
//  1. two rows for one issue (a key made from text, or from the fields, so a changed value makes another row), or one row for
//     two (a key that lower-cases or cuts an entity: `A` and `a` are two things, and so are two 200-character ids);
//  2. `rev` moves when only a field the check doesn't watch moved (a fingerprint over every field), or doesn't move when a
//     watched one did, or moves on an unchanged item;
//  3. an `incomplete` or `failed` poll resolves an open finding that wasn't in it, or so does a poll that dropped a candidate it
//     couldn't keep (its `complete` is then false whatever the script said);
//  4. a finding that came back opens with the old episode, so its set-aside (bound to the episode) hides it for good;
//  5. a finding's id isn't the shape the contract and Today's ids take (`f_`), or isn't the same on every insert;
//  6. the stored fields hold a field the check doesn't watch (raw tool data kept on the row);
//  7. a `nothing` verdict makes a finding, resolves one, or leaves an open one's facts stale (it refreshes them and keeps its
//     verdict); a candidate the cap keeps out is counted as opened or reopened; the cap (3 here, across two checks) is passed.
// Control (same test): a changed watched field bumps `rev` once and moves `prev_fields_json`.
import { fc } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { TodayItemIdSchema } from '../../shared/contract/audit.ts'
import { FindingIdSchema } from '../../shared/contract/findings.ts'
import { applyPoll, findingItemId, findingRowId } from './findings.ts'
import type { Candidate, FindingCheck } from './findings.ts'

const db = env.DB
const CHECK_ID = 'wc_propertyCheck000000000'
const OTHER_CHECK_ID = 'wc_propertyOther0000000AA'
const CHECK: FindingCheck = { id: CHECK_ID, urgent: false, ruleField: 'days', watch: ['note'] }

/** SHA-256 hex, written here so the keys the code under test made are compared with one it didn't. */
const sha = async (text: string): Promise<string> => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('')

interface Row {
  id: string
  dedupe_key: string
  check_id: string
  entity_key: string
  episode: number
  state: string
  fields_json: string
  prev_fields_json: string | null
  fingerprint: string
  rev: number
  last_seen_ms: number
  last_changed_ms: number
  first_seen_ms: number
  verdict: string
}
const rows = async (): Promise<Row[]> => (await db.prepare('SELECT * FROM findings ORDER BY entity_key').all<Row>()).results

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM findings'), db.prepare('DELETE FROM watch_checks')])
  const check = (id: string) => db.prepare(
    `INSERT INTO watch_checks (id, state, name, mode, script, script_hash, tools_json, rule_json, entity, watch_json, every_min, urgent, may_act, enabled, created_at_ms)
     VALUES (?, 'active', 'Low stock', 'threshold', 'x', ?, '["shopify.orders_list"]', '{"field":"days","op":"<","value":7}', 'sku', '["note"]', 60, 0, 0, 1, 1)`,
  ).bind(id, 'a'.repeat(64))
  await db.batch([check(CHECK_ID), check(OTHER_CHECK_ID)])
})

const ENTITIES = ['A', 'a', ' a', 'gid://shopify/ProductVariant/1', 'é', 'x'.repeat(200), `${'x'.repeat(199)}y`] as const
const CAP = 3
const CHECKS: readonly FindingCheck[] = [CHECK, { ...CHECK, id: OTHER_CHECK_ID }]
type Answer = 'tell' | 'ask' | 'act' | 'nothing'
interface Item { entity: string; days: number; note: string; noise: number; verdict: Answer; bad: boolean }
const item = fc.record({
  entity: fc.constantFrom(...ENTITIES), days: fc.integer({ min: 0, max: 3 }), note: fc.constantFrom('n1', 'n2'), noise: fc.integer({ min: 0, max: 1000 }),
  verdict: fc.constantFrom<Answer>('tell', 'tell', 'ask', 'act', 'nothing'), bad: fc.constantFrom(false, false, false, true),
})
const step = fc.record({ check: fc.constantFrom(0, 1), complete: fc.boolean(), items: fc.uniqueArray(item, { selector: i => i.entity, maxLength: 5 }) })
type Step = { check: 0 | 1; complete: boolean; items: Item[] }

/** A `bad` item has a watched field that isn't a short scalar, so the server can't keep it. */
const candidates = (items: readonly Item[]): Candidate[] => items.map(i => ({ entity: i.entity, item: { sku: i.entity, days: i.bad ? { nested: i.noise } : i.days, note: i.note, noise: i.noise, secret: `raw tool text ${i.noise}` } }))
/** What a stored `fields_json` must be for an item: the watched fields only, keys sorted (a literal, not the code's own canonical form). */
const literal = (i: Item): string => `{"days":${i.days},"note":"${i.note}"}`

interface Model { check: number; entity: string; open: boolean; episode: number; fields: string; rev: number; prev: string | null; verdict: string; seen: number; changed: number }

describe('findings over random poll sequences', () => {
  it('one row per key, `rev` exactly when the facts Today shows moved, resolve only on a complete poll with nothing dropped, a new episode on return, the cap across two checks, `nothing` quiet, the counts exact', async () => {
    await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 8 }), async (steps: Step[]) => {
      await db.prepare('DELETE FROM findings').run()
      const model = new Map<string, Model>()
      const open = () => [...model.values()].filter(m => m.open).length
      let now = 1_800_000_000_000
      for (const s of steps) {
        now += 60_000
        const check = CHECKS[s.check]!
        const got = await applyPoll(db, { check, complete: s.complete, candidates: candidates(s.items), verdicts: new Map(s.items.map(i => [i.entity, i.verdict])), nowMs: now, testOpenMax: CAP })

        const valid = s.items.filter(i => !i.bad)
        const dropped = s.items.length - valid.length
        const effective = s.complete && dropped === 0
        const want = { opened: 0, changed: 0, reopened: 0, unchanged: 0, nothing: 0, resolved: 0, dropped, complete: effective }
        if (effective) {
          const here = new Set(valid.map(i => i.entity))
          for (const m of model.values()) {
            if (m.check !== s.check || !m.open || here.has(m.entity)) continue
            Object.assign(m, { open: false, rev: m.rev + 1, changed: now })
            want.resolved++
          }
        }
        for (const i of valid) {
          const key = `${s.check}|${i.entity}`
          const m = model.get(key)
          const lit = literal(i)
          if (m === undefined) {
            if (i.verdict === 'nothing') want.nothing++
            else if (open() < CAP) {
              model.set(key, { check: s.check, entity: i.entity, open: true, episode: 1, fields: lit, rev: 1, prev: null, verdict: i.verdict, seen: now, changed: now })
              want.opened++
            }
          } else if (m.open && m.fields === lit) {
            m.seen = now
            want.unchanged++
          } else if (m.open) {
            if (i.verdict === 'nothing') want.nothing++
            else { m.verdict = i.verdict; want.changed++ }
            Object.assign(m, { prev: m.fields, fields: lit, rev: m.rev + 1, seen: now, changed: now })
          } else if (i.verdict === 'nothing') want.nothing++
          else if (open() < CAP) {
            Object.assign(m, { open: true, episode: m.episode + 1, fields: lit, rev: m.rev + 1, prev: null, verdict: i.verdict, seen: now, changed: now })
            want.reopened++
          }
        }
        expect(got).toEqual(want)
        expect(open(), 'never past the cap').toBeLessThanOrEqual(CAP)

        const stored = await rows()
        expect(stored.length, 'one row per check and entity').toBe(model.size)
        for (const r of stored) {
          const m = model.get(`${CHECKS.findIndex(c => c.id === r.check_id)}|${r.entity_key}`)!
          expect(m, `a row the model never made: ${r.entity_key.slice(0, 8)}`).toBeDefined()
          expect(r.dedupe_key).toBe(await sha(`${r.check_id}|${r.entity_key}`))
          expect(r.id).toBe(await findingRowId(r.dedupe_key))
          expect(FindingIdSchema.safeParse(r.id).success, r.id).toBe(true)
          expect([r.state, r.episode, r.rev, r.fields_json, r.prev_fields_json, r.verdict, r.last_seen_ms, r.last_changed_ms])
            .toEqual([m.open ? 'open' : 'resolved', m.episode, m.rev, m.fields, m.prev, m.verdict, m.seen, m.changed])
          expect(r.fingerprint).toBe(await sha(m.fields))
          expect(r.fields_json).not.toContain('noise')
          expect(r.fields_json).not.toContain('raw tool text')
        }
      }
    }), { numRuns: 60 })
  })

  it('an unwatched field moving, or the script returning the fields in another order, writes only `last_seen_ms`; a watched one moving bumps `rev` once (the control)', async () => {
    const first: Item = { entity: 'A', days: 3, note: 'n1', noise: 1, verdict: 'tell', bad: false }
    const poll = (i: Item, extra: Record<string, unknown> = {}, now = 2_000_000_000_000) =>
      applyPoll(db, { check: CHECK, complete: true, candidates: [{ entity: i.entity, item: { note: i.note, ...extra, days: i.days, noise: i.noise } }], verdicts: new Map([[i.entity, 'tell' as const]]), nowMs: now })
    await poll(first)
    const before = (await rows())[0]!
    await poll({ ...first, noise: 999 }, { unwatched: 'changed too' }, 2_000_000_100_000)
    const after = (await rows())[0]!
    expect({ ...after, last_seen_ms: 0 }).toEqual({ ...before, last_seen_ms: 0 })
    expect(after.last_seen_ms).toBe(2_000_000_100_000)
    // Control: the watched field moved.
    await poll({ ...first, days: 1 }, {}, 2_000_000_200_000)
    const moved = (await rows())[0]!
    expect([moved.rev, moved.fields_json, moved.prev_fields_json, moved.last_changed_ms]).toEqual([2, '{"days":1,"note":"n1"}', '{"days":3,"note":"n1"}', 2_000_000_200_000])
  })

  it('an entity is kept as given: `A` and `a`, and two 200-character ids that differ in the last character, are four findings', async () => {
    const entities = ['A', 'a', 'x'.repeat(200), `${'x'.repeat(199)}y`]
    await applyPoll(db, { check: CHECK, complete: true, candidates: entities.map(e => ({ entity: e, item: { days: 1, note: 'n' } })), verdicts: new Map(entities.map(e => [e, 'tell' as const])), nowMs: 1 })
    expect((await rows()).map(r => r.entity_key).sort()).toEqual([...entities].sort())
  })

  it('the same entity under two checks is two findings (the key holds the check)', async () => {
    const other: FindingCheck = { ...CHECK, id: OTHER_CHECK_ID }
    const c = [{ entity: 'A', item: { days: 1, note: 'n' } }]
    for (const check of [CHECK, other]) await applyPoll(db, { check, complete: true, candidates: c, verdicts: new Map([['A', 'tell' as const]]), nowMs: 1 })
    const got = await rows()
    expect(got.map(r => r.check_id).sort()).toEqual([CHECK_ID, OTHER_CHECK_ID])
    expect(new Set(got.map(r => r.dedupe_key)).size).toBe(2)
    // A complete poll of one check never resolves the other's.
    await applyPoll(db, { check: CHECK, complete: true, candidates: [], verdicts: new Map(), nowMs: 2 })
    expect(Object.fromEntries((await rows()).map(r => [r.check_id, r.state]))).toEqual({ [CHECK_ID]: 'resolved', [OTHER_CHECK_ID]: 'open' })
  })
})

describe('ids', () => {
  it('Today shows a finding under a `p_` id that is the same for every rev of one episode, new for a new episode, and never `f_`', async () => {
    const key = await sha(`${CHECK_ID}|A`)
    const one = await findingItemId(key, 1)
    expect(one).toMatch(/^p_[A-Za-z0-9_-]{22}$/)
    expect(TodayItemIdSchema.safeParse(one).success).toBe(true)
    expect(await findingItemId(key, 1)).toBe(one)
    expect(await findingItemId(key, 2)).not.toBe(one)
    expect(await findingItemId(await sha(`${CHECK_ID}|B`), 1)).not.toBe(one)
    expect(await findingRowId(key)).toBe(await findingRowId(key))
    expect(await findingRowId(key)).toMatch(/^fd_[A-Za-z0-9_-]{22}$/)
    expect((await findingRowId(key)).startsWith('f_')).toBe(false)
  })
})
