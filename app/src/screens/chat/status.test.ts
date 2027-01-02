// The status line's state (status.ts), the run's newest word winning. Ways it could fail, written first: Starting before
// the server took the send (a timer's word); a live state that loses to an older step, or a step that loses to an older
// live state; the line showing over the answer's own words; another turn's live words taking this turn's line; the line
// saying the agent works on pictures that are all on screen (through the whole call that writes the page they go in, in a
// chat opened mid-answer, which gets no live state), or saying it stopped while a picture or a second call is still to come;
// a finished step's words staying in such a chat, or a step still at work losing its words to one that ended beside it.
import { describe, expect, test } from 'vitest'
import type { ChatEvent } from '../../../shared/contract/runs'
import { withFrames, withStored } from '../../state/live-words'
import type { LiveTurn } from '../../state/live-words'
import type { LiveFrame } from '../../agent/types'
import { NOTICE } from '../../../shared/contract/chat-codes'
import { FILE_IMAGES_LABEL } from '../../../shared/step-words'
import { NOTICE_TEXT } from './notes'
import { SENDING, STARTING, THINKING, WAITING_ANSWER, WAITING_OTHER, WAITING_YOU, WRITING, helpersTurn, liveKind, runningSteps, statusLine as lineOf } from './status'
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

// The image step's line follows its pictures (`picturesIn`). Stored events only, as a chat opened mid-answer reads them:
// no live state says the model moved on.
describe("the image step's line ends with its pictures", () => {
  const IMAGES = 'Working on your images'
  const making = (n: number, tool = 'mcp__inhouse__make_image'): ChatEvent => ({ type: 'step', turnId: T, stepId: `${T}.s${n}`, label: IMAGES, tool })
  const places = (call: string, count: number, notMade: { n: number; name: string; why: 'late' | 'stopped' }[] = []): ChatEvent => ({ type: 'images', turnId: T, call, count, width: 4, height: 5, notMade })
  const picture = (call: string, n: number): ChatEvent => ({ type: 'file', turnId: T, fileId: `f_${call}${n}`, name: `${call}-${n}.png`, bytes: 1, contentType: 'image/png', image: { call, n, model: 'FLUX 3.1' } })
  const line = (...events: ChatEvent[]) => lineOf(true, view(queued, started, ...events), null, true)
  const working = { kind: 'step', text: IMAGES }
  const thinking = { kind: 'thinking', text: THINKING }

  test('one picture: the line works on it until it is there, then says Thinking while the turn goes on', () => {
    expect(line(making(0))).toEqual(working)
    expect(line(making(0), places('a', 1))).toEqual(working)
    expect(line(making(0), places('a', 1), picture('a', 1))).toEqual(thinking)
  })

  test('several pictures: it works on them until the last has come or said why it will not', () => {
    const two = [making(0), places('a', 3), picture('a', 2), picture('a', 1)]
    expect(line(...two)).toEqual(working)
    expect(line(...two, places('a', 3, [{ n: 3, name: 'a-3', why: 'late' }]))).toEqual(thinking)
    expect(line(...two, picture('a', 3))).toEqual(thinking)
  })

  test('a second call that has not said its places yet is still to come, whichever of its step and its places is first', () => {
    const first = [making(0), places('a', 1), picture('a', 1)]
    expect(line(...first, making(1, 'mcp__inhouse__remove_background'))).toEqual(working)
    expect(line(...first, making(1), places('b', 2), picture('b', 1))).toEqual(working)
    expect(line(...first, making(1), places('b', 2), picture('b', 1), picture('b', 2))).toEqual(thinking)
    expect(line(places('a', 1), making(0))).toEqual(working)
  })

  test('pictures made for a file say so as a plain step, and that line ends with them too, though the chat draws none', () => {
    const forFile = [{ ...making(0), label: FILE_IMAGES_LABEL }, { ...places('a', 2), forFile: true as const }, picture('a', 1)]
    expect(line(...forFile)).toEqual({ kind: 'step', text: FILE_IMAGES_LABEL })
    expect(line(...forFile, picture('a', 2))).toEqual(thinking)
  })

  test('a refused call makes no picture, so its line ends with its refusal', () => {
    expect(line(making(0), { type: 'step.failed', turnId: T, stepId: `${T}.s0` })).toEqual(thinking)
  })

  test('a call whose pictures all failed is not the one that tries again: that one is waited for until it says its places', () => {
    const none = [making(0), places('a', 1), places('a', 1, [{ n: 1, name: 'a-1', why: 'late' }])]
    // Until the tool's answer says so, the call is still the step's own.
    expect(line(...none)).toEqual(working)
    const failed: ChatEvent = { type: 'step.failed', turnId: T, stepId: `${T}.s0` }
    expect(line(...none, failed)).toEqual(thinking)
    expect(line(...none, failed, making(1))).toEqual(working)
    expect(line(...none, failed, making(1), places('b', 1))).toEqual(working)
    expect(line(...none, failed, making(1), places('b', 1), picture('b', 1))).toEqual(thinking)
  })

  test("inside a file's making: the step that writes the file names the line, and a notice that holds the turn back says so", () => {
    const made = [making(0), places('a', 1), picture('a', 1)]
    const write: ChatEvent = { type: 'step', turnId: T, stepId: `${T}.s1`, label: 'Writing a file', tool: 'Write' }
    expect(line(...made, write)).toEqual({ kind: 'step', text: 'Writing a file' })
    expect(line(...made, { type: 'notice', code: NOTICE.budgetBusy })).toEqual({ kind: 'held', text: NOTICE_TEXT[NOTICE.budgetBusy] })
  })

  test("another tool's step keeps its label: only the pictures' own state ends a line", () => {
    expect(line(step)).toEqual({ kind: 'step', text: 'Looking at your Shopify' })
    expect(line(making(0), places('a', 1), picture('a', 1), step)).toEqual({ kind: 'step', text: 'Looking at your Shopify' })
  })
})

// Stored events only, as the replay gives a chat opened mid-answer: no live state says the model moved on.
describe("a step's words end with the step", () => {
  const use = (n: number, label: string, more: { tool?: string; helper?: string } = {}): ChatEvent => ({ type: 'step', turnId: T, stepId: `${T}.s${n}`, label, tool: 'Read', ...more })
  const ended = (n: number): ChatEvent => ({ type: 'step.ended', turnId: T, stepId: `${T}.s${n}` })
  const line = (...events: ChatEvent[]) => lineOf(true, view(queued, started, ...events), null, true)
  const says = (text: string) => ({ kind: 'step', text })
  const thinking = { kind: 'thinking', text: THINKING }

  test('a finished step gives way to Thinking, and the next step names the line again', () => {
    expect(line(use(0, 'Reading a file'))).toEqual(says('Reading a file'))
    expect(line(use(0, 'Reading a file'), ended(0))).toEqual(thinking)
    expect(line(use(0, 'Reading a file'), ended(0), use(1, 'Writing a file'))).toEqual(says('Writing a file'))
  })

  test('of several steps at once, the newest still at work names the line, and is the one whose tool it shows', () => {
    const both = [use(0, 'Reading a file'), use(1, 'Searching the web')]
    expect(line(...both, ended(0))).toEqual(says('Searching the web'))
    expect(line(...both, ended(1))).toEqual(says('Reading a file'))
    expect(line(...both, ended(1), ended(0))).toEqual(thinking)
    expect(runningSteps(view(queued, started, ...both, ended(1))).map(s => s.label)).toEqual(['Reading a file'])
  })

  test('an answer stored before steps had an end keeps its newest step', () => {
    expect(line(use(0, 'Reading a file'), use(1, 'Searching the web'))).toEqual(says('Searching the web'))
  })

  test('with every step over, a notice that holds the turn back says so', () => {
    expect(line(use(0, 'Reading a file'), ended(0), { type: 'notice', code: NOTICE.budgetBusy })).toEqual({ kind: 'held', text: NOTICE_TEXT[NOTICE.budgetBusy] })
  })

  test("a helper's steps end with the helper, also one cut off mid-call", () => {
    const helping = [use(0, 'Bringing in helpers', { tool: 'Agent' }), use(1, 'Reading a file', { helper: 'toolu_A' })]
    expect(line(...helping)).toEqual(says('Reading a file'))
    expect(line(...helping, ended(0), { type: 'helper.ended', turnId: T, helperId: 'toolu_A', outcome: 'failed' })).toEqual(thinking)
  })

  test('once its pictures are in, an image step gives the line to Thinking, and to an older step only when its own end is told', () => {
    const image = use(1, 'Working on your images', { tool: 'mcp__inhouse__make_image' })
    const made: ChatEvent[] = [
      { type: 'images', turnId: T, call: 'a', count: 1, width: 1, height: 1, notMade: [] },
      { type: 'file', turnId: T, fileId: 'f_a1', name: 'a-1.png', bytes: 1, contentType: 'image/png', image: { call: 'a', n: 1, model: 'FLUX 3.1' } },
    ]
    expect(line(use(0, 'Following your skill'), image, ...made)).toEqual(thinking)
    expect(line(use(0, 'Reading a file'), image, ...made, ended(1))).toEqual(says('Reading a file'))
    expect(line(use(0, 'Reading a file'), image, ...made, ended(1), ended(0))).toEqual(thinking)
  })
})
