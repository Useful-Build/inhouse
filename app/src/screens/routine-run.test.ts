// A routine run's report, opened from Last runs. Ways it can fail, written first: the page (newest first) shows upside
// down; the routine's prompt shows as if someone asked it; "Ask about this" sends more than a quote may hold, cuts a word
// in half, or carries the parts that aren't words (a table) as text.
import { describe, expect, test } from 'vitest'
import { fc, test as fcTest } from '@fast-check/vitest'
import { runs } from '../../shared/testing/prop-runs'
import type { MessagePart, StoredMessage } from '../agent/types'
import { QUOTE_MAX, reportParts, reportQuote } from './routine-run'

const at = { iso: new Date(0).toISOString(), ms: 0 }
const where = (pos: number) => ({ turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', pos, at })
const agentSaid = (pos: number, text: string): StoredMessage => ({ id: `a${pos}`, role: 'agent', part: { type: 'text', text }, trace: 'r_x', ...where(pos) })
const prompt: StoredMessage = { id: 'u0', role: 'user', text: 'Check the payouts', ...where(0) }

describe('reportParts', () => {
  test('the agent parts only, oldest first, from a page that is newest first', () => {
    expect(reportParts([agentSaid(2, 'second'), agentSaid(1, 'first'), prompt]).map(p => p.id)).toEqual(['a1', 'a2'])
  })
})

describe('reportQuote', () => {
  test('the text parts joined, a table left out, and nothing when the run wrote no words', () => {
    const table = { part: { type: 'table', table: { title: 'Stock', summary: '1 low', rows: [] } } as unknown as MessagePart }
    expect(reportQuote([...reportParts([agentSaid(1, ' Two items are low. '), agentSaid(2, 'Reorder the pack.')]), table])).toBe('Two items are low.\n\nReorder the pack.')
    expect(reportQuote([])).toBe('')
  })

  fcTest.prop([fc.array(fc.stringMatching(/^[a-z]{1,12}$/), { minLength: 1, maxLength: 900 })], { numRuns: runs('default') })(
    'fits a quote, and a long report is cut at a word with "…"',
    words => {
      const text = words.join(' ')
      const q = reportQuote([{ part: { type: 'text', text } }])
      expect(q.length).toBeLessThanOrEqual(QUOTE_MAX)
      if (text.length <= QUOTE_MAX) expect(q).toBe(text)
      else {
        expect(q.endsWith('…')).toBe(true)
        expect(text.startsWith(q.slice(0, -1))).toBe(true)
        expect(text[q.length - 1]).toBe(' ')
      }
    },
  )
})
