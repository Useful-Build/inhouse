// A refused send in the person's words, against literal text. Ways this can fail, written first: a reason the server
// sends falls through to the generic "couldn't finish" line; an unknown reason says something specific.
import { describe, expect, test } from 'vitest'
import { FAILURE_TEXT, badNameWhy, sendFailureText, sendRetryable } from './turn-text'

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

// U-20: refusal words that say what the rule is, not a team setting that doesn't exist.
describe('refusal words (U-20)', () => {
  test('a refused file name says which rule it broke', () => {
    expect(badNameWhy('Invoice #1042.pdf')).toBe("its name holds # or \\, which a file name here can't")
    expect(badNameWhy('a\u0007b.csv')).toBe('its name holds a control character')
    expect(badNameWhy(`${'x'.repeat(201)}.csv`)).toBe('its name is too long')
  })
  test('the step limit points to the Inhouse team, never to Settings', () => {
    expect(FAILURE_TEXT.max_turns).toMatch(/ask the Inhouse team to raise the limit/)
    expect(FAILURE_TEXT.max_turns).not.toMatch(/Settings/)
  })
})
