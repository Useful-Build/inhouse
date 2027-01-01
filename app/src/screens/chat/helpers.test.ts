// The helpers' words (helpers.ts), as Wasim picked them on 2026-12-13. Ways it can fail:
//  1. the line counts "1 helpers";
//  2. the line says none is back when one ended, or still counts once all are;
//  3. the steps row leaves out the helpers, counts a failed one as fine, or says they looked into it on a stopped turn;
//  4. a helper row's words lose a done one's steps and time, or why one stopped;
//  5. a reopened turn (its saved trace, no frames) loses its helpers, reads one that didn't finish as done, or words its
//     steps row otherwise than a turn this tab saw end;
//  6. a working helper's seconds follow the browser's clock against the server's (a clock ahead shows a new helper at
//     "30s"; one behind shows none until it catches up).
import { describe, expect, it } from 'vitest'
import { HELPER_THINKING, helperLine, helpersAsked, helpersCounted, helpersOf, helpersOfTrace, helpersSettled, poseOf, type HelperInfo } from './helpers'
import type { HelperFrame } from './view'
import { THINKING } from './status'
import { frameClock } from '../../state/frame-clock'

const T0 = Date.UTC(2026, 11, 13, 10)
const working = (name: string, startS = 0, step: string | null = null): HelperInfo => ({ id: name.replace(/\W/g, ''), name, work: 'reading', state: 'working', startMs: T0 + startS * 1000, endMs: null, steps: step === null ? [] : [{ id: 's0', label: step }] })
/** The frames' clock with the browser's clock `aheadMs` ahead of the server's (a frame stamped T0 arriving live). */
const clockAhead = (aheadMs: number) => {
  const c = frameClock()
  c.arrived(T0, T0 + aheadMs)
  return c
}
const SAME = clockAhead(0)
const ended = (h: HelperInfo, state: 'done' | 'failed' | 'stopped', endS: number): HelperInfo => ({ ...h, state, endMs: T0 + endS * 1000 })

const A = working('Read refund reasons')
const B = working('Pull Klaviyo flows', 2)
const C = working('Compare last 4 weeks', 1)

describe('the status line while helpers work', () => {
  it('closed, names every helper in the order they started', () => {
    // The rows name them; the sentence over them counts how many were asked.
    expect(helpersAsked([A, B, C])).toBe('3 helpers are looking into it')
    expect(helpersAsked([A])).toBe('1 helper is looking into it')
  })
  it('open, counts the ones still working', () => {
    // Said as how many are back, whether or not they finished, then that all are.
    expect(helpersAsked([ended(A, 'done', 15), B, C])).toBe('1 of 3 helpers has reported back')
    expect(helpersAsked([ended(A, 'done', 15), ended(B, 'failed', 11), C])).toBe('2 of 3 helpers have reported back')
    expect(helpersAsked([ended(A, 'done', 15), ended(B, 'failed', 11), ended(C, 'done', 21)])).toBe('Putting it together')
  })
})

describe('the steps row once the turn ended', () => {
  it('adds the helpers to how long it worked, and how many didn\'t finish', () => {
    const all = [ended(A, 'done', 15), ended(B, 'failed', 11), ended(C, 'done', 21)]
    expect(helpersSettled('Worked for 46s', all, false)).toBe("3 helpers looked into it · 1 couldn't finish")
    expect(helpersSettled('Worked for 46s', [ended(A, 'done', 15), ended(C, 'done', 21)], false)).toBe('2 helpers looked into it')
    expect(helpersSettled('Worked', [ended(A, 'done', 15)], false)).toBe('1 helper looked into it')
  })
  it('says a stopped turn stopped, with its helpers', () => {
    expect(helpersSettled('Worked for 46s', [ended(A, 'done', 15), ended(B, 'stopped', 9), ended(C, 'stopped', 9)], true)).toBe('Stopped · 3 helpers')
    expect(helpersCounted('Worked for 46s', { count: 3, failed: 1 }, true)).toBe('Stopped · 3 helpers')
  })
  it('is the worked words alone with no helper', () => {
    expect(helpersSettled('Worked for 46s', [], false)).toBe('Worked for 46s')
    expect(helpersSettled('Worked for 46s', [], true)).toBe('Worked for 46s')
  })
})

describe("a helper's pose", () => {
  it.each([
    ['thinking', working('x')], ['thinking', { ...working('x'), stepCount: 2 }], ['working', working('x', 0, 'Reading a file')],
    ['done', ended(A, 'done', 5)], ['stopped', ended(A, 'failed', 5)], ['stopped', ended(working('x', 0, 'Reading a file'), 'stopped', 5)],
  ] as const)('is %s', (pose, h) => { expect(poseOf(h)).toBe(pose) })
})

describe("a helper row's second line", () => {
  it('a working helper: its newest step and its seconds, from its first whole second', () => {
    expect(helperLine(working('x', 0, 'Looking at your Shopify'), T0 + 7400, SAME)).toEqual({ text: 'Looking at your Shopify', secs: '7s' })
    expect(helperLine(working('x', 0, 'Looking at your Shopify'), T0 + 999, SAME)).toEqual({ text: 'Looking at your Shopify', secs: null })
    expect(helperLine(working('x'), T0 + 65_000, SAME)).toEqual({ text: 'Thinking', secs: '1m 5s' })
    expect(helperLine({ ...working('x'), stepCount: 19 }, T0 + 5_000, SAME)).toEqual({ text: '19 steps', secs: '5s' })
    expect(helperLine({ ...working('x'), stepCount: 1 }, T0 + 5_000, SAME)).toEqual({ text: '1 step', secs: '5s' })
    expect(helperLine({ ...working('x', 0, 'Looking at your Shopify'), stepCount: 19 }, T0 + 5_000, SAME)).toEqual({ text: 'Looking at your Shopify · 19 steps', secs: '5s' })
  })
  it("before its first step it says the status line's own word", () => {
    expect(HELPER_THINKING).toBe(THINKING)
  })
  it('an ended helper: done with its length (at least a second), or how it ended with none', () => {
    expect(helperLine(ended(A, 'done', 15), T0 + 99_000, SAME)).toEqual({ text: 'Done', secs: '15s' })
    expect(helperLine(ended(A, 'done', 0), T0, SAME)).toEqual({ text: 'Done', secs: null })
    expect(helperLine({ ...ended(A, 'done', 15), stepCount: 4, summary: 'Refunds are mostly sizing.' }, T0 + 99_000, SAME)).toEqual({ text: 'Done, 4 steps', secs: '15s' })
    expect(helperLine({ ...ended(A, 'done', 15), stepCount: 1 }, T0 + 99_000, SAME).text).toBe('Done, 1 step')
    expect(helperLine(ended(B, 'failed', 11), T0 + 99_000, SAME)).toEqual({ text: "Didn't finish", secs: null })
    expect(helperLine({ ...ended(B, 'failed', 11), reason: 'Stripe stopped answering' }, T0 + 99_000, SAME))
      .toEqual({ text: 'Stripe stopped answering', secs: null })
    expect(helperLine({ ...ended(B, 'failed', 11), stepCount: 19 }, T0 + 99_000, SAME))
      .toEqual({ text: 'Stopped after 19 steps', secs: null })
    expect(helperLine({ ...ended(B, 'failed', 11), stepCount: 1 }, T0 + 99_000, SAME))
      .toEqual({ text: 'Stopped after 1 step', secs: null })
    expect(helperLine({ ...ended(B, 'failed', 11), stepCount: 19, reason: 'Stripe stopped answering' }, T0 + 99_000, SAME))
      .toEqual({ text: 'Stripe stopped answering', secs: null })
    expect(helperLine(ended(C, 'stopped', 9), T0 + 99_000, SAME)).toEqual({ text: 'Stopped', secs: null })
    expect(helperLine({ ...ended(C, 'stopped', 9), stepCount: 4 }, T0 + 99_000, SAME)).toEqual({ text: 'Stopped after 4 steps', secs: null })
  })
  it("a working helper's seconds don't follow a browser clock ahead of the server's or behind it", () => {
    // The helper started at T0 on the server, its frame seen live: 400 ms later it shows no seconds, 7.4 s later "7s".
    expect(helperLine(working('x'), T0 + 30_400, clockAhead(30_000)).secs).toBeNull()
    expect(helperLine(working('x'), T0 + 37_400, clockAhead(30_000)).secs).toBe('7s')
    expect(helperLine(working('x'), T0 - 22_600, clockAhead(-30_000)).secs).toBe('7s')
  })
  it('a helper replayed (a reload mid-run) counts from its frame\'s time, read on the live frames\' clock', () => {
    const c = frameClock()
    // Its start replayed 40 s late, then a live frame: the clocks' gap is the live one's, 30 s.
    c.arrived(T0, T0 + 70_000)
    c.arrived(T0 + 40_000, T0 + 70_000)
    expect(helperLine(working('x'), T0 + 70_000, c).secs).toBe('40s')
  })
  it("a working helper's seconds stay right after the browser clock is corrected", () => {
    let mono = 0
    const c = frameClock(() => mono)
    // Started at T0 on the server, its first frame seen with the browser 30 s ahead.
    c.arrived(T0, T0 + 30_000)
    // 7 s later the browser clock is corrected back to the server's, with a live frame.
    mono += 7_000
    c.arrived(T0 + 7_000, T0 + 7_000)
    expect(helperLine(working('x'), T0 + 7_000, c).secs).toBe('7s')
  })
})

describe('a reopened turn, from its saved trace', () => {
  const step = (startMs: number, helper?: { id: string; name: string; ended?: { ms: number; outcome: 'done' | 'failed'; summary?: string } }) =>
    ({ label: 'Bringing in helpers', kind: 'tool' as const, startMs, endMs: startMs, depth: 1, detail: 'Agent', ...(helper ? { helper: { work: 'reading' as const, ...helper } } : {}) })
  const trace = {
    durationMs: 46_000,
    steps: [
      { label: 'Inhouse agent', kind: 'root' as const, startMs: 0, endMs: 46_000, depth: 0, detail: '1 question' },
      step(1000, { id: 'toolu_A', name: 'Read refund reasons', ended: { ms: 16_000, outcome: 'done' } }),
      step(2000, { id: 'toolu_B', name: 'Pull Klaviyo flows', ended: { ms: 13_000, outcome: 'failed' } }),
      step(2500),
      step(3000, { id: 'toolu_C', name: 'Compare last 4 weeks' }),
    ],
  }
  it('has its helpers in start order, done, failed, or stopped when the turn ended first', () => {
    const hs = helpersOfTrace(trace)
    expect(hs.map(h => [h.name, h.state])).toEqual([['Read refund reasons', 'done'], ['Pull Klaviyo flows', 'failed'], ['Compare last 4 weeks', 'stopped']])
    expect(hs.map(h => helperLine(h, T0, SAME))).toEqual([{ text: 'Done', secs: '15s' }, { text: "Didn't finish", secs: null }, { text: 'Stopped', secs: null }])
  })
  it("words its steps row from its summary's counts as a turn seen here", () => {
    const hs = helpersOfTrace(trace)
    expect(helpersCounted('Worked for 46s', { count: 3, failed: 1 })).toBe(helpersSettled('Worked for 46s', hs, false))
    expect(helpersCounted('Worked for 46s', { count: 1, failed: 0 })).toBe('1 helper looked into it')
    expect(helpersCounted('Worked for 46s', undefined)).toBe('Worked for 46s')
  })
  it("keeps a done helper's finding and marks its unfinished helpers by how the turn ended", () => {
    const withSummary = {
      ...trace,
      steps: [
        trace.steps[0]!,
        step(1000, { id: 'toolu_A', name: 'Read refund reasons', ended: { ms: 16_000, outcome: 'done', summary: 'Refunds are mostly sizing.' } }),
        step(3000, { id: 'toolu_C', name: 'Compare last 4 weeks' }),
      ],
    }
    const failed = helpersOfTrace({ ...withSummary, outcome: 'failed' })
    expect(failed.map(h => [h.name, h.state, h.summary ?? null])).toEqual([
      ['Read refund reasons', 'done', 'Refunds are mostly sizing.'],
      ['Compare last 4 weeks', 'failed', null],
    ])
    expect(helpersOfTrace({ ...withSummary, outcome: 'stopped' })[1]!.state).toBe('stopped')
    expect(helpersCounted('Worked for 46s', { count: 2, failed: 1 })).toBe("2 helpers looked into it · 1 couldn't finish")
    expect(helpersCounted('Worked for 46s', { count: 2, failed: 1 }, true)).toBe('Stopped · 2 helpers')
  })
  it("has each helper's own steps when the trace links them, none when it doesn't", () => {
    const own = (label: string, detail: string, by?: string) => ({ label, kind: 'tool' as const, startMs: 4000, endMs: 4000, depth: 1, detail, ...(by ? { by } : {}) })
    const linked = { ...trace, steps: [...trace.steps, own('Looking at your Shopify', 'mcp__apps__shopify_orders_search', 'toolu_A'), own('Reading a file', 'Read'), own('Working it out', 'Bash', 'toolu_A')] }
    expect(helpersOfTrace(linked).map(h => h.steps.map(s => [s.label, s.tool]))).toEqual([
      [['Looking at your Shopify', 'mcp__apps__shopify_orders_search'], ['Working it out', 'Bash']], [], [],
    ])
    expect(helpersOfTrace(trace).every(h => h.steps.length === 0)).toBe(true)
  })
  it("takes a done helper's finding from its end frame, and says Done when it has none", () => {
    const frames: HelperFrame[] = [
      { ms: 0, ev: { type: 'helper.started', turnId: 't', helperId: 'a', name: 'A', work: 'reading' } },
      { ms: 0, ev: { type: 'helper.started', turnId: 't', helperId: 'b', name: 'B', work: 'files' } },
      { ms: 1000, ev: { type: 'helper.ended', turnId: 't', helperId: 'a', outcome: 'done', summary: 'Refunds are mostly sizing.' } },
      { ms: 2000, ev: { type: 'helper.ended', turnId: 't', helperId: 'b', outcome: 'done' } },
    ]
    const hs = helpersOf(frames)
    expect(hs.map(h => [h.state, h.summary ?? null])).toEqual([['done', 'Refunds are mostly sizing.'], ['done', null]])
    expect(helperLine(hs[0]!, T0, SAME).text).toBe('Done')
    expect(helperLine(hs[1]!, T0, SAME).text).toBe('Done')
  })
  it('carries step counts and failure reasons from live frames and saved traces without changing old traces', () => {
    const frames: HelperFrame[] = [
      { ms: 0, ev: { type: 'helper.started', turnId: 't', helperId: 'a', name: 'A', work: 'reading' } },
      { ms: 500, ev: { type: 'helper.progress', turnId: 't', helperId: 'a', steps: 19 } },
      // An out-of-order lower progress count never moves the count backwards.
      { ms: 600, ev: { type: 'helper.progress', turnId: 't', helperId: 'a', steps: 7 } },
    ]
    const live = helpersOf(frames)[0]!
    expect(helperLine(live, T0 + 2_000, SAME).text).toBe('19 steps')
    const stopped = helpersOf([...frames, { ms: 2000, ev: { type: 'turn.finished', turnId: 't', outcome: 'stopped' } }])[0]!
    expect(helperLine(stopped, T0 + 2_000, SAME).text).toBe('Stopped after 19 steps')
    const failed = helpersOf([...frames, { ms: 2000, ev: { type: 'helper.ended', turnId: 't', helperId: 'a', outcome: 'failed', steps: 19, reason: 'Stripe stopped answering' } }])[0]!
    expect(helperLine(failed, T0 + 2_000, SAME).text).toBe('Stripe stopped answering')

    const reopened = helpersOfTrace({
      durationMs: 10_000,
      steps: [
        { label: 'Inhouse agent', kind: 'root', startMs: 0, endMs: 10_000, depth: 0, detail: '1 question' },
        { label: 'Bringing in helpers', kind: 'tool', startMs: 0, endMs: 0, depth: 1, detail: 'Agent', helper: { id: 'a', name: 'A', work: 'reading', steps: 19, ended: { ms: 5000, outcome: 'failed', steps: 19, reason: 'Stripe stopped answering' } } },
        { label: 'Bringing in helpers', kind: 'tool', startMs: 0, endMs: 0, depth: 1, detail: 'Agent', helper: { id: 'b', name: 'B', work: 'reading', steps: 5 } },
      ],
    })
    expect(reopened.map(h => helperLine(h, T0, SAME).text)).toEqual([
      'Stripe stopped answering',
      'Stopped after 5 steps',
    ])
  })
})
