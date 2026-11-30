// Stage 1 M5-A: findings, the triage answer, the brief and a run's result (shared/contract/findings.ts, N61, N62, N69, N70).
// Ways they can go wrong, written first:
//  1. a finding keeps more than the rule's field and the 8 watched ones, or a value that isn't a short scalar (a tool's raw result);
//  2. a triage answer carries free text, an id the server didn't make, a verdict N61 doesn't define, or more than 10 verdicts;
//  3. a finding's verdict is `nothing` (that writes no finding) or its status is a word the outbox doesn't end in;
//  4. the brief takes a date that isn't a date, a negative count, or a coverage list of more than 10 names;
//  5. the run's result carries prose (the end handler never parses it) or an outcome N70 doesn't define;
//  6. the wire schemas the model is given leave the zod schemas' enums, or aren't closed objects.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import {
  DedupeKeySchema, FINDING_FIELDS_MAX, FINDING_STATES, FINDING_STATUSES, FINDING_VERDICTS, FindingFieldsSchema, FindingSchema, PROACTIVE_RUN_OUTCOMES,
  PROACTIVE_RUN_STATES, ProactiveBriefSchema, ProactiveRunResultSchema, TRIAGE_VERDICTS, TriageAnswerSchema, TriageCandidateIdSchema,
} from './findings.ts'
import { proactiveRunWireSchema, triageWireSchema } from './proactive-wire.ts'

const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) => schema.safeParse(v).success
const at = { iso: '2026-11-30T08:00:00.000Z', ms: Date.UTC(2026, 10, 30, 8) }
const hash = 'cd'.repeat(32)
const finding = {
  id: 'fd_AAAAAAAAAAAAAAAAAAAAAA', dedupeKey: hash, checkId: 'wc_AAAAAAAAAAAAAAAAAAAAAA', checkName: 'Top sellers running low', entityKey: 'gid://shopify/ProductVariant/1',
  episode: 1, state: 'open', urgent: false, fields: { days_of_stock: 6 }, prevFields: null, fingerprint: hash, verdict: 'tell', status: 'none',
  firstSeen: at, lastSeen: at, lastChanged: at, rev: 1,
}
const brief = {
  localDate: '2026-11-30', builtAt: at, opened: 1, changed: 0, resolved: 0, sent: 0, undone: 0, failed: 0, waiting: 0, coverage: [], pool: 'ok', morningCheckItems: null,
}

describe('what a finding keeps (failure 1)', () => {
  it('parses a finding, with and without earlier fields', () => {
    expect(ok(FindingSchema, finding)).toBe(true)
    expect(ok(FindingSchema, { ...finding, prevFields: { days_of_stock: 9 }, episode: 3, rev: 4 })).toBe(true)
  })
  test.prop([fc.integer({ min: 0, max: 14 })])('at most 9 fields: the rule\'s and the 8 watched', n => {
    const fields = Object.fromEntries(Array.from({ length: n }, (_, i) => [`f_${i}`, i]))
    expect(ok(FindingFieldsSchema, fields)).toBe(n <= 9)
    expect(FINDING_FIELDS_MAX).toBe(9)
  })
  it('a field is a short scalar, never an object, an array or a long text', () => {
    for (const v of ['ok', 3, -1.5, true, false, null]) expect(ok(FindingFieldsSchema, { a: v }), String(v)).toBe(true)
    for (const v of [{}, [], { raw: 1 }, 'x'.repeat(201), Number.NaN, undefined]) expect(ok(FindingFieldsSchema, { a: v }), String(v)).toBe(false)
    expect(ok(FindingFieldsSchema, { 'a.b': 1 })).toBe(false)
  })
  it('the dedupe key and fingerprint are SHA-256 hex, so never model text', () => {
    expect(ok(DedupeKeySchema, hash)).toBe(true)
    for (const bad of ['', 'ab', hash.toUpperCase(), `${hash}0`, 'gid://shopify/ProductVariant/1']) expect(ok(DedupeKeySchema, bad), bad).toBe(false)
  })
  it('an entity key is kept as given up to 200 characters, and an episode starts at 1', () => {
    expect(ok(FindingSchema, { ...finding, entityKey: 'E'.repeat(200) })).toBe(true)
    expect(ok(FindingSchema, { ...finding, entityKey: 'E'.repeat(201) })).toBe(false)
    expect(ok(FindingSchema, { ...finding, entityKey: '' })).toBe(false)
    expect(ok(FindingSchema, { ...finding, episode: 0 })).toBe(false)
  })
})

describe('triage (failure 2)', () => {
  it('has the four verdicts of N61', () => {
    expect([...TRIAGE_VERDICTS]).toEqual(['nothing', 'tell', 'ask', 'act'])
  })
  it('takes one verdict per candidate and nothing else', () => {
    expect(ok(TriageAnswerSchema, { verdicts: [{ id: 'c1', verdict: 'tell' }, { id: 'c2', verdict: 'nothing' }] })).toBe(true)
    expect(ok(TriageAnswerSchema, { verdicts: [] })).toBe(true)
    for (const bad of [
      { verdicts: [{ id: 'c1', verdict: 'tell', reason: 'because' }] }, { verdicts: [{ id: 'c1', verdict: 'urgent' }] }, { verdicts: [{ id: 'c1', verdict: 'TELL' }] },
      { verdicts: [{ id: 'c0', verdict: 'tell' }] }, { verdicts: [{ id: 'c11', verdict: 'tell' }] }, { verdicts: [{ id: 'gid://shopify/Order/1', verdict: 'tell' }] },
      { verdicts: [{ id: 'c1' }] }, { verdicts: [{ verdict: 'tell' }] }, { verdicts: [], note: 'x' }, { answer: [] }, [],
    ]) expect(ok(TriageAnswerSchema, bad), JSON.stringify(bad)).toBe(false)
  })
  test.prop([fc.integer({ min: 0, max: 16 })])('at most 10 verdicts', n => {
    const verdicts = Array.from({ length: n }, (_, i) => ({ id: `c${(i % 10) + 1}`, verdict: 'tell' }))
    expect(ok(TriageAnswerSchema, { verdicts })).toBe(n <= 10)
  })
  test.prop([fc.integer({ min: 0, max: 30 })])('a candidate id is c1 to c10', n => {
    expect(ok(TriageCandidateIdSchema, `c${n}`)).toBe(n >= 1 && n <= 10)
  })
})

describe('a finding never holds `nothing` (failure 3)', () => {
  it('its verdicts are tell, ask and act; its states open and resolved; its statuses the outbox end states', () => {
    expect([...FINDING_VERDICTS]).toEqual(['tell', 'ask', 'act'])
    expect([...FINDING_STATES]).toEqual(['open', 'resolved'])
    expect([...FINDING_STATUSES]).toEqual(['none', 'run_waiting', 'run_started', 'handled', 'needs_decision', 'not_handled'])
    for (const verdict of FINDING_VERDICTS) expect(ok(FindingSchema, { ...finding, verdict }), verdict).toBe(true)
    for (const status of FINDING_STATUSES) expect(ok(FindingSchema, { ...finding, status }), status).toBe(true)
    expect(ok(FindingSchema, { ...finding, verdict: 'nothing' })).toBe(false)
    expect(ok(FindingSchema, { ...finding, status: 'sent' })).toBe(false)
    expect(ok(FindingSchema, { ...finding, state: 'closed' })).toBe(false)
  })
})

describe('the brief (failure 4)', () => {
  it('parses, with the morning check counted or not', () => {
    expect(ok(ProactiveBriefSchema, brief)).toBe(true)
    expect(ok(ProactiveBriefSchema, { ...brief, morningCheckItems: 3, coverage: ['Top sellers running low'], pool: 'month_spent' })).toBe(true)
  })
  it('refuses a date that is not a date, a negative or fractional count, and more than 10 coverage names', () => {
    for (const localDate of ['2026-13-01', '2026-00-10', '2026-11-32', '26-11-30', '2026/11/30', '']) expect(ok(ProactiveBriefSchema, { ...brief, localDate }), localDate).toBe(false)
    for (const key of ['opened', 'changed', 'resolved', 'sent', 'undone', 'failed', 'waiting']) {
      expect(ok(ProactiveBriefSchema, { ...brief, [key]: -1 }), key).toBe(false)
      expect(ok(ProactiveBriefSchema, { ...brief, [key]: 1.5 }), key).toBe(false)
    }
    expect(ok(ProactiveBriefSchema, { ...brief, coverage: Array.from({ length: 11 }, (_, i) => `check ${i}`) })).toBe(false)
    expect(ok(ProactiveBriefSchema, { ...brief, pool: 'busy' })).toBe(false)
    expect(ok(ProactiveBriefSchema, { ...brief, text: 'Good morning' })).toBe(false)
  })
})

describe("a run's result (failure 5)", () => {
  it('is an outcome and nothing else', () => {
    expect([...PROACTIVE_RUN_OUTCOMES]).toEqual(['handled', 'needs_decision', 'nothing'])
    for (const outcome of PROACTIVE_RUN_OUTCOMES) expect(ok(ProactiveRunResultSchema, { outcome }), outcome).toBe(true)
    for (const bad of [{ outcome: 'done' }, { outcome: 'handled', summary: 'Tagged 3 orders' }, {}, { outcome: ['handled'] }, 'handled'])
      expect(ok(ProactiveRunResultSchema, bad), JSON.stringify(bad)).toBe(false)
  })
  it('a run row is in one of five states', () => {
    expect([...PROACTIVE_RUN_STATES]).toEqual(['claimed', 'started', 'ended', 'lost', 'refused'])
  })
})

describe('the wire schemas the model is given (failure 6)', () => {
  type Json = Record<string, unknown>
  /** Every object in the schema is closed, as the structured-outputs docs require. */
  const closed = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.every(closed)
    if (node === null || typeof node !== 'object') return true
    const n = node as Json
    if (n.type === 'object' && n.additionalProperties !== false) return false
    return Object.values(n).every(closed)
  }
  it("the run's result is one closed object with the three outcomes", () => {
    const w = proactiveRunWireSchema() as { type: string; required: string[]; properties: { outcome: { enum: string[] } } }
    expect(w.type).toBe('object')
    expect(w.required).toEqual(['outcome'])
    expect(w.properties.outcome.enum).toEqual([...PROACTIVE_RUN_OUTCOMES])
    expect(closed(w)).toBe(true)
  })
  it("triage's answer is a closed object whose verdict enum is the four, and its limits ride in the description", () => {
    const w = triageWireSchema() as { type: string; properties: { verdicts: { type: string; description?: string; items: { properties: { verdict: { enum: string[] } } } } } }
    expect(w.type).toBe('object')
    expect(w.properties.verdicts.type).toBe('array')
    expect(w.properties.verdicts.items.properties.verdict.enum).toEqual([...TRIAGE_VERDICTS])
    expect(w.properties.verdicts.description).toContain('at most 10 items')
    expect(closed(w)).toBe(true)
  })
})
