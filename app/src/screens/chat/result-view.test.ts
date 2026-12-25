// The live view of an action's result turn that the person's Stop ended while it waited. Ways it could break, written first:
//  - the chat says the agent went on once the action was settled, or says a second time that it stopped, though that turn
//    never ran;
//  - one that did run, and was then stopped, loses its line or its stopped note;
//  - a message waiting behind it is no longer the one that starts next;
//  - an answer's turn that waited behind the one they stopped says a second time that it stopped.
import { describe, expect, test } from 'vitest'
import type { ChatEvent } from '../../../shared/contract/runs'
import { ACTION_CARRIED_ON_TEXT } from '../../../shared/server-turn-text'
import { STOPPED_NOTE } from './notes'
import { emptyView, reduce } from './view'
import type { ChatView } from './view'

const AT = { iso: '2026-12-17T10:00:00.000Z', ms: Date.UTC(2026, 11, 17, 10, 0, 0) }
const [ASK, RESULT, MINE] = ['t_Askaaaaaaaaaaaaaaaaaaa', 't_Resultaaaaaaaaaaaaaaaa', 't_Mineaaaaaaaaaaaaaaaaaa']

const run = (...events: ChatEvent[]): ChatView => events.reduce((v, e) => reduce(v, e, AT, 'r_Rrrrrrrrrrrrrrrrrrrrrr'), emptyView())
const queued = (turnId: string, text: string, source?: 'action' | 'question'): ChatEvent =>
  ({ type: 'turn.queued', turnId, messageId: `${turnId}.u`, text, attachments: [], priority: 'next', by: 'm_sam', ...(source ? { source } : {}) })
const started = (turnId: string): ChatEvent => ({ type: 'turn.started', turnId, model: 'sonnet' })
const stopped = (turnId: string): ChatEvent => ({ type: 'turn.finished', turnId, outcome: 'stopped' })
const lines = (v: ChatView) => v.messages.map(m => [m.id, 'text' in m ? m.text : ''])

const live = [queued(ASK, 'Restock the mugs'), started(ASK), queued(RESULT, 'An automatic note', 'action')]

describe("an action's result turn that was stopped", () => {
  test('shows nothing of itself when it never ran', () => {
    const v = run(...live, stopped(RESULT), stopped(ASK))
    expect(lines(v)).toEqual([[`${ASK}.u`, 'Restock the mugs'], [`${ASK}.x`, STOPPED_NOTE]])
    expect(v.turns[RESULT]).toMatchObject({ state: 'stopped' })
  })

  test('keeps its line and its note when it ran', () => {
    const v = run(...live, { type: 'turn.finished', turnId: ASK, outcome: 'done' }, started(RESULT), stopped(RESULT))
    expect(lines(v).slice(1)).toEqual([[`${RESULT}.u`, ACTION_CARRIED_ON_TEXT], [`${RESULT}.x`, STOPPED_NOTE]])
  })

  test('leaves the message queued behind it to start next', () => {
    const v = run(...live, queued(MINE, 'And the caps'), stopped(RESULT), stopped(ASK))
    expect(v.starting).toBe(MINE)
  })
})

describe("an answer's turn that waited behind the turn they stopped", () => {
  test('shows nothing: the Stop is said once, at that turn', () => {
    const v = run(queued(ASK, 'Restock the mugs'), started(ASK), queued(RESULT, 'An answer', 'question'), stopped(ASK), { type: 'turn.cancelled', turnId: RESULT, why: 'stopped' })
    expect(lines(v)).toEqual([[`${ASK}.u`, 'Restock the mugs'], [`${ASK}.x`, STOPPED_NOTE]])
    expect(v.turns[RESULT]).toMatchObject({ state: 'cancelled' })
  })
})
