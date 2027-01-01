// The working line's clock (task-clock.ts): one start per task, from the person's message to its end. Ways it could
// break, written first: a new state, a card or the turn a card's answer resumes starting it again; the anchor becoming
// known (the send's turn arriving) moving it; a reload counting from the reload instead of the message; a task that
// follows another counting from the moment its message was queued; a new task showing the age of another one, whose
// frames were replayed first or that ended before it in the same chat; ever counting back.
import { describe, expect, test, vi } from 'vitest'
import { fc, test as fcTest } from '@fast-check/vitest'
import { runs } from '../../../shared/testing/prop-runs'
import type { ChatEvent } from '../../../shared/contract/runs'
import { elapsedText } from '../../lib/format'
import { frameClock } from '../../state/frame-clock'
import { taskAnchorOf, taskStart } from './task-clock'
import { emptyView, reduce } from './view'
import type { ChatView } from './view'

const at = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const T1 = 't_Aaaaaaaaaaaaaaaaaaaaaa'
const T2 = 't_Bbbbbbbbbbbbbbbbbbbbbb'
const view = (events: [ChatEvent, number][]): ChatView => events.reduce((v, [e, ms]) => reduce(v, e, at(ms), 'r_Rrrrrrrrrrrrrrrrrrrrrr'), emptyView())
const queued = (turnId: string, source?: 'question' | 'action'): ChatEvent => ({ type: 'turn.queued', turnId, messageId: `${turnId}.u`, text: source ? '' : 'Tag them', attachments: [], priority: 'next', by: 'm_sam', ...(source ? { source } : {}) })
const started = (turnId: string): ChatEvent => ({ type: 'turn.started', turnId, model: 'sonnet' })
const finished = (turnId: string): ChatEvent => ({ type: 'turn.finished', turnId, outcome: 'done' })

describe('taskAnchorOf', () => {
  test('the person\'s turn the running one answers; a resumed turn answers the one that asked; a send before its turn is known', () => {
    expect(taskAnchorOf(undefined, null)).toEqual({ anchor: null, at: null })
    expect(taskAnchorOf(emptyView(), T1)).toEqual({ anchor: T1, at: null })
    const asked = view([[queued(T1), 1000], [started(T1), 1100], [finished(T1), 5000]])
    // A question ended the turn: the chat waits on the person, still for T1's task.
    expect(taskAnchorOf(asked, null)).toEqual({ anchor: T1, at: 1000 })
    const resumed = view([[queued(T1), 1000], [started(T1), 1100], [finished(T1), 5000], [queued(T2, 'question'), 9000], [started(T2), 9100]])
    expect(taskAnchorOf(resumed, null)).toEqual({ anchor: T1, at: 1000 })
  })
})

describe('taskStart', () => {
  test('a new task starts at zero while the only frames seen are another task\'s, replayed long after', () => {
    const c = frameClock(() => 0)
    // Another task waits on a card: its frames, 33 s old, are the first this tab gets.
    c.arrived(967_000, 1_000_000)
    expect(taskStart('n1', { anchor: null, at: null }, 1_000_000, c)).toBe(1_000_000)
    // Drawn again before the task's own turn is on the frames' clock.
    expect(taskStart('n1', { anchor: T1, at: null }, 1_000_400, c)).toBe(1_000_000)
    c.arrived(1_000_500, 1_000_500)
    expect(taskStart('n1', { anchor: T1, at: 1_000_450 }, 1_000_500, c)).toBe(1_000_000)
    expect(taskStart('n1', { anchor: T1, at: 1_000_450 }, 1_004_000, c)).toBe(1_000_000)
  })

  test('the next message in a chat starts at zero while its send is on its way, not at the ended task\'s time', () => {
    const done = view([[queued(T1), 1_000], [started(T1), 1_100], [finished(T1), 5_000]])
    expect(taskStart('n2', taskAnchorOf(done, null), 2_000)).toBe(1_000)
    expect(taskStart('n2', null, 5_000)).toBeNull()
    expect(taskStart('n2', taskAnchorOf(done, null, true), 90_000)).toBe(90_000)
    expect(taskStart('n2', taskAnchorOf(done, T2, true), 90_200)).toBe(90_000)
    expect(taskStart('n2', taskAnchorOf(done, T2), 90_300)).toBe(90_000)
  })

  test('a send starts it now; its turn arriving, steps, a card and the resumed turn keep it; the task\'s end ends it', () => {
    const c = 'c1'
    expect(taskStart(c, { anchor: null, at: null }, 10_000)).toBe(10_000)
    expect(taskStart(c, { anchor: T1, at: null }, 10_400)).toBe(10_000)
    // The server's time for the message differs from this tab's: the clock it started stays.
    expect(taskStart(c, { anchor: T1, at: 9_000 }, 12_000)).toBe(10_000)
    expect(taskStart(c, { anchor: T1, at: 9_000 }, 60_000)).toBe(10_000)
    expect(taskStart(c, null, 61_000)).toBeNull()
  })

  test('first seen mid-task (a reload, the chat opened again) it counts from the message, never from later than now', () => {
    expect(taskStart('c2', { anchor: T1, at: 4_000 }, 20_000)).toBe(4_000)
    expect(taskStart('c3', { anchor: T1, at: 25_000 }, 20_000)).toBe(20_000)
  })

  test('while a question waits on the person a running clock carries on through the turn it resumes; none starts', () => {
    expect(taskStart('c5', { anchor: T1, at: 1_000, keep: true }, 9_000)).toBeNull()
    expect(taskStart('c5', { anchor: T1, at: 1_000 }, 10_000)).toBe(1_000)
    expect(taskStart('c5', { anchor: T1, at: 1_000, keep: true }, 20_000)).toBe(1_000)
    expect(taskStart('c5', { anchor: T1, at: 1_000 }, 30_000)).toBe(1_000)
    expect(taskStart('c5', { anchor: T2, at: 25_000, keep: true }, 31_000)).toBeNull()
  })

  test('a frame with no task between an answer and the turn it resumes: the same task back carries the clock on', () => {
    const c = 'c6'
    expect(taskStart(c, { anchor: T1, at: 1_000 }, 2_000)).toBe(1_000)
    expect(taskStart(c, null, 5_000)).toBeNull()
    // Not its message's time again (the demo's are hours before this tab's clock): the start it had.
    expect(taskStart(c, { anchor: T1, at: 1_000 }, 5_016)).toBe(1_000)
    expect(taskStart(c, null, 9_000)).toBeNull()
    expect(taskStart(c, { anchor: T1, at: 1_000, keep: true }, 9_016)).toBeNull()
    expect(taskStart(c, { anchor: T2, at: 8_000 }, 10_000)).toBe(10_000)
  })

  test('switching to another chat mid-task and back carries the clock on, never counting from the message', () => {
    // The demo's message times are hours before this tab's clock.
    expect(taskStart('c7', { anchor: null, at: null }, 1_000_000)).toBe(1_000_000)
    expect(taskStart('c7', { anchor: T1, at: 10 }, 1_002_000)).toBe(1_000_000)
    expect(taskStart('c8', null, 1_005_000)).toBeNull()
    expect(taskStart('c7', { anchor: T1, at: 10 }, 1_009_000)).toBe(1_000_000)
  })

  test('a task that follows another seen here starts as it is seen, not when its message was queued', () => {
    const c = 'c4'
    taskStart(c, { anchor: T1, at: 1_000 }, 2_000)
    expect(taskStart(c, { anchor: T2, at: 3_000 }, 30_000)).toBe(30_000)
  })

  test('first seen with its anchor on the frames\' clock: a browser clock ahead of the server shows the task\'s real time', () => {
    const c = frameClock(() => 0)
    // The server is at 1_000_000 and the browser is 5 minutes ahead of it.
    c.arrived(1_000_000, 1_300_000)
    // The task started 4 s ago on the server: 4 s elapsed, never 5m 4s.
    expect(taskStart('c9', { anchor: T1, at: 996_000 }, 1_300_000, c)).toBe(1_296_000)
    // A second later the same start still marks 5 s.
    expect(taskStart('c9', { anchor: T1, at: 996_000 }, 1_301_000, c)).toBe(1_296_000)
  })

  test('a reload in the demo counts on the frames\' clock, not the browser\'s day', () => {
    const c = frameClock(() => 0)
    const demoNow = Date.UTC(2026, 10, 16, 8, 0, 20)
    const browserNow = demoNow + 40 * 24 * 3_600_000
    c.arrived(demoNow, browserNow)
    expect(taskStart('c10', { anchor: T1, at: demoNow - 5_000 }, browserNow, c)).toBe(browserNow - 5_000)
  })

  test('a task first seen mid-way before any frame gives the gap waits for one', () => {
    const c = frameClock(() => 0)
    expect(taskStart('c11', { anchor: T1, at: 50_000 }, 130_000, c)).toBeNull()
    c.arrived(100_000, 130_000)
    expect(taskStart('c11', { anchor: T1, at: 50_000 }, 130_000, c)).toBe(80_000)
  })

  test('a send started before the gap is known carries on and a corrected browser clock carries its elapsed time on', () => {
    let mono = 0
    const c = frameClock(() => mono)
    // No frame yet: a send starts on the browser's clock, 5 minutes ahead of the server's.
    expect(taskStart('c12', { anchor: null, at: null }, 1_300_000, c)).toBe(1_300_000)
    c.arrived(1_001_000, 1_301_000)
    expect(taskStart('c12', { anchor: T1, at: 1_000_000 }, 1_301_000, c)).toBe(1_300_000)
    // The browser's clock is corrected back to the server's time while the task runs.
    mono += 2_000
    c.arrived(1_003_000, 1_003_000)
    expect(taskStart('c12', { anchor: T1, at: 1_000_000 }, 1_003_000, c)).toBe(1_000_000)
  })

  // Any run of tasks, as the thread renders them: each may begin as a send whose turn isn't known yet, then is known, and
  // ends or gives way to the next. Within a task the start never moves and the elapsed time never counts back.
  const task = fc.record({
    sending: fc.array(fc.integer({ min: 0, max: 3_000 }), { maxLength: 3 }),
    known: fc.array(fc.integer({ min: 0, max: 5_000 }), { maxLength: 6 }),
    ends: fc.boolean(),
  })
  let propChats = 0
  fcTest.prop([fc.array(task, { maxLength: 8 })], { numRuns: runs('default') })(
    'within one task the start never moves, and elapsed time never counts back', tasks => {
      let now = 1_000_000
      let ended = true
      // A chat of its own: no clock from an earlier run.
      const chat = `p${++propChats}`
      tasks.forEach((t, k) => {
        // A send before its turn is known only follows a task that ended (else the running task names the line).
        const renders = [...(ended ? t.sending.map(gap => ({ gap, anchor: null })) : []), ...t.known.map(gap => ({ gap, anchor: `t${k}` }))]
        let first: number | null = null
        let elapsed = 0
        for (const { gap, anchor } of renders) {
          now += gap
          const start = taskStart(chat, { anchor, at: anchor === null ? null : now - 500 }, now)!
          first ??= start
          expect(start).toBe(first)
          expect(now - start).toBeGreaterThanOrEqual(elapsed)
          elapsed = now - start
        }
        if (t.ends) taskStart(chat, null, now)
        ended = t.ends || renders.length === 0 && ended
      })
    },
  )
})

describe('elapsedText', () => {
  test.each([[999, '0s'], [1000, '1s'], [59_999, '59s'], [60_000, '1m 0s'], [65_000, '1m 5s'], [3_600_000, '1h 0m'], [3_725_000, '1h 2m']])('%i ms', (ms, text) => {
    expect(elapsedText(ms)).toBe(text)
  })
})

test("a deleted task's clock is forgotten, so brought back it counts from its message again", async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.resetModules()
  const { useUi } = await import('../../state/store')
  const { taskStart: start } = await import('./task-clock')
  expect(start('c_deleted', { anchor: T1, at: 1000 }, 5000)).toBe(1000)
  useUi.getState().deleteChats(['c_deleted'])
  expect(start('c_deleted', { anchor: T1, at: 2000 }, 5000)).toBe(2000)
  vi.unstubAllGlobals()
})
