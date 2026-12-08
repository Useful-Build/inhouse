import { describe, expect, test } from 'vitest'
import fc from 'fast-check'
import type { MessagePart } from '../../agent/types'
import { answerText, foldLabel, noteGroups, ownCard, turnKey, turnLayout, turnSlots, type AgentMsg } from './bubbles'
import type { TurnStep } from './view'

const msg = (n: number, part: MessagePart): AgentMsg => ({ id: `t1.${n}`, role: 'agent', trace: 't1', part })
const text = (n: number) => msg(n, { type: 'text', text: `note ${n}` })
const ask = (n: number) => msg(n, { type: 'ask', actionId: `a_${n}` as never })
const draft = (n: number) => msg(n, { type: 'approval', problemId: `p${n}` })
const step = (id: string, after: number): TurnStep => ({ id, label: `Step ${id}`, after })

describe('turnLayout (option B)', () => {
  test('the last text part is the answer card; the notes before it fold, cards stay in place', () => {
    const ms = [text(0), ask(1), text(2), text(3), text(4)]
    const l = turnLayout(ms)
    expect(l.answer.map(m => m.id)).toEqual(['t1.4'])
    expect(l.folded.map(m => m.id)).toEqual(['t1.0', 't1.2', 't1.3'])
    expect(l.lead.map(m => m.id)).toEqual(['t1.0', 't1.1', 't1.2', 't1.3'])
  })

  test('a single note folds too, so the answer card stands alone', () => {
    const l = turnLayout([text(0), text(1)])
    expect(l.folded.map(m => m.id)).toEqual(['t1.0'])
    expect(turnSlots([text(0), text(1)], l).map(x => x.kind)).toEqual(['answer'])
    expect(l.answer.map(m => m.id)).toEqual(['t1.1'])
  })

  test('no note before the answer: nothing folds', () => {
    expect(turnLayout([text(0)]).folded).toEqual([])
  })

  test('a table just before the answer\'s words opens its card; one before a note stays in place', () => {
    const table = (n: number) => msg(n, { type: 'table', table: { title: 'T', summary: 's', rows: [] } as never })
    const l = turnLayout([text(0), table(1), text(2), table(3), table(4), text(5)])
    expect(l.answer.map(m => m.id)).toEqual(['t1.3', 't1.4', 't1.5'])
    expect(l.lead.map(m => m.id)).toEqual(['t1.0', 't1.1', 't1.2'])
  })

  test('what follows the last text joins its card, drafts after it; a turn with no text keeps everything in the card', () => {
    const l = turnLayout([text(0), msg(1, { type: 'table', table: { title: 'T', summary: 's', rows: [] } as never }), draft(2)])
    expect(l.answer.map(m => m.id)).toEqual(['t1.0', 't1.1'])
    expect(l.drafts.map(m => m.id)).toEqual(['t1.2'])
    const e = turnLayout([msg(0, { type: 'error', text: 'x', retryQuestion: '' }), draft(1)])
    expect(e.answer.map(m => m.id)).toEqual(['t1.0'])
    expect(e.drafts.map(m => m.id)).toEqual(['t1.1'])
    expect(e.lead).toEqual([])
  })

  test('property: every part shows exactly once (folded notes in the row), in its order, and the card leads with the last text', () => {
    const kinds = fc.array(fc.constantFrom('text', 'ask', 'approval'), { maxLength: 12 })
    fc.assert(fc.property(kinds, ks => {
      const ms = ks.map((k, i) => (k === 'text' ? text(i) : k === 'ask' ? ask(i) : draft(i)))
      const l = turnLayout(ms)
      const shown = [...l.lead, ...l.answer, ...l.drafts].map(m => m.id)
      expect([...shown].sort()).toEqual(ms.map(m => m.id).sort())
      expect(new Set(shown).size).toBe(shown.length)
      expect(l.lead.map(m => m.id)).toEqual(ms.slice(0, l.lead.length).map(m => m.id))
      const texts = ms.filter(m => m.part.type === 'text')
      if (texts.length > 0) expect(l.answer[0].id).toBe(texts.at(-1)!.id)
      else expect(l.lead).toEqual([])
      // Every note before the answer folds, however many there are.
      expect(l.folded.map(m => m.id)).toEqual(l.lead.filter(m => m.part.type === 'text').map(m => m.id))
      // A draft or an action card is never inside the answer card.
      expect(l.answer.some(ownCard)).toBe(false)
      // Its element stays from live to the end: the same key, the same kind of item, in the same list.
      const live = new Map(turnSlots(ms, null).map(x => [x.key, x.kind]))
      const done = new Map(turnSlots(ms, l).map(x => [x.key, x.kind]))
      for (const m of ms.filter(ownCard)) expect([live.get(m.id), done.get(m.id)], m.id).toEqual(['part', 'part'])
    }))
  })

  test('an action card after the answer\'s words stays its own card at turn end, with the key it had while live', () => {
    const ms = [text(0), text(1), ask(2)]
    const l = turnLayout(ms)
    expect(l.answer.map(m => m.id)).toEqual(['t1.1'])
    expect(l.drafts.map(m => m.id)).toEqual(['t1.2'])
    expect(turnSlots(ms, null).map(x => [x.kind, x.key])).toEqual([['note', 't1.0'], ['note', 't1.1'], ['part', 't1.2']])
    // The last note steps up into the answer card (same key, so the same element), the note before it folds into the steps row; the card keeps its own.
    expect(turnSlots(ms, l).map(x => [x.kind, x.key])).toEqual([['answer', 't1.1'], ['part', 't1.2']])
    // No text at all: the action card stands alone, there is no answer card.
    expect(turnSlots([ask(0)], turnLayout([ask(0)])).map(x => [x.kind, x.key])).toEqual([['part', 't1.0']])
  })
})

describe('the answer\'s words', () => {
  test('Copy, Reply and a report take the answer card\'s text, not the folded notes before it', () => {
    expect(answerText([text(0), text(1), text(2)])).toBe('note 2')
    const table = msg(1, { type: 'table', table: { title: 'T', summary: 's', rows: [] } as never })
    expect(answerText([text(0), table, text(2), text(3)])).toBe('note 3')
    // A turn with no text has no words of its own.
    expect(answerText([msg(0, { type: 'error', text: 'x', retryQuestion: '' })])).toBe('')
  })
})

describe('the steps row', () => {
  test('says how many updates and steps, the steps left out while unknown or none', () => {
    expect(foldLabel(1, 3)).toBe('1 update · 3 steps')
    expect(foldLabel(4, 9)).toBe('4 updates · 9 steps')
    expect(foldLabel(2, 1)).toBe('2 updates · 1 step')
    expect(foldLabel(3, undefined)).toBe('3 updates')
    expect(foldLabel(3, 0)).toBe('3 updates')
  })

  test('opened, each note comes with the steps that followed it, steps before the first note first', () => {
    const notes = [text(0), text(2)]
    const g = noteGroups(notes, [step('a', 0), step('b', 1), step('c', 1), step('d', 2), step('e', 3)])
    expect(g.map(x => [x.note?.id ?? null, x.steps.map(s => s.id)])).toEqual([
      [null, ['a']], ['t1.0', ['b', 'c']], ['t1.2', ['d', 'e']],
    ])
    // A note with no steps after it still shows; nothing before the first note leaves no empty group.
    expect(noteGroups(notes, []).map(x => x.note?.id)).toEqual(['t1.0', 't1.2'])
  })
})

describe('row keys', () => {
  test('a turn is keyed by the question before it and its place after it', () => {
    expect(turnKey('local-k1', 0)).toBe('turn:local-k1:0')
    expect(turnKey(null, 1)).toBe('turn:top:1')
  })
})
