// What a settled action card says of how it ended. Ways it could break, written first:
//  - a sent batch with failed items says "Sent." and what went out, so the failure reads as a clean send;
//  - a sent batch with none failed loses the server's words.
import { describe, expect, it } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { outcomeOf } from './ask-card'

const sentBatch = (failedCount?: number) => ({
  state: 'sent', approverKind: 'person', result: 'Sent. 9 of 12 went out',
  batch: { itemCount: 12, firstLines: [], firstRows: [], totals: { records: 12, units: 12, unitsLabel: 'orders' }, ...(failedCount ? { failedCount } : {}) },
}) as unknown as ActionCard

describe('outcomeOf a sent batch', () => {
  it('says how many of how many didn\'t go out when some failed', () => {
    expect(outcomeOf(sentBatch(3))).toBe('3 of 12 didn’t go out.')
  })
  it('keeps the server\'s words when none failed', () => {
    expect(outcomeOf(sentBatch())).toBe('Sent. 9 of 12 went out')
  })
})
