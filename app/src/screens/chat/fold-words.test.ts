import { describe, expect, test } from 'vitest'
import type { ActionCard, Question } from '../../agent/types'
import { kickerOf, kickerTone } from './ask-card'
import { actionFoldWords, questionFoldWords } from './fold-words'

const card = (over: Partial<ActionCard>): ActionCard => ({
  id: 'ac_x', rev: 1, kind: 'ask', state: 'sent', title: 'Add the tag Wholesale to order #4512', lines: [],
  tool: { label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true, approverKind: 'person', ...over,
}) as ActionCard

const question = (over: Partial<Question>): Question => ({
  id: 'qs_x', state: 'answered', question: 'Which warehouse?', options: ['Main', 'East'], chatId: null, askedAt: '' as never,
  expiresAt: '' as never, answer: 'Main', answeredBy: null, answeredAt: null, ...over,
}) as Question

describe('a settled card as steps', () => {
  test('an approval says what it asked, the tool, and how it ended in the server\'s words', () => {
    const sent = actionFoldWords(card({ result: 'Tagged order #4512 Wholesale.' }))
    expect(sent).toMatchObject({ asked: 'Asked you to approve: Add the tag Wholesale to order #4512', facts: 'Shopify', outcome: 'Tagged order #4512 Wholesale.', outcomeIcon: 'check_circle' })
    expect(actionFoldWords(card({ state: 'sent' })).outcome).toBe('Done')
    expect(actionFoldWords(card({ state: 'denied' })).outcome).toBe('You said no. Nothing went out.')
    expect(actionFoldWords(card({ state: 'expired' }))).toMatchObject({ outcome: 'No one answered in 7 days. Nothing went out.', outcomeIcon: 'schedule' })
    expect(actionFoldWords(card({ state: 'failed', result: "Shopify refused it: the order is archived." })).outcomeIcon).toBe('error')
    expect(actionFoldWords(card({ approverKind: 'admins', state: 'denied' })).asked).toMatch(/^Asked an admin to approve: /)
  })

  test('a change that needed nobody never says it asked, whoever could have answered', () => {
    for (const approverKind of ['person', 'admins'] as const) {
      expect(actionFoldWords(card({ unasked: true, approverKind }))).toMatchObject({ asked: 'Already allowed: Add the tag Wholesale to order #4512', icon: 'check_circle' })
    }
  })

  test('a connected tool that answered with an error is never drawn or said as done', () => {
    const failed = card({ toolError: true, result: "It didn't work. Notion answered with an error." })
    expect(actionFoldWords(failed)).toMatchObject({ outcome: "It didn't work. Notion answered with an error.", outcomeIcon: 'error' })
    expect([kickerOf(failed), kickerTone(failed)]).toEqual(["Didn't work", 'bad'])
    expect([kickerOf(card({})), kickerTone(card({}))]).toEqual(['Done', 'good'])
  })

  test('a question says what it asked and the answer, or why it stopped waiting', () => {
    expect(questionFoldWords(question({}), true)).toMatchObject({ asked: 'Asked you: Which warehouse?', outcome: 'You answered: Main' })
    expect(questionFoldWords(question({}), false).outcome).toBe('Someone answered first: Main')
    expect(questionFoldWords(question({ state: 'expired', answer: null }), false)).toMatchObject({ outcomeIcon: 'schedule', outcome: 'No one answered in 7 days, so your Inhouse agent stopped waiting.' })
    expect(questionFoldWords(question({ state: 'closed', answer: null }), false).outcome).toBe('Your Inhouse agent stopped waiting for this answer.')
    // A connect card says what it proposed, and the choice.
    const connect = question({ question: 'Klaviyo would let me read your flows.', options: ['Connect', 'Not now'], answer: 'Connect', connect: { kind: 'catalog', catalogKey: 'klaviyo' } })
    expect(questionFoldWords(connect, true)).toMatchObject({ asked: 'Asked you: Connect Klaviyo?', outcome: 'You connected it.' })
    expect(questionFoldWords(connect, false).outcome).toBe('An Admin chose Connect.')
    expect(questionFoldWords({ ...connect, answer: 'Not now' }, true).outcome).toBe('Not connected: Not now was chosen.')
    expect(questionFoldWords({ ...connect, state: 'expired', answer: null }, false).outcome).toBe('No one answered in 7 days, so your Inhouse agent stopped waiting.')
  })
})
