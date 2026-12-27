// The request schemas and the error body. Ways they can fail, written down first:
//  1. a value the client sends (an effort, a priority, a stage) outside its enum parses, so the server takes it;
//  2. an error body the Worker writes (a code, a reason, the current record) doesn't parse for the client, or one with an unknown code does;
//  3. a missing required field (a chat id) parses.
import { describe, expect, it } from 'vitest'
import { AgentErrorCodeSchema, AskOptionsSchema, CreateChatInputSchema, DemoContextSchema, ErrorBodySchema, ErrorReasonSchema, SendPrioritySchema } from './index.ts'

describe('request schemas', () => {
  it('refuse a value outside its enum, and a missing chat', () => {
    expect(AskOptionsSchema.safeParse({ chatId: 'c1', effort: 'extreme' }).success).toBe(false)
    expect(AskOptionsSchema.safeParse({}).success).toBe(false)
    expect(SendPrioritySchema.safeParse('urgent').success).toBe(false)
    expect(DemoContextSchema.safeParse({ scenario: 'Fly' }).success).toBe(false)
    expect(DemoContextSchema.safeParse({ scenario: 'Normal', viewAs: 'owner' }).success).toBe(false)
    expect(CreateChatInputSchema.safeParse({ id: '', title: 'x' }).success).toBe(false)
  })
})

describe('the error body', () => {
  it('parses every code and reason, with the current record', () => {
    for (const code of AgentErrorCodeSchema.options) expect(ErrorBodySchema.safeParse({ error: { code } }).success, code).toBe(true)
    for (const reason of ErrorReasonSchema.options) expect(ErrorBodySchema.safeParse({ error: { code: 'forbidden', reason } }).success, reason).toBe(true)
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
