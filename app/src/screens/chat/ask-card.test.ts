// What a settled action card says of how it ended. Ways it could break, written first:
//  - a sent batch with failed items says "Sent." and what went out, so the failure reads as a clean send;
//  - a sent batch with none failed loses the server's words;
//  - a batch that failed in part and was stopped part way says "3 of 12 didn't go out" and drops the items that moved to a new card.
import { describe, expect, it } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { kickerOf, outcomeOf } from './ask-card'

const sentBatch = (failedCount?: number, result = 'Sent. 9 of 12 went out') => ({
  state: 'sent', approverKind: 'person', result,
  batch: { itemCount: 12, firstLines: [], firstRows: [], totals: { records: 12, units: 12, unitsLabel: 'orders' }, ...(failedCount ? { failedCount } : {}) },
}) as unknown as ActionCard

describe('outcomeOf a sent batch', () => {
  it('keeps the server\'s words and says how many didn\'t go out when some failed', () => {
    expect(outcomeOf(sentBatch(3))).toBe('Sent. 9 of 12 went out. 3 didn’t go out.')
  })
  it('keeps the server\'s words when none failed', () => {
    expect(outcomeOf(sentBatch())).toBe('Sent. 9 of 12 went out')
  })
  it('does not drop the items that moved when a batch both failed in part and stopped', () => {
    const stopped = 'Sent. 4 of 12 went out. The other 6 moved to a new card.'
    expect(outcomeOf(sentBatch(2, stopped))).toBe(`${stopped} 2 didn’t go out.`)
  })
  it('does not double the full stop', () => {
    expect(outcomeOf(sentBatch(3, 'Sent.'))).toBe('Sent. 3 didn’t go out.')
  })
})

describe('kickerOf a sent card', () => {
  it('says Partly done when some of a batch didn\'t go out', () => {
    expect(kickerOf(sentBatch(3))).toBe('Partly done')
  })
  it('says Done when all of it went out', () => {
    expect(kickerOf(sentBatch())).toBe('Done')
  })
})
