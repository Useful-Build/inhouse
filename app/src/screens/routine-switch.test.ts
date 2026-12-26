// A routine's "Next run" beside its switch, while the agent is paused or not. How it could break, written down before the
// code: the Routines row promises a next run for a routine switched off, which won't run.
import { describe, expect, test } from 'vitest'
import fc from 'fast-check'
import { rowNextRun } from './routine-next-run'

describe('rowNextRun', () => {
  const date = () => 'Mon 7:00 AM'
  test('a routine switched off reads Off, not a date; one that is on reads its date', () => {
    expect(rowNextRun({ on: false, locked: false }, false, date)).toBe('Off')
    expect(rowNextRun({ on: true, locked: false }, false, date)).toBe('Mon 7:00 AM')
  })
  test('an unlocked routine shows a date only when it is on and the agent is not paused', () => {
    fc.assert(fc.property(fc.boolean(), fc.boolean(), (on, paused) => {
      const text = rowNextRun({ on, locked: false }, paused, date)
      expect(text === 'Mon 7:00 AM').toBe(on && !paused)
      if (paused) expect(text).toBe('Paused')
    }))
  })
  test('a locked routine shows the date its stage plans, whatever its switch or the pause', () => {
    fc.assert(fc.property(fc.boolean(), fc.boolean(), (on, paused) => {
      expect(rowNextRun({ on, locked: true }, paused, date)).toBe('Mon 7:00 AM')
    }))
  })
})
