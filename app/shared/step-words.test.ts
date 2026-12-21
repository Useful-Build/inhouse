// The plain words for a step: every old stored label reads as its new words (and a new label stays as it is), the two
// templated labels read as their plain phrases, and the labels that stay are unchanged.
import { describe, expect, test } from 'vitest'
import { OLD_STEP_LABELS, plainStepWords } from './step-later.ts'
import { SCRIPT_LABEL, STEP_LABELS } from './step-words.ts'

const STAYS = [
  'Thinking', 'Planning the steps', 'Reading a file', 'Searching the web', 'Reading a web page', 'Reading a past task',
  "Waiting for an admin's approval", 'Waiting for your answer',
]

describe('plain step words', () => {
  test('every old label reads as its new words', () => {
    for (const [old, next] of Object.entries(OLD_STEP_LABELS) as [string, string][]) {
      expect(plainStepWords(old), old).toBe(next)
      expect(plainStepWords(next), next).toBe(next)
    }
  })
  test('the templated labels read as the plain phrases', () => {
    expect(plainStepWords('Reading Shopify')).toBe('Looking at your Shopify')
    expect(plainStepWords('Reading Stripe')).toBe('Looking at your Stripe')
    expect(plainStepWords('Asking to change Shopify')).toBe('Getting a change ready in Shopify')
  })
  test('the labels that stay read as they are', () => {
    for (const label of [...STAYS, ...Object.values(STEP_LABELS), SCRIPT_LABEL]) expect(plainStepWords(label), label).toBe(label)
  })
  test('a skill has its own label', () => {
    expect(STEP_LABELS.Skill).toBe('Following your skill')
  })
})
