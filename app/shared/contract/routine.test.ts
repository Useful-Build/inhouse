// A routine's row facts that grow without a migration: the last finished run's tools and write, and its open question.
// Ways it can fail:
//  - a tool key list or write kind outside the shape is accepted;
//  - an older client's optional fields break a last run that doesn't carry them.
import { describe, expect, test } from 'vitest'
import { RoutineDefSchema } from './routine.ts'

const at = { iso: '2026-01-01T00:00:00.000Z', ms: Date.parse('2026-01-01T00:00:00.000Z') }
const routine = { id: 'r1', name: 'n', what: 'w', freq: 'Daily', day: '', time: { hour: 9, minute: 0 }, next: at, need: 0, rev: 1 }
const last = { at, result: 'It finished' }

describe('RoutineDef.last', () => {
  test('carries the last finished run\'s tools, write and open question when present', () => {
    const parsed = RoutineDefSchema.parse({
      ...routine,
      last: { ...last, tools: ['shopify', 'mcp:desk', 'slack'], write: 'slack', openQuestion: { isSelf: false, waitingOn: 'Sam Mercer' } },
    })
    expect(parsed.last).toEqual({ ...last, tools: ['shopify', 'mcp:desk', 'slack'], write: 'slack', openQuestion: { isSelf: false, waitingOn: 'Sam Mercer' } })
    expect(RoutineDefSchema.parse({ ...routine, last }).last).toEqual(last)
  })

  test('refuses a write kind outside slack and tools, an empty tool key, or an open question with no boolean', () => {
    for (const lastBad of [
      { ...last, write: 'email' },
      { ...last, tools: [''] },
      { ...last, openQuestion: { waitingOn: 'Sam Mercer' } },
    ]) {
      expect(RoutineDefSchema.safeParse({ ...routine, last: lastBad }).success, JSON.stringify(lastBad)).toBe(false)
    }
  })
})
