// The live view of a check-back turn: the turn the server opens when the agent asked to look at a job again. Ways it
// could break, written first:
//  - its text (the server's words around the agent's own note) shows in the person's bubble, as a queued chip or as a
//    "went on" line: the agent's own sentence already said when it would look, so the chat shows nothing for it;
//  - its answer doesn't show, or shows under the wrong turn;
//  - a check-back that fails offers Try again with the server's text, or waits for a long job that never starts.
import { describe, expect, test } from 'vitest'
import type { ChatEvent } from '../../../shared/contract/runs'
import { emptyView, reduce } from './view'
import type { ChatView } from './view'

const AT = { iso: '2026-12-17T10:00:00.000Z', ms: Date.UTC(2026, 11, 17, 10, 0, 0) }
const RUN = 'r_Rrrrrrrrrrrrrrrrrrrrrr'
const ASK = 't_Askaaaaaaaaaaaaaaaaaaa'
const BACK = 't_Backaaaaaaaaaaaaaaaaaa'
const NOTE = 'This is the check-back you set 2 minutes ago, not a message from the person.'

const run = (...events: ChatEvent[]): ChatView => events.reduce((v, e) => reduce(v, e, AT, RUN), emptyView())
const queued = (turnId: string, text: string, source?: 'check_back'): ChatEvent =>
  ({ type: 'turn.queued', turnId, messageId: `${turnId}.u`, text, attachments: [], priority: 'next', by: 'm_sam', ...(source ? { source } : {}) })
const started = (turnId: string): ChatEvent => ({ type: 'turn.started', turnId, model: 'sonnet' })
const said = (turnId: string, text: string): ChatEvent =>
  ({ type: 'part', turnId, messageId: `${turnId}.0`, part: { type: 'text', text }, model: 'sonnet', at: AT })
const done = (turnId: string): ChatEvent => ({ type: 'turn.finished', turnId, outcome: 'done' })

const asked = [queued(ASK, 'Make the banner'), started(ASK), said(ASK, "It's rendering. I'll look again in 2 minutes."), done(ASK)]

describe('a check-back turn', () => {
  test('shows nothing of its own: no bubble, no chip, no line; only its answer', () => {
    const waiting = run(...asked, queued(BACK, NOTE, 'check_back'))
    expect(waiting.queued).toEqual([])
    const v = run(...asked, queued(BACK, NOTE, 'check_back'), started(BACK), said(BACK, 'Your banner is ready.'), done(BACK))
    expect(v.messages.map(m => [m.id, m.role])).toEqual([[`${ASK}.u`, 'user'], [`${ASK}.0`, 'agent'], [`${BACK}.0`, 'agent']])
    expect(v.messages.some(m => 'text' in m && m.text === NOTE)).toBe(false)
    expect(v.turns[BACK]).toMatchObject({ source: 'check_back', state: 'done' })
  })

  test("one that fails says so at once, and Try again never offers the server's text", () => {
    const v = run(...asked, queued(BACK, NOTE, 'check_back'), started(BACK), { type: 'turn.finished', turnId: BACK, outcome: 'failed', reason: 'max_turns' })
    const errors = v.messages.flatMap(m => (m.role === 'agent' && m.part.type === 'error' ? [m.part] : []))
    expect(errors.map(e => e.retryQuestion)).toEqual([''])
    expect(v.pendingEnd).toBeNull()
  })
})
