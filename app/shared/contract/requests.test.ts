// The request schemas and the error body. Ways they can fail, written down first:
//  1. a value the client sends (a role) outside its enum parses, so the server takes it;
//  2. an error body the Worker writes (a code, a reason, the current record) doesn't parse for the client, or one with an unknown code does.
import { describe, expect, it } from 'vitest'
import { DemoContextSchema, ErrorBodySchema } from './index.ts'

describe('request schemas', () => {
  it('refuse a value outside its enum', () => {
    expect(DemoContextSchema.safeParse({ scenario: 'Normal', viewAs: 'owner' }).success).toBe(false)
  })
})

describe('the error body', () => {
  it('parses a conflict body with the current record', () => {
    expect(ErrorBodySchema.parse({ error: { code: 'conflict', current: { id: 'm_x', rev: 3 } } }).error.current).toEqual({ id: 'm_x', rev: 3 })
  })
  it('refuses an unknown code and a body with no error; an unknown reason is dropped and the code kept (M4-U1 review: a newer server\'s reason must not cost the error its code)', () => {
    expect(ErrorBodySchema.safeParse({ error: { code: 'teapot' } }).success).toBe(false)
    const odd = ErrorBodySchema.safeParse({ error: { code: 'conflict', reason: 'because' } })
    expect(odd.success).toBe(true)
    expect(odd.data?.error).toEqual({ code: 'conflict' })
    expect(ErrorBodySchema.safeParse({ code: 'conflict' }).success).toBe(false)
  })
})
