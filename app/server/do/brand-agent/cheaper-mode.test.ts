// The cheaper mode a cap_reached failure names (S-45 round 1). Fails if a turn already on the cheapest mode, a routine's
// turn or a job's turn is told to pick a cheaper model, if a person's turn on a dearer one isn't, or (P5, #922) if the
// cheapest mode is named after the brand switched it off.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { CATALOG } from '../../model/catalog.ts'
import { cheaperMode } from './cheaper-mode.ts'

describe('cheaperMode', () => {
  const person = { owner_id: 'm_owner', job_id: null, cheaper_on: 1 }
  it('names Instant for a person on Max, Smart or Fast', () => {
    for (const picker_id of ['fable', 'opus', 'sonnet']) expect(cheaperMode({ ...person, picker_id })).toBe('Instant')
  })
  it('names nothing for a turn already on Instant, a routine, a job or an unknown picker', () => {
    expect(cheaperMode({ ...person, picker_id: 'haiku' })).toBeNull()
    expect(cheaperMode({ ...person, owner_id: 'm_system', picker_id: 'sonnet' })).toBeNull()
    expect(cheaperMode({ ...person, job_id: 'j_1', picker_id: 'sonnet' })).toBeNull()
    expect(cheaperMode({ ...person, picker_id: 'gone' })).toBeNull()
  })
  it('names nothing when the brand had Instant switched off, whatever the turn', () => {
    fc.assert(fc.property(fc.constantFrom(...CATALOG.map(m => m.id), 'gone'), fc.constantFrom('m_owner', 'm_system'), fc.constantFrom(null, 'j_1'),
      (picker_id, owner_id, job_id) => cheaperMode({ picker_id, owner_id, job_id, cheaper_on: 0 }) === null))
  })
})
