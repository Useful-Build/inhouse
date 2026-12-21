// A routine run's report, opened from Last runs. Ways it can fail, written first: the page (newest first) shows upside
// down; the routine's prompt shows as if someone asked it; "Ask about this" sends more than a quote may hold, cuts a word
// in half, or carries the parts that aren't words (a table) as text; a note the agent wrote while it worked shows as the
// report, or goes into the quote; a card or a table goes with the notes; an earlier turn's own report goes too, as
// when the run carried on after an answered question (its two turns then sit side by side with no row between them).
import { describe, expect, test } from 'vitest'
import { fc, test as fcTest } from '@fast-check/vitest'
import { runs } from '../../shared/testing/prop-runs'
import type { MessagePart, StoredMessage } from '../agent/types'
import { checkReport } from '../../shared/check-report'
import { QUOTE_MAX, reportParts, reportQuote, withNewestPage } from './routine-run'

const at = { iso: new Date(0).toISOString(), ms: 0 }
const where = (pos: number) => ({ turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', pos, at })
const agentSaid = (pos: number, text: string): StoredMessage => ({ id: `a${pos}`, role: 'agent', part: { type: 'text', text }, trace: 'r_x', ...where(pos) })
const agentMade = (pos: number, part: MessagePart): StoredMessage => ({ id: `a${pos}`, role: 'agent', part, trace: 'r_x', ...where(pos) })
const prompt: StoredMessage = { id: 'u0', role: 'user', text: 'Check the payouts', ...where(0) }
/** A row between two of the run's turns. */
const between = (pos: number): StoredMessage => ({ id: `e${pos}`, role: 'event', text: '', ...where(pos) })
const table = { type: 'table', table: { title: 'Stock', summary: '1 low', rows: [] } } as unknown as MessagePart

describe('reportParts', () => {
  test('the agent parts only, oldest first, from a page that is newest first', () => {
    expect(reportParts([agentSaid(3, 'second'), between(2), agentSaid(1, 'first'), prompt]).map(p => p.id)).toEqual(['a1', 'a3'])
  })
  test('the notes the agent wrote while it worked are left out, of the quote too; its cards and tables stay in place', () => {
    const ask: MessagePart = { type: 'ask', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA' }
    const parts = reportParts([agentSaid(6, 'Two items are low.'), agentMade(5, table), agentSaid(4, 'Now the stock.'), agentMade(3, ask), agentMade(2, table), agentSaid(1, 'Plain JS needed.'), prompt])
    expect(parts.map(p => p.id)).toEqual(['a2', 'a3', 'a5', 'a6'])
    expect(reportQuote(parts)).toBe('Two items are low.')
  })
  test('a finding is never folded: the line before a card, and a text of more than one line, stay in the report and its quote', () => {
    const ask: MessagePart = { type: 'ask', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA' }
    const found = "3 SKUs are under 5 units: A, B, C. I'm drafting the reorder."
    const drafted = reportParts([agentSaid(4, 'The draft is waiting for approval.'), agentMade(3, ask), agentSaid(2, found), agentSaid(1, 'Plain JS needed.'), prompt])
    expect(drafted.map(p => p.id)).toEqual(['a2', 'a3', 'a4'])
    expect(reportQuote(drafted)).toBe(`${found}\n\nThe draft is waiting for approval.`)
    const asked = reportParts([agentSaid(3, 'I ordered from Alder.'), agentMade(2, { type: 'question', questionId: 'q_AAAAAAAAAAAAAAAAAAAAAA' }), agentSaid(1, 'Two suppliers have it.')])
    expect(asked.map(p => p.id)).toEqual(['a1', 'a2', 'a3'])
    const list = 'Low this week:\n- Fern mug, 4 left\n- Trail socks, 2 left'
    const tabled = reportParts([agentSaid(4, 'That is every item.'), agentSaid(3, 'Checking once more.'), agentMade(2, table), agentSaid(1, list)])
    expect(tabled.map(p => p.id)).toEqual(['a1', 'a2', 'a4'])
  })
  test("a turn that carried on with no row between keeps the first turn's report: each turn's own notes go, never its words", () => {
    const resumed = (pos: number, text: string): StoredMessage => ({ ...agentSaid(pos, text), turnId: 't_BBBBBBBBBBBBBBBBBBBBBB' })
    const parts = reportParts([resumed(4, 'I drafted the order.'), resumed(3, 'Now the order.'), agentSaid(2, 'Two items are low.'), agentSaid(1, 'Let me check the stock.'), prompt])
    expect(parts.map(p => p.id)).toEqual(['a2', 'a4'])
    expect(reportQuote(parts)).toBe('Two items are low.\n\nI drafted the order.')
  })
})

describe('withNewestPage', () => {
  test("the newest page as it is now, a message replaced by its id, and the older pages read so far kept", () => {
    const running: StoredMessage = { ...agentSaid(1, 'This check is still running.'), id: 'rc_x.report' }
    const report: StoredMessage = { ...agentSaid(1, 'I checked Shopify. Nothing needs you today.'), id: 'rc_x.report' }
    const older = agentSaid(-1, 'from an older page')
    const merged = withNewestPage({ messages: [running, prompt, older], next: 'older-cursor' }, { messages: [report, prompt], next: 'first-cursor' }, 'rc_x')
    expect(merged.messages.map(m => m.id)).toEqual(['rc_x.report', 'u0', 'a-1'])
    // The older pages stay, so the cursor is still theirs.
    expect(merged.next).toBe('older-cursor')
    expect(reportParts(merged.messages).map(p => (p.part.type === 'text' ? p.part.text : ''))).toEqual(['from an older page', 'I checked Shopify. Nothing needs you today.'])
  })
  test('a new page that shares nothing with what was read stands alone with its own cursor: no hole "Show earlier" can\'t fill', () => {
    const read = { messages: [agentSaid(2, 'two'), agentSaid(1, 'one'), prompt], next: null }
    const newest = { messages: [agentSaid(60, 'sixty'), agentSaid(59, 'fifty-nine')], next: 'below-59' }
    expect(withNewestPage(read, newest, 'rc_x')).toEqual(newest)
    // A store check's report rides on every newest page under the same id: it is no sign the pages meet. A run opened
    // while it ran, then read again once it wrote past a page, still stands alone.
    const running = { ...agentSaid(3, 'This check is still running.'), id: 'rc_x.report' }
    const ended = { messages: [{ ...agentSaid(61, 'I checked Shopify.'), id: 'rc_x.report' }, agentSaid(60, 'sixty'), agentSaid(59, 'fifty-nine')], next: 'below-59' }
    expect(withNewestPage({ messages: [running, agentSaid(2, 'two'), agentSaid(1, 'one'), prompt], next: null }, ended, 'rc_x')).toEqual(ended)
    // Only this run's own report: any other message, whatever its id, still says the pages meet.
    const lookalike = { ...agentSaid(60, 'sixty'), id: 'rc_other.report' }
    expect(withNewestPage({ messages: [lookalike, prompt], next: null }, { messages: [lookalike], next: 'below-60' }, 'rc_x').next).toBeNull()
    // Nothing read yet is the same case.
    expect(withNewestPage({ messages: [], next: null }, newest, 'rc_x')).toEqual(newest)
  })
})

describe('reportQuote', () => {
  test("a store check's fullest report still fits a quote, cut at a word", () => {
    const cards = Array.from({ length: 15 }, (_, i) => ({ title: `${i} ${'t'.repeat(117)}`, sub: 'sub words '.repeat(20).trim(), next: 'next words '.repeat(12).trim() }))
    const text = checkReport({ state: 'result', cards, checked: ['Shopify', 'Stripe'], unread: ['refunds'] })
    expect(text.length).toBeGreaterThan(QUOTE_MAX)
    const q = reportQuote([{ part: { type: 'text', text } }])
    expect(q.length).toBeLessThanOrEqual(QUOTE_MAX)
    expect(q.endsWith('…')).toBe(true)
    expect(text.startsWith(q.slice(0, -1))).toBe(true)
  })

  test('the text parts joined, a table left out, and nothing when the run wrote no words', () => {
    expect(reportQuote(reportParts([agentSaid(1, ' Two items are low. '), between(2), agentSaid(3, 'Reorder the pack.'), agentMade(4, table)]))).toBe('Two items are low.\n\nReorder the pack.')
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
