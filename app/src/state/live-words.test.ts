// A chat's live words (live-words.ts), against the rules the server's order makes possible. Ways it could fail, written
// first:
// - a block split into frames anywhere shows other text than the whole (a lost, doubled or reordered piece kept);
// - a frame at an offset that isn't the end of what is held is appended, so words show twice or out of place;
// - live words stay once their stored part (or any later stored event of the turn) is in, or show again from a late frame;
// - the turn's end (finished or cancelled), the person's Stop or the run's end leaves live words behind; another turn's
//   frames mix into this one's;
// - a part that replaced live words on screen is revealed again a word at a time (or one that had none is not).
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import type { LiveFrame, RunFrame } from '../agent/types'
import { liveKey, liveKeyOf, liveWords, shownLive, withFrames, withStored } from './live-words'

const T = 't_Aaaaaaaaaaaaaaaaaaaaaa'
const T2 = 't_Bbbbbbbbbbbbbbbbbbbbbb'
const AT = { iso: '2026-12-10T10:00:00.000Z', ms: Date.UTC(2026, 11, 10, 10) }
const text = (block: number, offset: number, t: string, turnId = T): LiveFrame => ({ kind: 'text', turnId, block, offset, text: t })
const state = (s: 'thinking' | 'writing', turnId = T): LiveFrame => ({ kind: 'state', turnId, state: s })
const part = (n: number, t = 'stored words', turnId = T): RunFrame['event'] => ({ type: 'part', turnId, messageId: `${turnId}.${n}`, part: { type: 'text', text: t }, model: 'sonnet', at: AT })
const step = (turnId = T): RunFrame['event'] => ({ type: 'step', turnId, stepId: `${turnId}.s0`, label: 'Reading Shopify', tool: 'mcp__shopify__orders' })
const words = (t: ReturnType<typeof withFrames>) => t?.blocks.map(b => b.text) ?? []

/** `text` cut at the given points (each taken modulo its length). */
const split = (s: string, cuts: number[]) => {
  const at = [...new Set(cuts.map(c => (s.length === 0 ? 0 : c % s.length)))].filter(c => c > 0).sort((a, b) => a - b)
  return [0, ...at].map((from, i) => s.slice(from, at[i] ?? s.length))
}

describe('live words', () => {
  test.prop([fc.string({ unit: 'grapheme', minLength: 1, maxLength: 400 }), fc.array(fc.nat(), { maxLength: 30 })])('any split of a block into frames shows the same text', (s, cuts) => {
    let offset = 0
    const frames = split(s, cuts).map(piece => { const f = text(0, offset, piece); offset += piece.length; return f })
    expect(words(withFrames(undefined, frames))).toEqual([s])
    // Frame by frame too: what shows is always a start of the text.
    let t = withFrames(undefined, [])
    for (const f of frames) { t = withFrames(t, [f]); expect(s.startsWith(words(t)[0] ?? '')).toBe(true) }
  })

  test('a frame at any offset but the end drops the block, and its later frames stay dropped; the next block shows', () => {
    let t = withFrames(undefined, [state('writing'), text(0, 0, 'Hello')])
    t = withFrames(t, [text(0, 7, 'lost')])
    expect(words(t)).toEqual([])
    t = withFrames(t, [text(0, 5, ' again'), text(1, 0, 'Next')])
    expect(words(t)).toEqual(['Next'])
    expect(t?.state).toBe('writing')
  })

  test('a block sent again from its start takes the place of what is held, and goes on from there', () => {
    const t = withFrames(undefined, [text(0, 0, 'Hel'), text(0, 0, 'Hello'), text(0, 5, ' there')])
    expect(words(t)).toEqual(['Hello there'])
  })

  test('a block that starts anywhere but 0 never shows', () => {
    expect(words(withFrames(undefined, [text(0, 3, 'lo')]))).toEqual([])
  })

  test('the stored part drops the live words and says they were on screen; a late frame of that block never shows them again', () => {
    const t = withFrames(undefined, [state('writing'), text(0, 0, 'Hello')])
    const r = withStored(t, part(0))
    expect(r.shown).toEqual({ id: `${T}.0`, key: liveKey(T, 0) })
    expect(words(r.turn)).toEqual([])
    expect(r.turn?.state).toBeNull()
    expect(words(withFrames(r.turn, [text(0, 5, ' more')]))).toEqual([])
    expect(words(withFrames(r.turn, [text(1, 0, 'Then')]))).toEqual(['Then'])
  })

  test('any later stored event of the turn drops them too; a part with no live words before it is revealed as before', () => {
    const t = withFrames(undefined, [state('thinking'), text(0, 0, 'Hel')])
    const r = withStored(t, step())
    expect(r.shown).toBeNull()
    expect(words(r.turn)).toEqual([])
    expect(r.turn?.state, 'the stored step is newer than the state').toBeNull()
    expect(withStored(r.turn, part(1)).shown).toBeNull()
  })

  test("a step's end leaves them: its call can be answered while the model still writes", () => {
    const t = withFrames(undefined, [state('writing'), text(0, 0, 'Hel')])
    const { turn } = withStored(t, { type: 'step.ended', turnId: T, stepId: `${T}.s0` })
    expect(words(withFrames(turn, [text(0, 3, 'lo')]))).toEqual(['Hello'])
  })

  test("another turn's stored event leaves the words; another turn's frames start over; the turn's end and the run's drop all", () => {
    const t = withFrames(undefined, [text(0, 0, 'Mine')])
    expect(withStored(t, part(0, 'x', T2)).turn).toBe(t)
    expect(words(withFrames(t, [text(0, 0, 'Theirs', T2)]))).toEqual(['Theirs'])
    const over = withStored(t, { type: 'turn.finished', turnId: T, outcome: 'done' }).turn
    expect(over?.over).toBe(true)
    expect(words(withFrames(over, [text(1, 0, 'late')]))).toEqual([])
    expect(withStored(t, { type: 'run.finished', runId: 'r_Rrrrrrrrrrrrrrrrrrrrrr', turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } }).turn).toBeUndefined()
  })

  test('a cancelled turn ends as a finished one does: its words go, and a late frame never shows them again', () => {
    const t = withFrames(undefined, [state('writing'), text(0, 0, 'Half an ans')])
    const over = withStored(t, { type: 'turn.cancelled', turnId: T, why: 'session_unusable' }).turn
    expect([over?.over, over?.state, words(over)]).toEqual([true, null, []])
    expect(words(withFrames(over, [text(0, 11, 'wer')]))).toEqual([])
  })

  test("Stop drops the chat's words at once, before the turn's end comes, and the turn's later frames stay dropped", () => {
    liveWords.clear()
    liveWords.take('c1', [state('writing'), text(0, 0, 'Half an ans')])
    liveWords.take('c2', [text(0, 0, 'Another chat', T2)])
    liveWords.stopped('c1')
    expect([liveWords.of('c1')?.over, words(liveWords.of('c1'))]).toEqual([true, []])
    liveWords.take('c1', [text(0, 11, 'wer'), text(1, 0, 'More')])
    expect(words(liveWords.of('c1'))).toEqual([])
    expect(words(liveWords.of('c2')), "another chat's words stay").toEqual(['Another chat'])
    liveWords.clear()
  })

  test('a stored part keeps the key of the block it took over (the first with words), so it is drawn as the same note', () => {
    liveWords.clear()
    // Block 0 was dropped (a lost frame): block 1 is the one on screen, and its part takes its key.
    liveWords.take('c1', [text(0, 0, 'Lost'), text(0, 9, 'gap'), text(1, 0, 'Shown')])
    liveWords.stored('c1', part(2))
    expect([liveKeyOf('c1', `${T}.2`), shownLive('c1', `${T}.2`)]).toEqual([liveKey(T, 1), true])
    // A part with no live words before it keeps its own id.
    liveWords.stored('c1', part(3))
    expect([liveKeyOf('c1', `${T}.3`), shownLive('c1', `${T}.3`)]).toEqual([undefined, false])
    expect(liveKey(T, 0), 'a live key is never a message id').not.toBe(`${T}.0`)
    liveWords.clear()
  })

  test('a state frame keeps the words and is the newest state until a stored event', () => {
    let t = withFrames(undefined, [state('thinking')])
    expect(t?.state).toBe('thinking')
    t = withFrames(t, [state('thinking')])
    expect(t?.state).toBe('thinking')
    t = withFrames(t, [text(0, 0, 'a'), state('writing')])
    expect([t?.state, words(t)]).toEqual(['writing', ['a']])
  })
})
