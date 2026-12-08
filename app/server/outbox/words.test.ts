// The outbox's refusal words (S-46): a failed field is named with the rule it broke, and nothing the model typed is echoed back.
import { fc, it as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { invalidArgsText, REFUSAL_TEXT } from './words.ts'

const Schema = z.strictObject({
  orderIds: z.array(z.string().min(1)).min(1).max(100),
  tag: z.string().min(1).max(40),
  mode: z.enum(['add', 'remove']),
  amount: z.strictObject({ minor: z.int().min(1).max(5000) }),
  lines: z.array(z.strictObject({ quantity: z.int().min(1) })),
})
const good = { orderIds: ['a'], tag: 't', mode: 'add', amount: { minor: 5 }, lines: [{ quantity: 1 }] }
const words = (v: unknown) => {
  const r = Schema.safeParse(v)
  if (r.success) throw new Error('expected a failure')
  return invalidArgsText(r.error.issues)
}

describe('invalidArgsText', () => {
  it('names the field and the rule it broke', () => {
    expect(words({ ...good, orderIds: [] })).toBe('The details of that action aren’t valid (orderIds needs at least one item), so nothing was asked or sent. Fix it and propose the action again.')
    expect(words({ ...good, tag: 'x'.repeat(41) })).toContain('(tag must be at most 40 characters)')
    expect(words({ ...good, tag: '' })).toContain('(tag can’t be empty)')
    expect(words({ ...good, orderIds: Array.from({ length: 101 }, () => 'a') })).toContain('(orderIds must have at most 100 items)')
    expect(words({ ...good, amount: { minor: 9999 } })).toContain('(amount.minor must be at most 5000)')
    expect(words({ ...good, mode: 'x' })).toContain('(mode must be one of: add, remove)')
    expect(words({ ...good, tag: 4 })).toContain('(tag is missing or isn’t text)')
    expect(words({ ...good, lines: [{ quantity: 1 }, { quantity: 0 }] })).toContain('(lines[1].quantity must be at least 1)')
    expect(invalidArgsText([{ code: 'custom', path: ['tags'], message: 'Each tag once' }])).toContain('(tags isn’t valid: each tag once)')
    expect(invalidArgsText([{ code: 'custom', path: ['arguments'], message: 'over_bytes' }])).toContain('(arguments is over 256 KB, the most a connected tool call may carry)')
    expect(words({ ...good, extra: 1 })).toContain('(the whole request has a field this action doesn’t take)')
  })

  it('names at most three fields, then counts the rest', () => {
    const text = words({ orderIds: [], tag: '', mode: 'x', amount: 1, lines: 2 })
    expect(text).toContain('; and 2 more)')
    expect(text.endsWith('Fix them and propose the action again.')).toBe(true)
  })

  prop.prop([fc.string({ minLength: 1, maxLength: 20 }).map(s => `zq${s}`)])('never echoes a field name or a value the model made up', (made) => {
    const text = words({ ...good, [`k_${made}`]: made, tag: made.repeat(20) })
    expect(text).not.toContain(made)
  })

  it('has no em dash and no Oxford comma, and the fallback still says what to do', () => {
    for (const t of [words({ ...good, tag: '' }), REFUSAL_TEXT.invalid_args]) expect(t).not.toMatch(/—|,[^,.]+, (?:and|or) /)
    expect(REFUSAL_TEXT.invalid_args).toBe('Some details of that action aren’t valid, so nothing was asked or sent. Check each one against the action’s description and propose it again.')
  })
})
