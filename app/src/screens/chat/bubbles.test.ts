import { describe, expect, test } from 'vitest'
import fc from 'fast-check'
import type { MessagePart } from '../../agent/types'
import { answerText, askedAgain, mayBeAnswer, noteGroups, ownCard, rowNotesOf, turnKey, turnLayout, turnSlots, workedLabel, workedMsOf, type AgentMsg, type Folds } from './bubbles'
import type { ChatEvent } from '../../../shared/contract/runs'
import type { LiveFrame } from '../../agent/types'
import { withFrames, withStored, type LiveTurn } from '../../state/live-words'
import { liveKind } from './status'
import { emptyView, reduce, type TurnStep } from './view'
import { runs } from '../../../shared/testing/prop-runs.ts'

const msg = (n: number, part: MessagePart): AgentMsg => ({ id: `t1.${n}`, role: 'agent', trace: 't1', part })
const text = (n: number) => msg(n, { type: 'text', text: `note ${n}` })
const ask = (n: number) => msg(n, { type: 'ask', actionId: `a_${n}` as never })
const draft = (n: number) => msg(n, { type: 'approval', problemId: `p${n}` })
const rule = (n: number) => msg(n, { type: 'memory', rule: { key: `mem_${n}`, rev: 1, text: 'We restock on Fridays' } })
const question = (n: number) => msg(n, { type: 'question', questionId: `q_${n}` as never })
/** Folds the cards named, leaves the ones named unknown out, keeps every other part. */
const folding = (settled: string[], unknown: string[] = []): Folds => m => (settled.includes(m.id) ? true : unknown.includes(m.id) ? undefined : false)
const step = (id: string, after: number): TurnStep => ({ id, label: `Step ${id}`, after })

describe('a live note just before a code mode call', () => {
  const tooled = (id: string, after: number, tool: string): TurnStep => ({ ...step(id, after), tool })
  test('draws in the steps row from the start; progress notes before other steps stay bubbles', () => {
    // Three progress notes, each before an order search (the demo's Black Friday turn), then a word about code before
    // a script, then the answer's words being written.
    const ms = [text(0), text(1), text(2), text(3), text(4)]
    const steps = [tooled('s0', 1, 'mcp__apps__shopify_orders_search'), tooled('s1', 2, 'mcp__apps__shopify_orders_search'),
      tooled('s2', 3, 'mcp__apps__shopify_orders_search'), tooled('s3', 4, 'mcp__apps__code_describe'), tooled('s4', 4, 'mcp__apps__code_run')]
    const row = rowNotesOf(ms, steps, 't1')
    expect(row.notes.map(m => m.id)).toEqual(['t1.3'])
    expect(turnSlots(ms, null, undefined, row.notes).map(x => [x.kind, x.key])).toEqual([['note', 't1.0'], ['note', 't1.1'], ['note', 't1.2'], ['note', 't1.4']])
    // The row lists the note with the steps after it, as the folded row does at the end.
    expect(noteGroups(row.notes, row.steps).map(g => [g.note?.id ?? null, g.steps.map(x => x.id)])).toEqual([[null, ['s0', 's1', 's2']], ['t1.3', ['s3', 's4']]])
    // At the end it is a folded note like the others, and the newest words are the answer.
    const l = turnLayout(ms)
    expect(l.folded.map(m => m.id)).toEqual(['t1.0', 't1.1', 't1.2', 't1.3'])
  })

  test('a note with no step after it yet, or one whose next step is another tool, stays a bubble', () => {
    const ms = [text(0), text(1)]
    expect(rowNotesOf(ms, [tooled('s0', 1, 'Bash')], 't1').notes).toEqual([])
    expect(rowNotesOf(ms, [step('s0', 0)], 't1').notes).toEqual([])
    expect(rowNotesOf(ms, [], 't1').notes).toEqual([])
  })

  test("a turn resumed after a question counts only its own notes, never the earlier turn's in the same block", () => {
    const earlier: AgentMsg = { id: 't0.0', role: 'agent', trace: 't0', part: { type: 'text', text: 'before the question' } }
    const ms = [earlier, text(0)]
    const row = rowNotesOf(ms, [tooled('s0', 1, 'mcp__apps__code_run')], 't1')
    expect(row.notes.map(m => m.id)).toEqual(['t1.0'])
    expect(turnSlots(ms, null, undefined, row.notes).map(x => x.key)).toEqual(['t0.0'])
  })
})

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
    // Each card settled, waiting or not read yet; text is never a card.
    const parts = fc.array(fc.tuple(fc.constantFrom('text', 'ask', 'approval', 'question'), fc.constantFrom<boolean | undefined>(true, false, undefined)), { maxLength: 12 })
    fc.assert(fc.property(parts, ps => {
      const ms = ps.map(([k], i) => (k === 'text' ? text(i) : k === 'ask' ? ask(i) : k === 'question' ? question(i) : draft(i)))
      const state = new Map(ps.map(([k, s], i) => [ms[i].id, k === 'text' ? false : s]))
      const folds: Folds = m => state.get(m.id)
      const l = turnLayout(ms, folds)
      const stays = ms.filter(m => state.get(m.id) === false)
      const shown = [...l.lead, ...l.answer, ...l.drafts].map(m => m.id)
      expect([...shown].sort()).toEqual(stays.map(m => m.id).sort())
      expect(new Set(shown).size).toBe(shown.length)
      expect(l.lead.map(m => m.id)).toEqual(stays.slice(0, l.lead.length).map(m => m.id))
      // The settled cards are the row's, in order, each after the notes folded before it; a card not read yet is nowhere.
      expect(l.cards.map(c => c.m.id)).toEqual(ms.filter(m => state.get(m.id) === true).map(m => m.id))
      for (const c of l.cards) expect(c.after).toBe(l.folded.filter(n => ms.indexOf(n) < ms.indexOf(c.m)).length)
      // Live, a settled card has left; one not read yet still shows.
      expect(turnSlots(ms, null, folds).map(x => x.key)).toEqual(ms.filter(m => state.get(m.id) !== true).map(m => m.id))
      const texts = ms.filter(m => m.part.type === 'text')
      if (texts.length > 0) expect(l.answer[0].id).toBe(texts.at(-1)!.id)
      else expect(l.lead).toEqual([])
      // Every note before the answer folds, however many there are.
      expect(l.folded.map(m => m.id)).toEqual(l.lead.filter(m => m.part.type === 'text').map(m => m.id))
      // A draft or an action card is never inside the answer card.
      expect(l.answer.some(ownCard)).toBe(false)
      // A card that stays keeps its element from live to the end: the same key, the same kind of item, in the same list.
      const live = new Map(turnSlots(ms, null, folds).map(x => [x.key, x.kind]))
      const done = new Map(turnSlots(ms, l, folds).map(x => [x.key, x.kind]))
      for (const m of stays.filter(ownCard)) expect([live.get(m.id), done.get(m.id)], m.id).toEqual(['part', 'part'])
      // With no words, no answer card holds a question (alone it would be an empty card), and it keeps its element too.
      if (texts.length === 0) for (const m of stays.filter(x => x.part.type === 'question')) expect([live.get(m.id), done.get(m.id)], m.id).toEqual(['part', 'part'])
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

  test('a waiting question with no words before it stands on its own at turn end: no answer card around it', () => {
    // The composer asks it, so the thread draws nothing for it: an answer card of it alone was an empty bubble.
    expect(turnSlots([question(0)], turnLayout([question(0)])).map(x => [x.kind, x.key])).toEqual([['part', 't1.0']])
    const e = turnLayout([msg(0, { type: 'error', text: 'x', retryQuestion: '' }), question(1)])
    expect([e.answer.map(m => m.id), e.drafts.map(m => m.id)]).toEqual([['t1.0'], ['t1.1']])
    // After the answer's words it is still the card's last part, as before.
    expect(turnLayout([text(0), question(1)]).answer.map(m => m.id)).toEqual(['t1.0', 't1.1'])
  })

  test('a settled approval or an answered question leaves the thread for the steps row, after the notes before it', () => {
    // The agent noted, asked, was answered, noted again and answered: the question is a step after the first note.
    const ms = [text(0), question(1), text(2), text(3), ask(4)]
    const l = turnLayout(ms, folding(['t1.1', 't1.4']))
    expect(l.cards.map(c => [c.m.id, c.after])).toEqual([['t1.1', 1], ['t1.4', 2]])
    expect(l.folded.map(m => m.id)).toEqual(['t1.0', 't1.2'])
    expect(turnSlots(ms, l).map(x => [x.kind, x.key])).toEqual([['answer', 't1.3']])
    // A question inside the answer's card (it came after the words) leaves the card too.
    expect(turnLayout([text(0), question(1)], folding(['t1.1'])).answer.map(m => m.id)).toEqual(['t1.0'])
    // Waiting, it stays where it came.
    expect(turnLayout([text(0), question(1)], folding([])).answer.map(m => m.id)).toEqual(['t1.0', 't1.1'])
  })

  test('a card not read yet shows while live, and an ended turn leaves it out until it is known', () => {
    const ms = [text(0), ask(1)]
    expect(turnSlots(ms, null, folding([], ['t1.1'])).map(x => x.key)).toEqual(['t1.0', 't1.1'])
    const l = turnLayout(ms, folding([], ['t1.1']))
    expect([...l.answer, ...l.drafts, ...l.cards.map(c => c.m)].map(m => m.id)).toEqual(['t1.0'])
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
  test('says how long the turn worked, in seconds, minutes and seconds, or hours and minutes', () => {
    expect(workedLabel(4_000)).toBe('Worked for 4s')
    expect(workedLabel(88_400)).toBe('Worked for 1m 28s')
    expect(workedLabel(60_000)).toBe('Worked for 1m 0s')
    expect(workedLabel(3_780_000)).toBe('Worked for 1h 3m')
    // Under half a second still worked: never "0s".
    expect(workedLabel(120)).toBe('Worked for 1s')
    // Not known yet (its runs not read), or never (no run to read).
    expect(workedLabel(undefined)).toBe('Worked')
    expect(workedLabel(null)).toBe('Worked')
  })

  test('a turn\'s worked time sums its runs once each, and gives no number while any run is unread or unreadable', () => {
    const traces: Record<string, { durationMs: number } | null | undefined> = { a: { durationMs: 30_000 }, b: { durationMs: 58_400 }, gone: null, later: undefined }
    const read = (id: string) => traces[id]
    expect(workedMsOf(['a', 'a', 'b'], read)).toBe(88_400)
    // A client-made message has no run; it neither counts nor hides the number.
    expect(workedMsOf(['', 'a'], read)).toBe(30_000)
    expect(workedMsOf(['a', 'gone'], read)).toBeNull()
    expect(workedMsOf(['a', 'later'], read)).toBeNull()
    expect(workedMsOf([''], read)).toBeNull()
  })

  test('property: the words always name a whole, rounded time', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 30 * 3_600_000 }), ms => {
      const m = /^Worked for (?:(\d+)s|(\d+)m (\d+)s|(\d+)h (\d+)m)$/.exec(workedLabel(ms))
      expect(m, workedLabel(ms)).not.toBeNull()
      const s = Math.max(1, Math.round(ms / 1000))
      const told = m![1] !== undefined ? Number(m![1]) : m![2] !== undefined ? Number(m![2]) * 60 + Number(m![3]) : Number(m![4]) * 3600 + Number(m![5]) * 60
      expect(told).toBe(s >= 3600 ? s - (s % 60) : s)
      if (m![3] !== undefined) expect(Number(m![3])).toBeLessThan(60)
      if (m![5] !== undefined) expect(Number(m![5])).toBeLessThan(60)
    }), { numRuns: runs('default') })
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

  test('opened, a settled card follows the steps after the note it came after', () => {
    const notes = [text(0), text(2)]
    const g = noteGroups(notes, [step('a', 0), step('b', 1)], [{ m: ask(1), after: 1 }, { m: question(3), after: 0 }])
    expect(g.map(x => [x.note?.id ?? null, x.steps.map(s => s.id), x.cards.map(c => c.id)])).toEqual([
      [null, ['a'], ['t1.3']], ['t1.0', ['b'], ['t1.1']], ['t1.2', [], []],
    ])
  })
})

test('a proposed team rule is a card of its own after the answer, and asking a stopped answer again keeps it', () => {
  const l = turnLayout([text(0), rule(1)])
  expect([l.answer.map(m => m.id), l.drafts.map(m => m.id)]).toEqual([['t1.0'], ['t1.1']])
  expect(askedAgain([text(0), rule(1)])).toEqual(['t1.0'])
})

test('a team rule proposed before the answer shows under it, while the answer is written and once the turn ends', () => {
  const ms = [text(0), rule(1), ask(2), text(3)]
  expect(turnSlots(ms, null).map(x => x.key)).toEqual(['t1.0', 't1.2', 't1.3', 't1.1'])
  expect(turnSlots(ms, turnLayout(ms)).map(x => [x.kind, x.key])).toEqual([['part', 't1.2'], ['answer', 't1.3'], ['part', 't1.1']])
  // Proposed with no words yet: the card alone, then the words above it.
  expect(turnSlots([rule(0)], null).map(x => x.key)).toEqual(['t1.0'])
  expect(turnSlots([rule(0), text(1)], null).map(x => x.key)).toEqual(['t1.1', 't1.0'])
})

describe('asking a stopped answer again', () => {
  test('hides its words and note, and keeps the card of a change it already asked for', () => {
    const msgs = [{ id: 'q', role: 'user' as const, text: 'Tag them' }, text(0), ask(1), text(2), { id: 't1.x', role: 'event' as const, text: 'You stopped your Inhouse agent.' }]
    expect(askedAgain(msgs)).toEqual(['q', 't1.0', 't1.2', 't1.x'])
  })
})

describe('row keys', () => {
  test('a turn is keyed by the question before it and its place after it', () => {
    expect(turnKey('local-k1', 0)).toBe('turn:local-k1:0')
    expect(turnKey(null, 1)).toBe('turn:top:1')
  })
})

// A note the model wrote before a tool call drew as the answer card while the call's input was written (its step
// comes only once the input is whole). Ways it could fail: the newest text stays the answer after a live state that came
// since (the runner's Thinking at the tool call's start), after live words of a later block, or after a step; or the
// turn's last words never get the answer's look.
describe('mayBeAnswer', () => {
  const T = 't_Aaaaaaaaaaaaaaaaaaaaaa'
  const AT = { iso: '2026-12-13T10:00:00.000Z', ms: Date.UTC(2026, 11, 13, 10) }
  const started = [
    { type: 'turn.queued', turnId: T, messageId: `${T}.u`, text: 'Sum the CSV', attachments: [], priority: 'next', by: 'm_sam' },
    { type: 'turn.started', turnId: T, model: 'sonnet' },
  ] as const satisfies readonly ChatEvent[]
  const words = (n: number): ChatEvent => ({ type: 'part', turnId: T, messageId: `${T}.${n}`, part: { type: 'text', text: 'Probably TS annotations aren’t supported; plain JS.' }, model: 'sonnet', at: AT })
  const stepEv: ChatEvent = { type: 'step', turnId: T, stepId: `${T}.s0`, label: 'Working through your data', tool: 'Bash' }
  /** The view and live words after `xs`, stored events and live frames in the order they came, as the screen holds them. */
  const after = (xs: readonly (ChatEvent | LiveFrame)[]) => {
    let v = emptyView()
    let live: LiveTurn | undefined
    for (const x of xs) {
      if ('kind' in x) live = withFrames(live, [x])
      else {
        v = reduce(v, x, AT, 'r_Rrrrrrrrrrrrrrrrrrrrrr')
        live = withStored(live, x).turn
      }
    }
    return mayBeAnswer(v, liveKind(v, live))
  }
  const thinking: LiveFrame = { kind: 'state', turnId: T, state: 'thinking' }
  const writing: LiveFrame = { kind: 'state', turnId: T, state: 'writing' }
  const block = (b: number): LiveFrame => ({ kind: 'text', turnId: T, block: b, offset: 0, text: 'More' })

  test('the newest text is the answer only until a tool call, a step or more words follow it', () => {
    const base = [...started, thinking, writing, block(0), words(0)]
    expect(after(base)).toBe(true)
    // The runner's Thinking as the tool call starts: the words were a note (the bug: they stayed the answer card).
    expect(after([...base, thinking])).toBe(false)
    expect(after([...base, thinking, stepEv])).toBe(false)
    expect(after([...base, stepEv])).toBe(false)
    expect(after([...base, writing, block(1)])).toBe(false)
    // The turn's last words, nothing after them: the answer's look from their first word.
    expect(after([...base, thinking, stepEv, thinking, writing, block(1), words(1)])).toBe(true)
  })

  test('anything the run says after the text makes it a note, until another text part is stored', () => {
    // Each later thing: Thinking (a tool call or the next model call), a new block's words, or a step.
    const later = fc.array(fc.constantFrom('thinking', 'words', 'step'), { minLength: 1, maxLength: 6 })
      .map(ks => ks.flatMap((k, i): (ChatEvent | LiveFrame)[] => (k === 'thinking' ? [thinking] : k === 'words' ? [writing, block(i + 1)] : [stepEv])))
    fc.assert(fc.property(later, xs => {
      expect(after([...started, thinking, writing, block(0), words(0), ...xs])).toBe(false)
    }), { numRuns: runs('default') })
  })
})
