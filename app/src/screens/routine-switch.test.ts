// A routine's switch while the agent is paused. Ways it could break, written down before the code:
//  - the global pause turns every enabled routine's switch off, so it reads as disabled;
//  - a click on that switch then saves "off" for a routine the person meant to keep on (or "on" for one that was off);
//  - the Routines row promises a next run for a routine switched off, which won't run.
import { describe, expect, test } from 'vitest'
import fc from 'fast-check'
import { routineSwitch } from './routine-switch'
import { rowNextRun } from './routine-next-run'

describe('routineSwitch', () => {
  test('an enabled routine shows on while the agent is paused, and a click saves it off', () => {
    expect(routineSwitch({ on: true }, true)).toEqual({ on: true, turnsTo: false })
  })
  test('a routine switched off shows off while paused, and a click saves it on', () => {
    expect(routineSwitch({ on: false }, true)).toEqual({ on: false, turnsTo: true })
  })
  test('the switch is the routine\'s own setting whatever the pause, and a click always saves the other one', () => {
    fc.assert(fc.property(fc.boolean(), fc.boolean(), (on, paused) => {
      const s = routineSwitch({ on }, paused)
      expect(s.on).toBe(on)
      expect(s.turnsTo).toBe(!s.on)
      expect(routineSwitch({ on }, !paused)).toEqual(s)
    }))
  })
})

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
