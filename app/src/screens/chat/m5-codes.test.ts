// Stage 1 M5-A: the client's lists keyed by the closed sets M5 extended (a turn's failure, a cancel's reason, an answer's choice),
// so a member added later can't be left without words. Ways they can go wrong, written first:
//  1. a turn failure or a cancel reason has no words (the thread would print `undefined`), or the lists miss a member of the schema;
//  2. a pool refusal (`budget_day`, `pace`) says chat's own spending-cap words: N58 says a pool refusal never shows `cap_reached`'s text;
//  3. a cancel only a background turn can have says something in a person's chat (the person never asked it);
//  4. an answer has no toast, so a person who gives it sees nothing.
import { describe, expect, it } from 'vitest'
import { ActionChoiceSchema } from '../../../shared/contract/actions'
import { FAIL, CANCEL } from '../../../shared/contract/chat-codes'
import { CancelWhySchema, TurnFailureSchema } from '../../../shared/contract/runs'
import { answeredToast } from './ask-card'
import { CANCELLED_TEXT, FAILURE_TEXT, cancelledText } from './turn-text'

describe('a turn failure and a cancel reason always have words (failure 1)', () => {
  it('the failure words name every failure, both ways', () => {
    expect(Object.keys(FAILURE_TEXT).sort()).toEqual([...TurnFailureSchema.options].sort())
    for (const f of TurnFailureSchema.options) expect(FAILURE_TEXT[f], f).toMatch(/\S/)
  })
  it('the cancel words name every reason, both ways; a reason with nothing to say is null, never undefined', () => {
    expect(Object.keys(CANCELLED_TEXT).sort()).toEqual([...CancelWhySchema.options].sort())
    for (const why of CancelWhySchema.options) expect(CANCELLED_TEXT[why] === null || /\S/.test(CANCELLED_TEXT[why] ?? ''), why).toBe(true)
  })
})

describe("the pool's refusals never say chat's spending cap (failure 2)", () => {
  it('`budget_day`, `budget_month` and `pace` are not the cap words, and are not blank', () => {
    for (const f of [FAIL.budgetDay, FAIL.budgetMonth, FAIL.pace]) {
      expect(FAILURE_TEXT[f], f).toMatch(/\S/)
      expect(FAILURE_TEXT[f], f).not.toBe(FAILURE_TEXT[FAIL.capReached])
      expect(FAILURE_TEXT[f], f).not.toMatch(/spending cap/i)
    }
  })
})

describe('what only a background turn can be cancelled for says nothing in a chat (failure 3)', () => {
  it('the switch going off and the pool\'s pace are silent, streamed or not', () => {
    for (const why of [CANCEL.proactiveOff, CANCEL.budgetDay, CANCEL.budgetMonth, CANCEL.pace]) {
      expect(CANCELLED_TEXT[why], why).toBeNull()
      expect(cancelledText(why, true), why).toBeNull()
      expect(cancelledText(why, false), why).toBeNull()
    }
  })
})

describe('every answer has a toast (failure 4)', () => {
  it('each choice says what happened, in words that are not its key', () => {
    for (const choice of ActionChoiceSchema.options) {
      const t = answeredToast(choice)
      expect(t, choice).toMatch(/\S/)
      expect(t, choice).not.toContain('_')
    }
    expect(answeredToast('always_background')).toBe("Allowed in background work. Your Inhouse agent won't ask next time.")
  })
})
