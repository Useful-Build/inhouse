// Stage 1 M5-A: the watchlist's shapes (shared/contract/watchlist.ts, N56 and N60). Ways they can go wrong, written first:
//  1. a suggestion takes a name, script, interval or field list outside N56's bounds, so a check the caps would refuse is stored;
//  2. an Admin's accept or edit can change the script or its tools, or accepts without the script's hash;
//  3. a rule takes a comparison, a field path or a value N60 doesn't define (`changed`, `a.b`, an object);
//  4. a Member's view carries the script (the shape must allow its absence) or a check's tools are unbounded;
//  5. a poll's answer takes more than 200 items or a shape that isn't `{ complete, items }`.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import {
  AcceptWatchBodySchema, PollResultSchema, UpdateWatchBodySchema, WATCH_LIMITS, WATCH_MODES, WATCH_OPS, WATCH_STATES, WATCH_STATUSES, WatchCheckIdSchema,
  WatchCheckSchema, WatchDefinitionSchema, WatchRevBodySchema, WatchRuleSchema, WatchlistAnswerSchema,
} from './watchlist.ts'

const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) => schema.safeParse(v).success
const id = 'wc_AAAAAAAAAAAAAAAAAAAAAA'
const hash = 'ab'.repeat(32)
const at = { iso: '2026-11-30T08:00:00.000Z', ms: Date.UTC(2026, 10, 30, 8) }
const definition = {
  name: 'Top sellers running low', script: 'return { complete: true, items: [] }', mode: 'triage', rule: { field: 'days_of_stock', op: '<', value: 7 },
  entity: 'sku', watch: ['days_of_stock', 'on_hand'], every: 120, urgent: false,
}
const check = {
  id, rev: 1, state: 'active', name: definition.name, mode: 'triage', rule: definition.rule, entity: 'sku', watch: definition.watch, every: 120, urgent: false,
  mayAct: false, enabled: true, tools: ['orders_search'], scriptHash: hash, suggestedBy: 'm_0123456789abcdef0123456789abcdef', acceptedBy: null, acceptedAt: null,
  lastPolled: null, nextDue: null, lastStatus: null,
}

describe('a suggestion stays inside N56 (failure 1)', () => {
  it('takes a well-formed one, and the limits are N56\'s', () => {
    expect(ok(WatchDefinitionSchema, definition)).toBe(true)
    expect(WATCH_LIMITS).toMatchObject({ nameMax: 140, scriptMax: 8000, watchFieldsMax: 8, valueMax: 200, toolsMax: 100, itemsMax: 200, entityMax: 200 })
  })
  test.prop([fc.integer({ min: 30, max: 1440 })])('takes every interval from 30 to 1,440 minutes', every => {
    expect(ok(WatchDefinitionSchema, { ...definition, every })).toBe(true)
  })
  test.prop([fc.oneof(fc.integer({ min: -100, max: 29 }), fc.integer({ min: 1441, max: 100_000 }), fc.double({ min: 30, max: 1440, noInteger: true }))])('refuses every other interval', every => {
    expect(ok(WatchDefinitionSchema, { ...definition, every })).toBe(false)
  })
  test.prop([fc.integer({ min: 0, max: 180 })])('the name is 1 to 140 characters', n => {
    expect(ok(WatchDefinitionSchema, { ...definition, name: 'n'.repeat(n) })).toBe(n >= 1 && n <= 140)
  })
  test.prop([fc.integer({ min: 0, max: 8040 })])('the script is 1 to 8,000 characters', n => {
    expect(ok(WatchDefinitionSchema, { ...definition, script: 's'.repeat(n) })).toBe(n >= 1 && n <= 8000)
  })
  test.prop([fc.integer({ min: 0, max: 14 })])('at most 8 watched fields, each once', n => {
    const watch = Array.from({ length: n }, (_, i) => `field_${i}`)
    expect(ok(WatchDefinitionSchema, { ...definition, watch })).toBe(n <= 8)
  })
  it('refuses a repeated watched field, a field that is not an identifier, an unknown mode and an extra key', () => {
    expect(ok(WatchDefinitionSchema, { ...definition, watch: ['a', 'a'] })).toBe(false)
    for (const field of ['a.b', '1a', 'a b', 'a-b', '', 'x'.repeat(65), 'a[0]', '$a']) {
      expect(ok(WatchDefinitionSchema, { ...definition, entity: field }), field).toBe(false)
      expect(ok(WatchDefinitionSchema, { ...definition, watch: [field] }), field).toBe(false)
    }
    expect(ok(WatchDefinitionSchema, { ...definition, mode: 'act' })).toBe(false)
    expect(ok(WatchDefinitionSchema, { ...definition, mayAct: true })).toBe(false)
    expect(ok(WatchDefinitionSchema, { ...definition, tools: ['x'] })).toBe(false)
  })
})

describe('the rule (failure 3)', () => {
  it('has the six comparisons of N60, and `changed` is not one', () => {
    expect([...WATCH_OPS]).toEqual(['<', '<=', '>', '>=', '=', '!='])
    for (const op of WATCH_OPS) expect(ok(WatchRuleSchema, { field: 'a', op, value: 1 }), op).toBe(true)
    for (const op of ['changed', '==', '<>', '=>', 'in', '']) expect(ok(WatchRuleSchema, { field: 'a', op, value: 1 }), op).toBe(false)
  })
  it('takes a number or a short string as its value and nothing else', () => {
    expect(ok(WatchRuleSchema, { field: 'a', op: '=', value: 'paused' })).toBe(true)
    expect(ok(WatchRuleSchema, { field: 'a', op: '<', value: -3.5 })).toBe(true)
    for (const value of [null, true, [], {}, Number.NaN, Number.POSITIVE_INFINITY, 'v'.repeat(201)]) expect(ok(WatchRuleSchema, { field: 'a', op: '<', value }), String(value)).toBe(false)
    expect(ok(WatchRuleSchema, { field: 'a', op: '=', value: 'v'.repeat(200) })).toBe(true)
  })
})

describe('accept and edit change only what an Admin may (failure 2)', () => {
  it('accept needs the script hash and the rev, and takes the five editable fields', () => {
    expect(ok(AcceptWatchBodySchema, { scriptHash: hash, ifRev: 1 })).toBe(true)
    expect(ok(AcceptWatchBodySchema, { scriptHash: hash, ifRev: 1, name: 'Renamed', every: 60, urgent: true, mayAct: false, enabled: true })).toBe(true)
    expect(ok(AcceptWatchBodySchema, { ifRev: 1 })).toBe(false)
    expect(ok(AcceptWatchBodySchema, { scriptHash: 'ab', ifRev: 1 })).toBe(false)
    expect(ok(AcceptWatchBodySchema, { scriptHash: hash.toUpperCase(), ifRev: 1 })).toBe(false)
  })
  it('neither takes the script, its tools, its rule or its mode', () => {
    for (const field of ['script', 'tools', 'rule', 'mode', 'entity', 'watch', 'state', 'scriptHash2']) {
      expect(ok(AcceptWatchBodySchema, { scriptHash: hash, ifRev: 1, [field]: 'x' }), `accept ${field}`).toBe(false)
      expect(ok(UpdateWatchBodySchema, { ifRev: 1, enabled: true, [field]: 'x' }), `update ${field}`).toBe(false)
    }
  })
  it('an edit says what to change, inside the caps', () => {
    expect(ok(UpdateWatchBodySchema, { ifRev: 1 })).toBe(false)
    expect(ok(UpdateWatchBodySchema, { ifRev: 1, every: 29 })).toBe(false)
    expect(ok(UpdateWatchBodySchema, { ifRev: 1, name: '' })).toBe(false)
    for (const change of [{ name: 'a' }, { every: 1440 }, { urgent: true }, { mayAct: true }, { enabled: false }]) expect(ok(UpdateWatchBodySchema, { ifRev: 2, ...change })).toBe(true)
  })
  it('decline and remove take only the rev, at least 1', () => {
    expect(ok(WatchRevBodySchema, { ifRev: 1 })).toBe(true)
    for (const bad of [{ ifRev: 0 }, {}, { ifRev: 1, reason: 'x' }]) expect(ok(WatchRevBodySchema, bad)).toBe(false)
  })
})

describe('a check as route 183 serves it (failure 4)', () => {
  it('parses with the script (an Admin) and without it (a Member)', () => {
    expect(ok(WatchCheckSchema, check)).toBe(true)
    expect(ok(WatchCheckSchema, { ...check, script: 'return 1' })).toBe(true)
    expect(ok(WatchlistAnswerSchema, { checks: [check], plannedPollsPerDay: 12 })).toBe(true)
  })
  it('names every state, mode and status, and refuses any other', () => {
    expect([...WATCH_STATES]).toEqual(['suggested', 'active', 'declined', 'removed'])
    expect([...WATCH_MODES]).toEqual(['threshold', 'triage'])
    expect([...WATCH_STATUSES]).toEqual(['complete', 'incomplete', 'failed', 'paused'])
    for (const state of WATCH_STATES) expect(ok(WatchCheckSchema, { ...check, state }), state).toBe(true)
    for (const lastStatus of WATCH_STATUSES) expect(ok(WatchCheckSchema, { ...check, lastStatus }), lastStatus).toBe(true)
    expect(ok(WatchCheckSchema, { ...check, state: 'paused' })).toBe(false)
    expect(ok(WatchCheckSchema, { ...check, lastStatus: 'ok' })).toBe(false)
  })
  it('bounds its tools and needs its hash', () => {
    expect(ok(WatchCheckSchema, { ...check, tools: Array.from({ length: 101 }, (_, i) => `t${i}`) })).toBe(false)
    expect(ok(WatchCheckSchema, { ...check, tools: Array.from({ length: 100 }, (_, i) => `t${i}`) })).toBe(true)
    expect(ok(WatchCheckSchema, { ...check, tools: [''] })).toBe(false)
    const { scriptHash: _h, ...noHash } = check
    expect(ok(WatchCheckSchema, noHash)).toBe(false)
  })
  it('a check id is wc_ and 22 characters', () => {
    expect(ok(WatchCheckIdSchema, id)).toBe(true)
    for (const bad of ['wc_short', 'ac_AAAAAAAAAAAAAAAAAAAAAA', 'wc_AAAAAAAAAAAAAAAAAAAAAAA', 'wc_AAAAAAAAAAAAAAAAAAAA A']) expect(ok(WatchCheckIdSchema, bad), bad).toBe(false)
    expect(at.ms).toBeGreaterThan(0)
  })
})

describe("a poll's answer (failure 5)", () => {
  test.prop([fc.integer({ min: 0, max: 260 }), fc.boolean()])('at most 200 items', (n, complete) => {
    expect(ok(PollResultSchema, { complete, items: Array.from({ length: n }, (_, i) => ({ entity: `e${i}` })) })).toBe(n <= 200)
  })
  it('is `{ complete, items }` and nothing else; items stay loose for the server to judge', () => {
    expect(ok(PollResultSchema, { complete: true, items: [{ entity: 'x'.repeat(500), days: 3 }, { days: 1 }] })).toBe(true)
    for (const bad of [{ items: [] }, { complete: 'yes', items: [] }, { complete: true }, { complete: true, items: [1] }, { complete: true, items: 'x' }, { complete: true, items: [], note: 'hi' }, [], null])
      expect(ok(PollResultSchema, bad), JSON.stringify(bad)).toBe(false)
  })
})
