// TraceStepSchema and TraceSchema contract checks: old rows without outcomes still parse, new outcomes and errorText
// validate strictly, and invalid combinations or unknown fields fail.
import { describe, expect, it } from 'vitest'
import { TraceSchema, TraceStepSchema } from './trace.ts'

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

  it('accepts ok and error outcomes, with errorText up to 2 KiB on error only', () => {
    expect(TraceStepSchema.parse({ ...baseStep, outcome: 'ok' })).toMatchObject({ outcome: 'ok' })
    expect(TraceStepSchema.parse({ ...baseStep, outcome: 'error' })).toMatchObject({ outcome: 'error' })
    const max = 'e'.repeat(2048)
    expect(TraceStepSchema.parse({ ...baseStep, outcome: 'error', errorText: max })).toMatchObject({ outcome: 'error', errorText: max })
  })

  it('rejects unknown keys, invalid outcomes, oversized errorText, or errorText without outcome error', () => {
    expect(TraceStepSchema.safeParse({ ...baseStep, extra: true }).success).toBe(false)
    expect(TraceStepSchema.safeParse({ ...baseStep, outcome: 'failed' }).success).toBe(false)
    expect(TraceStepSchema.safeParse({ ...baseStep, outcome: 'error', errorText: 'e'.repeat(2049) }).success).toBe(false)
    expect(TraceStepSchema.safeParse({ ...baseStep, outcome: 'ok', errorText: 'nope' }).success).toBe(false)
    expect(TraceStepSchema.safeParse({ ...baseStep, errorText: 'nope' }).success).toBe(false)
  })
})
