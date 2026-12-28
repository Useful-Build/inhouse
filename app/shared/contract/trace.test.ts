// TraceStepSchema and TraceSchema contract checks: old rows without outcomes still parse, new outcomes and errorText
// validate, invalid combinations fail, and an unknown field (a newer server's) is dropped rather than refused.
import { describe, expect, it } from 'vitest'
import { HELPER_NAME_MAX_CHARS, HELPER_REASON_MAX_CHARS, HELPER_SUMMARY_MAX_CHARS, TraceSchema, TraceStepSchema } from './trace.ts'

const baseStep = {
  label: 'Reading a file',
  kind: 'tool' as const,
  startMs: 100,
  endMs: 250,
  depth: 1,
  detail: 'Read',
}

describe('TraceStepSchema', () => {
  it('accepts old step rows with no outcome or errorText', () => {
    expect(TraceStepSchema.parse(baseStep)).toEqual(baseStep)
    expect(TraceSchema.parse({
      id: 't_old',
      title: 'Old trace',
      durationMs: 250,
      cost: { minor: 0, currency: 'USD' },
      tokens: '0',
      steps: [{ label: 'Inhouse agent', kind: 'root', startMs: 0, endMs: 250, depth: 0, detail: '1 question' }, baseStep],
    }).steps[1]).toEqual(baseStep)
  })

  it('accepts an error outcome, with errorText up to 2 KiB on error only', () => {
    expect(TraceStepSchema.parse({ ...baseStep, outcome: 'error' })).toMatchObject({ outcome: 'error' })
    const max = 'e'.repeat(2048)
    expect(TraceStepSchema.parse({ ...baseStep, outcome: 'error', errorText: max })).toMatchObject({ outcome: 'error', errorText: max })
  })

  it('drops a field it does not know, so an older client still reads a newer server\'s trace', () => {
    expect(TraceStepSchema.parse({ ...baseStep, outcome: 'ok', extra: true })).toEqual({ ...baseStep, outcome: 'ok' })
  })

  it('rejects oversized errorText, or errorText without outcome error', () => {
    expect(TraceStepSchema.safeParse({ ...baseStep, outcome: 'error', errorText: 'e'.repeat(2049) }).success).toBe(false)
    expect(TraceStepSchema.safeParse({ ...baseStep, outcome: 'ok', errorText: 'nope' }).success).toBe(false)
    expect(TraceStepSchema.safeParse({ ...baseStep, errorText: 'nope' }).success).toBe(false)
  })
})

describe("a step's helper", () => {
  const helper = { id: 'toolu_A', name: 'Read refund reasons', work: 'reading' as const }
  it('keeps the helper an Agent step started, with how it ended or without an end', () => {
    expect(TraceStepSchema.parse({ ...baseStep, helper })).toEqual({ ...baseStep, helper })
    const ended = { ...helper, ended: { ms: 4000, outcome: 'failed' as const } }
    expect(TraceStepSchema.parse({ ...baseStep, helper: ended })).toEqual({ ...baseStep, helper: ended })
    const found = { ...helper, ended: { ms: 4000, outcome: 'done' as const, summary: 'Refunds are mostly sizing.' } }
    expect(TraceStepSchema.parse({ ...baseStep, helper: found })).toEqual({ ...baseStep, helper: found })
    const progressed = { ...helper, steps: 19, ended: { ms: 4000, outcome: 'failed' as const, steps: 19, reason: 'Stripe stopped answering' } }
    expect(TraceStepSchema.parse({ ...baseStep, helper: progressed })).toEqual({ ...baseStep, helper: progressed })
    // Unknown future fields on helper.ended are dropped instead of failing older clients.
    expect(TraceStepSchema.parse({ ...baseStep, helper: { ...helper, ended: { ms: 4000, outcome: 'failed', steps: 3, future: true } } }))
      .toEqual({ ...baseStep, helper: { ...helper, ended: { ms: 4000, outcome: 'failed', steps: 3 } } })
  })
  it('refuses a name past the cap, an empty one, or an id that is not a call id', () => {
    for (const bad of [
      { ...helper, name: 'x'.repeat(HELPER_NAME_MAX_CHARS + 1) }, { ...helper, name: '' },
      { ...helper, id: 'a b' },
      { ...helper, steps: -1 },
      { ...helper, steps: 1.5 },
      { ...helper, ended: { ms: 1, outcome: 'done', summary: '' } },
      { ...helper, ended: { ms: 1, outcome: 'done', summary: 'x'.repeat(HELPER_SUMMARY_MAX_CHARS + 1) } },
      { ...helper, ended: { ms: 1, outcome: 'failed', steps: -1 } },
      { ...helper, ended: { ms: 1, outcome: 'failed', steps: 2.5 } },
      { ...helper, ended: { ms: 1, outcome: 'failed', reason: '' } },
      { ...helper, ended: { ms: 1, outcome: 'failed', reason: 'x'.repeat(HELPER_REASON_MAX_CHARS + 1) } },
    ]) expect(TraceStepSchema.safeParse({ ...baseStep, helper: bad }).success, JSON.stringify(bad)).toBe(false)
  })
})
