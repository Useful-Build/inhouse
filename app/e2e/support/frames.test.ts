// The frame sampler's checks (frames.ts) on hand-made frames: what each one counts, so a motion scenario's budget reads
// as written.
import { describe, expect, it } from 'vitest'
import { firstFrameAfter, firstRowsFrame, fps, framesWhere, layoutShiftAfter, maxRowGrowth, maxRowShift, showsNewRows, stateOf, stateRuns, statesForward } from './frames.ts'
import type { FrameSample } from './frames.ts'

const frame = (t: number, over: Partial<FrameSample> = {}): FrameSample => ({
  t, phase: 'p', hash: '#/chats/a', shell: false, hero: false, threadSkeleton: false, rawMarkdown: 0, rows: 0, tops: {}, anchor: null, scrollTop: null, ...over,
})
const rows = (t: number, tops: Record<string, number>) => frame(t, { rows: Object.keys(tops).length, tops })

describe('stateOf and stateRuns', () => {
  it('reads the most finished state a frame shows, rows over a skeleton still in view', () => {
    expect(stateOf(frame(0))).toBe('blank')
    expect(stateOf(frame(0, { shell: true }))).toBe('shell')
    expect(stateOf(frame(0, { shell: true, hero: true }))).toBe('hero')
    expect(stateOf(frame(0, { threadSkeleton: true, hero: true }))).toBe('skeleton')
    expect(stateOf(frame(0, { threadSkeleton: true, tops: { a: 0 } }))).toBe('rows')
    // Rows drawn but none in view: not rows.
    expect(stateOf(frame(0, { rows: 4 }))).toBe('blank')
  })

  it('folds repeats, so one swap is one step', () => {
    const fs = [frame(0), frame(16, { shell: true }), frame(32, { shell: true }), frame(48, { threadSkeleton: true }), rows(64, { a: 0 }), rows(80, { a: 0 })]
    expect(stateRuns(fs)).toEqual(['blank', 'shell', 'skeleton', 'rows'])
  })
})

describe('statesForward', () => {
  const order = ['blank', 'shell', 'skeleton', 'rows'] as const
  it('passes frames that only move forward, skipping states included', () => {
    expect(statesForward([frame(0), rows(16, { a: 0 }), rows(32, { a: 0 })], order)).toEqual([])
  })
  it('names each step back, and a state outside the order', () => {
    const fs = [frame(0, { shell: true }), frame(16, { threadSkeleton: true }), frame(32, { shell: true }), frame(48, { hero: true }), rows(64, { a: 0 })]
    expect(statesForward(fs, order)).toEqual(['frame 2 (32ms): back from skeleton to shell', 'frame 3 (48ms): hero is not one of blank > shell > skeleton > rows'])
  })
})

describe('frame lookups', () => {
  const fs = [frame(0), frame(10, { threadSkeleton: true }), rows(20, { a: 0 }), frame(30, { rawMarkdown: 1, tops: { a: 0 } })]
  it('finds frames by test, the first after a time and the first with rows', () => {
    expect(framesWhere(fs, f => f.threadSkeleton)).toEqual([1])
    expect(framesWhere(fs, f => f.rawMarkdown > 0)).toEqual([3])
    expect(firstFrameAfter(fs, 10)).toBe(2)
    expect(firstFrameAfter(fs, 30)).toBe(-1)
    expect(firstRowsFrame(fs)).toBe(2)
    expect(firstRowsFrame(fs, 3)).toBe(3)
    expect(firstRowsFrame(fs.slice(0, 2))).toBe(-1)
  })
})

describe('showsNewRows', () => {
  it('counts a frame that still shows only the chat left as not showing the new one', () => {
    const before = rows(0, { old1: 0, old2: 100 })
    expect(showsNewRows(rows(16, { old1: 0, old2: 100 }), before)).toBe(false)
    expect(showsNewRows(frame(16), before)).toBe(false)
    expect(showsNewRows(rows(16, { old2: 100, a: 200 }), before)).toBe(true)
    // Nothing before the click (the first frame read): any row is new.
    expect(showsNewRows(rows(16, { a: 0 }), undefined)).toBe(true)
  })
})

describe('maxRowShift', () => {
  it('is the most any row moved from where it first showed, a row that comes later counted from its own first frame', () => {
    const fs = [
      rows(0, { old: 500 }), // before `from`: not counted
      rows(16, { a: 0, b: 100 }),
      rows(32, { a: 1, b: 100 }),
      rows(48, { a: 1, b: 103, c: 300 }),
      rows(64, { a: 0, b: 102, c: 299 }),
    ]
    expect(maxRowShift(fs, 1)).toEqual({ px: 3, id: 'b', frame: 3 })
    expect(maxRowShift(fs, 4)).toEqual({ px: 0, id: null, frame: -1 })
  })
  it('catches the whole thread pushed down: tops are from the window, so every row moves', () => {
    const fs = [rows(0, { a: 100, b: 300 }), rows(16, { a: 134, b: 334 })]
    expect(maxRowShift(fs, 0)).toEqual({ px: 34, id: 'a', frame: 1 })
  })
  it('catches a slow drift that no two frames show alone', () => {
    const fs = Array.from({ length: 10 }, (_, i) => rows(i * 16, { a: i }))
    expect(maxRowShift(fs, 0).px).toBe(9)
  })
})

describe('layoutShiftAfter and fps', () => {
  it('sums the shifts from a time on, leaving out those after input', () => {
    const run = { frames: [], clicks: [], shifts: [{ t: 5, value: 0.5, hadRecentInput: false }, { t: 20, value: 0.01, hadRecentInput: false }, { t: 30, value: 0.3, hadRecentInput: true }, { t: 40, value: 0.02, hadRecentInput: false }] }
    expect(layoutShiftAfter(run, 20)).toBeCloseTo(0.03)
    expect(layoutShiftAfter(run, 50)).toBe(0)
  })
  it('counts frames a second', () => {
    expect(fps(Array.from({ length: 61 }, (_, i) => frame(i * (1000 / 60))))).toBeCloseTo(60)
    expect(fps([frame(0)])).toBe(0)
  })
})

describe('maxRowGrowth', () => {
  const grown = (t: number, heights: Record<string, number>) => frame(t, { tops: Object.fromEntries(Object.keys(heights).map(k => [k, 0])), heights })
  it('is the most a row grew or shrank from its first height, from `from` on; a row first seen later starts there', () => {
    const fs = [grown(0, { a: 100 }), grown(16, { a: 100, b: 40 }), grown(32, { a: 134, b: 40 }), grown(48, { a: 134, b: 38 })]
    expect(maxRowGrowth(fs, 0)).toEqual({ px: 34, id: 'a', frame: 2 })
    // From frame 2 on, a starts at 134: only b moved.
    expect(maxRowGrowth(fs, 2)).toEqual({ px: 2, id: 'b', frame: 3 })
    expect(maxRowGrowth(fs, 0, id => id === 'b')).toEqual({ px: 2, id: 'b', frame: 3 })
  })
  it('is nothing for frames without heights', () => {
    expect(maxRowGrowth([rows(0, { a: 0 }), rows(16, { a: 5 })], 0)).toEqual({ px: 0, id: null, frame: -1 })
  })
})
