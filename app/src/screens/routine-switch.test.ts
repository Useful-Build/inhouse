// A routine's "Next run" beside its switch, while the agent is paused or not. How it could break, written down before the
// code: the Routines row promises a next run for a routine switched off, which won't run.
import { describe, expect, test } from 'vitest'
import fc from 'fast-check'
import { rowNextRun } from './routine-next-run'

describe('rowNextRun', () => {
  const date = () => 'Mon 7:00 AM'
  test('a routine switched off reads Off, not a date; one that is on reads its date', () => {
    expect(rowNextRun({ on: false }, false, date)).toBe('Off')
    expect(rowNextRun({ on: true }, false, date)).toBe('Mon 7:00 AM')
  })
  test('an unlocked routine shows a date only when it is on and the agent is not paused', () => {
    fc.assert(fc.property(fc.boolean(), fc.boolean(), (on, paused) => {
      const text = rowNextRun({ on }, paused, date)
      expect(text).toBe(!on ? 'Off' : paused ? 'Paused' : 'Mon 7:00 AM')
    }))
  })
})
