// The status line's state (status.ts), the run's newest word winning. Ways it could fail, written first: Starting before
// the server took the send (a timer's word); a live state that loses to an older step, or a step that loses to an older
// live state; the line showing over the answer's own words; another turn's live words taking this turn's line.
import { describe, expect, test } from 'vitest'
import type { ChatEvent } from '../../../shared/contract/runs'
import { withFrames, withStored } from '../../state/live-words'
import type { LiveTurn } from '../../state/live-words'
import type { LiveFrame } from '../../agent/types'
import { SENDING, STARTING, THINKING, WAITING_ANSWER, WAITING_OTHER, WAITING_YOU, WRITING, helpersTurn, liveKind, statusLine as lineOf } from './status'
import { emptyView, reduce } from './view'
import type { ChatView } from './view'

const AT = { iso: '2026-12-10T10:00:00.000Z', ms: Date.UTC(2026, 11, 10, 10) }
const T = 't_Aaaaaaaaaaaaaaaaaaaaaa'
const queued: ChatEvent = { type: 'turn.queued', turnId: T, messageId: `${T}.u`, text: 'How many?', attachments: [], priority: 'next', by: 'm_sam' }
const started: ChatEvent = { type: 'turn.started', turnId: T, model: 'sonnet' }
const step: ChatEvent = { type: 'step', turnId: T, stepId: `${T}.s0`, label: 'Looking at your Shopify', tool: 'mcp__shopify__orders' }
const view = (...events: ChatEvent[]): ChatView => events.reduce((v, e) => reduce(v, e, AT, 'r_Rrrrrrrrrrrrrrrrrrrrrr'), emptyView())
const frames = (t: LiveTurn | undefined, ...f: LiveFrame[]) => withFrames(t, f)
/** The line from the chat's live turn, by way of the kind the screen follows. */
const statusLine = (answering: boolean, v: ChatView, live: LiveTurn | undefined, acked: boolean) => lineOf(answering, v, liveKind(v, live), acked)
const state = (s: 'thinking' | 'writing'): LiveFrame => ({ kind: 'state', turnId: T, state: s })

test("a turn's helpers take the line only while it says the run's own state", () => {
  const shown = (['starting', 'thinking', 'step', 'writing', 'held', 'waiting'] as const).filter(kind => helpersTurn({ kind, text: 'x' }))
  expect(shown).toEqual(['thinking', 'step', 'writing'])
  expect(helpersTurn({ kind: 'words' })).toBe(false)
  expect(helpersTurn(null)).toBe(false)
})

describe('statusLine', () => {
  test('nothing before the server takes the send, then Starting until the run says more; nothing once not answering', () => {
    const v = view(queued)
    expect(statusLine(true, v, undefined, false)).toBeNull()
    expect(statusLine(true, v, undefined, true)).toEqual({ kind: 'starting', text: STARTING })
    expect(statusLine(false, v, undefined, true)).toBeNull()
  })

  test("the live state says Thinking, a stored step after it names the line, the next model call's Thinking wins again", () => {
    let v = view(queued, started)
    let live = frames(undefined, state('thinking'))
    expect(statusLine(true, v, live, true)).toEqual({ kind: 'thinking', text: THINKING })
    v = reduce(v, step, AT)
    live = withStored(live, step).turn
    expect(statusLine(true, v, live, true)).toEqual({ kind: 'step', text: 'Looking at your Shopify' })
    live = frames(live, state('thinking'))
    expect(statusLine(true, v, live, true)).toEqual({ kind: 'thinking', text: THINKING })
  })

  test('live words take the line; Writing shows only while no word is on screen', () => {
    const v = view(queued, started)
    let live = frames(undefined, state('writing'))
    expect(statusLine(true, v, live, true)).toEqual({ kind: 'writing', text: WRITING })
    live = frames(live, { kind: 'text', turnId: T, block: 0, offset: 0, text: 'Hi' })
    expect(statusLine(true, v, live, true)).toEqual({ kind: 'words' })
  })

  test("another turn's live words, or a turn that is over, never take this turn's line", () => {
    const v = view(queued, started)
    const other = frames(undefined, { kind: 'text', turnId: 't_Bbbbbbbbbbbbbbbbbbbbbb', block: 0, offset: 0, text: 'Hi' })
    expect(statusLine(true, v, other, true)).toEqual({ kind: 'starting', text: STARTING })
    const over = withStored(frames(undefined, state('thinking')), { type: 'turn.finished', turnId: T, outcome: 'done' }).turn
    expect(statusLine(true, v, over, true)).toEqual({ kind: 'starting', text: STARTING })
  })

  // Wasim's review (2026-12-11): the line never goes blank while the run waits on a card or carries on from its answer.
  // Ways it could break: the card's part ends the line as any stored part does; a card's wait winning over a later step or
  // live state; a question (which ends its turn) leaving nothing while it waits or until the turn its answer resumes starts.
  test('an action card the live turn ends on says whom it waits on, then that its approval goes out, then Thinking', () => {
    const card: ChatEvent = { type: 'part', turnId: T, messageId: `${T}.a0`, part: { type: 'ask', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA' }, model: 'sonnet', at: AT }
    const v = view(queued, started, step, card)
    expect(lineOf(true, v, null, true)).toBeNull()
    expect(lineOf(true, v, null, true, 'you')).toEqual({ kind: 'waiting', text: WAITING_YOU })
    expect(lineOf(true, v, null, true, 'other')).toEqual({ kind: 'waiting', text: WAITING_OTHER })
    expect(lineOf(true, v, null, true, 'sending')).toEqual({ kind: 'thinking', text: SENDING })
    expect(lineOf(true, v, null, true, 'carrying')).toEqual({ kind: 'thinking', text: THINKING })
    // What the run says next wins: its live state, its words, a later step.
    expect(lineOf(true, v, 'thinking', true, 'sending')).toEqual({ kind: 'thinking', text: THINKING })
    expect(lineOf(true, v, 'words', true, 'carrying')).toEqual({ kind: 'words' })
    expect(lineOf(true, reduce(v, { ...step, stepId: `${T}.s1`, label: 'Tagging orders' }, AT), null, true, 'carrying')).toEqual({ kind: 'step', text: 'Tagging orders' })
  })

  test('a question waits on the answer with its turn over, then Starting until the turn the answer resumes is here', () => {
    const v = view(queued, started, { type: 'turn.finished', turnId: T, outcome: 'done' })
    expect(lineOf(false, v, null, true)).toBeNull()
    expect(lineOf(false, v, null, true, 'answer')).toEqual({ kind: 'waiting', text: WAITING_ANSWER })
    expect(lineOf(false, v, null, true, 'carrying')).toEqual({ kind: 'starting', text: STARTING })
    // A stray action wait never shows outside a live turn.
    expect(lineOf(false, v, null, true, 'you')).toBeNull()
  })
})
