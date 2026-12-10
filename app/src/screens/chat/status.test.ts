// The status line's state (status.ts), the run's newest word winning. Ways it could fail, written first: Starting before
// the server took the send (a timer's word); a live state that loses to an older step, or a step that loses to an older
// live state; the line showing over the answer's own words; another turn's live words taking this turn's line.
import { describe, expect, test } from 'vitest'
import type { ChatEvent } from '../../../shared/contract/runs'
import { withFrames, withStored } from '../../state/live-words'
import type { LiveTurn } from '../../state/live-words'
import type { LiveFrame } from '../../agent/types'
import { STARTING, THINKING, WRITING, liveKind, statusLine as lineOf } from './status'
import { emptyView, reduce } from './view'
import type { ChatView } from './view'

const AT = { iso: '2026-12-10T10:00:00.000Z', ms: Date.UTC(2026, 11, 10, 10) }
const T = 't_Aaaaaaaaaaaaaaaaaaaaaa'
const queued: ChatEvent = { type: 'turn.queued', turnId: T, messageId: `${T}.u`, text: 'How many?', attachments: [], priority: 'next', by: 'm_sam' }
const started: ChatEvent = { type: 'turn.started', turnId: T, model: 'sonnet' }
const step: ChatEvent = { type: 'step', turnId: T, stepId: `${T}.s0`, label: 'Reading Shopify', tool: 'mcp__shopify__orders' }
const view = (...events: ChatEvent[]): ChatView => events.reduce((v, e) => reduce(v, e, AT, 'r_Rrrrrrrrrrrrrrrrrrrrrr'), emptyView())
const frames = (t: LiveTurn | undefined, ...f: LiveFrame[]) => withFrames(t, f)
/** The line from the chat's live turn, by way of the kind the screen follows. */
const statusLine = (answering: boolean, v: ChatView, live: LiveTurn | undefined, acked: boolean) => lineOf(answering, v, liveKind(v, live), acked)
const state = (s: 'thinking' | 'writing'): LiveFrame => ({ kind: 'state', turnId: T, state: s })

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
    expect(statusLine(true, v, live, true)).toEqual({ kind: 'step', text: 'Reading Shopify' })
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
})
