// The cheaper mode a cap_reached failure names (S-45 round 1). Fails if a turn already on the cheapest mode, a routine's
// turn or a job's turn is told to pick a cheaper model, or a person's turn on a dearer one isn't.
import { describe, expect, it } from 'vitest'
import { cheaperMode } from './cheaper-mode.ts'

describe('cheaperMode', () => {
  const person = { owner_id: 'm_owner', job_id: null }
  it('names Instant for a person on Max, Smart or Fast', () => {
    for (const picker_id of ['fable', 'opus', 'sonnet']) expect(cheaperMode({ ...person, picker_id })).toBe('Instant')
  })
  it('names nothing for a turn already on Instant, a routine, a job or an unknown picker', () => {
    expect(cheaperMode({ ...person, picker_id: 'haiku' })).toBeNull()
    expect(cheaperMode({ owner_id: 'm_system', job_id: null, picker_id: 'sonnet' })).toBeNull()
    expect(cheaperMode({ owner_id: 'm_owner', job_id: 'j_1', picker_id: 'sonnet' })).toBeNull()
    expect(cheaperMode({ ...person, picker_id: 'gone' })).toBeNull()
  })
})
