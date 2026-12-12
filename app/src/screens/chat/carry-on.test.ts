// The thread's word that the agent carries on from an answer (carry-on.ts). Ways it could break: it never ends (the
// line says Starting under a finished task), it ends before anything the answer resumes is here, or a refusal leaves it.
import { expect, test } from 'vitest'
import { carryOn, carrying, dropCarry } from './carry-on'

test('it lasts until the chat answers or its thread grows, then is gone for good; a refusal ends it', () => {
  expect(carrying('a', 3, false)).toBe(false)
  carryOn('a')
  expect(carrying('a', 3, false)).toBe(true)
  expect(carrying('a', 3, false)).toBe(true)
  expect(carrying('a', 3, true)).toBe(false)
  expect(carrying('a', 3, false)).toBe(false)
  carryOn('b')
  expect(carrying('b', 7, false)).toBe(true)
  expect(carrying('b', 8, false)).toBe(false)
  expect(carrying('b', 7, false)).toBe(false)
  carryOn('c')
  dropCarry('c')
  expect(carrying('c', 0, false)).toBe(false)
})
