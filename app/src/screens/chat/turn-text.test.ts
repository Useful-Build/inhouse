// A refused send in the person's words, against literal text. Ways this can fail, written first: a reason the server
// sends falls through to the generic "couldn't finish" line; an unknown reason says something specific.
import { describe, expect, test } from 'vitest'
import { badNameWhy, failureText, historyMessages, sendFailureText, sendRetryable } from './turn-text'

describe('sendFailureText', () => {
  test.each([
    [{ code: 'conflict', reason: 'provider_changed' }, "This task was started with a different AI provider, so it can't go on here. Start a new task to keep asking."],
    [{ code: 'conflict', reason: 'waiting_answer' }, 'This task is waiting for an answer from you first.'],
    [{ code: 'rate_limited' }, 'Too many messages at once. Ask again in a minute.'],
    [{ code: 'conflict', reason: 'something_new' }, "Your Inhouse agent couldn't finish this answer."],
  ])('%o', (e, text) => {
    expect(sendFailureText(e)).toBe(text)
  })
})

// A plain refusal with no reason says so, and offers no Try again (it could never work).
describe('a send the role may not make', () => {
  test('a forbidden with no reason is the plain refusal, and not retryable', () => {
    expect(sendFailureText({ code: 'forbidden' })).toBe("You can't send messages in this workspace.")
    expect(sendRetryable({ code: 'forbidden' })).toBe(false)
  })
  test('a forbidden with a reason keeps its own words and stays retryable', () => {
    expect(sendFailureText({ code: 'forbidden', reason: 'paused' })).not.toBe("You can't send messages in this workspace.")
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
})

// The cheaper mode's name is kept with the turn, so a task stopped at the limit long ago may name one no menu has now.
describe('a turn stopped at the spending limit', () => {
  const plain = "There isn't enough left of this month's spending limit, so this answer stopped. An admin can raise the monthly spending limit in Settings."
  test('a mode there is now is named; the one that is gone never is', () => {
    expect(failureText('cap_reached', 'Fast')).toContain('Pick a cheaper model, like Fast, and ask again')
    expect(failureText('cap_reached', 'Instant')).toBe(plain)
  })
  test('an old task opened again reads the same', () => {
    const [end] = historyMessages([{ id: 't1.f', role: 'event', turnId: 't1', at: 0, end: { failure: 'cap_reached', retryQuestion: 'How were sales?', cheaper: 'Instant' } } as never])
    expect(end).toMatchObject({ part: { type: 'error', text: plain, retryQuestion: 'How were sales?' } })
  })
})
