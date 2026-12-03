// A refused send in the person's words, against literal text. Ways this can fail, written first: a reason the server
// sends falls through to the generic "couldn't finish" line; an unknown reason says something specific.
import { describe, expect, test } from 'vitest'
import { sendFailureText, sendRetryable } from './turn-text'

describe('sendFailureText', () => {
  test.each([
    [{ code: 'conflict', reason: 'provider_changed' }, "This chat was started with a different AI provider, so it can't go on here. Start a new chat to keep asking."],
    [{ code: 'conflict', reason: 'waiting_answer' }, 'This chat is waiting for an answer from you first.'],
    [{ code: 'rate_limited' }, 'Too many messages at once. Ask again in a minute.'],
    [{ code: 'conflict', reason: 'something_new' }, "Your Inhouse agent couldn't finish this answer. Nothing was changed."],
  ])('%o', (e, text) => {
    expect(sendFailureText(e)).toBe(text)
  })
})

// U-12: a plain refusal for the role (the Inhouse team's send) says so, and offers no Try again (it could never work).
describe('a send the role may not make', () => {
  test('a forbidden with no reason is the Inhouse team line, and not retryable', () => {
    expect(sendFailureText({ code: 'forbidden' })).toBe("You're viewing this brand as the Inhouse team. Only its members can chat with the agent.")
    expect(sendRetryable({ code: 'forbidden' })).toBe(false)
  })
  test('a forbidden with a reason keeps its own words and stays retryable', () => {
    expect(sendFailureText({ code: 'forbidden', reason: 'paused' })).not.toMatch(/Inhouse team\./)
    expect(sendRetryable({ code: 'forbidden', reason: 'paused' })).toBe(true)
    expect(sendRetryable({ code: 'offline' })).toBe(true)
  })
})
