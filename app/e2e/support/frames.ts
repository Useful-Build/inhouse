// The frame sampler the motion scenarios share (e2e/motion/): what the person sees in each animation frame while a chat
// opens, switches, reloads or comes back. Each frame records which loading states show (the shell's loading screen, the
// new-task hero, the thread's skeleton, raw markdown waiting for its renderer), the message rows (how many are drawn, and
// where each one in view sits), the top of one chosen row (the anchor) and the thread's scrollTop. The page also keeps its
// clicks and its layout shifts, so a check can count from "the click" or sum the shift after the rows came.
//
// A frame is read in the task right after the frame's rendering (a frame, then a message: what the app's `painted` marks
// wait for, lib/marks.ts), so a size fix made in the same frame (a ResizeObserver, a scroll correction) is already in it
// and never reads as a jump the person didn't see.
//
// The checks below are pure (e2e/support/frames.test.ts runs them in the unit suite), so a scenario reads as its budget:
// `firstFrameAfter`, `framesWhere`, `stateRuns` and `statesForward`, `maxRowShift`, `maxRowGrowth`, `layoutShiftAfter`, `fps`.
// The selectors are the app's contract with these checks: a change that drops one of them must move it here.
import { writeFileSync } from 'node:fs'
import type { Page, TestInfo } from '@playwright/test'

/** The app's markers the sampler reads (each one a data attribute the app sets for exactly this state). */
export const SEL = {
  /** The shell's loading screen before the first read (NotConnected) and a page whose code is still loading (App.tsx). */
  shell: '[data-app-loading], [data-page-loading]',
  /** The new-task hero ("What should we work on today?"), Chats.tsx. */
  hero: '[data-new-task]',
  /** The thread's skeleton while a stored chat's history is read, Chats.tsx. */
  threadSkeleton: '[data-chat-loading]',
  /** Markdown shown as plain text while its renderer loads, chat/markdown/index.tsx. */
  rawMarkdown: '[data-markdown-loading]',
  /** A message row of the thread; stubs (rows far from the view, kept as their height) are left out. */
  row: '[data-chat-msg]:not([data-stub])',
  /** The thread's scrolling box. */
  scroller: '[data-slot="message-scroller-viewport"]',
  /** The newest question, which Message Scroller pins: the default anchor. */
  newestQuestion: '[data-scroll-anchor="true"]',
} as const

/**
 * One frame as the person saw it. Tops are in px from the top of the window, so anything that moves a row on screen moves
 * them: a scroll, or the whole thread pushed down by a banner above it.
 */
export interface FrameSample {
  /** `performance.now()` when the frame was read: just after it painted. */
  t: number
  /** What the test said it was doing (`Sampler.phase`). */
  phase: string
  hash: string
  shell: boolean
  hero: boolean
  threadSkeleton: boolean
  /** Raw markdown blocks in view. */
  rawMarkdown: number
  /** Message rows drawn (in the DOM, not stubs), in view or not. */
  rows: number
  /** The top of each row in the thread's view (its scroller), from the window's top, by its message id. Empty: no row shows. */
  tops: Record<string, number>
  /** The height of each of those rows: growth inside a row (a line, a card, a steps row added in it) moves no top. */
  heights?: Record<string, number>
  /** The anchor row's top, or null when it isn't drawn. */
  anchor: number | null
  /** The thread's scrollTop, or null without a thread. */
  scrollTop: number | null
  /** The scenario's own markers (`SamplerOptions.count`): how many of each are in view. Absent when it names none. */
  counts?: Record<string, number>
}

export interface LayoutShift { t: number; value: number; hadRecentInput: boolean }

/** A sampled run: its frames, the page's clicks (times) and its layout shifts. */
export interface FrameRun { frames: FrameSample[]; clicks: number[]; shifts: LayoutShift[] }

export interface SamplerOptions {
  /** The anchor row: a CSS selector (default the newest question). */
  anchor?: string
  /** Markers of the scenario's own, by name: each frame counts the elements in view that match the selector. */
  count?: Record<string, string>
}

interface Win { __frames?: FrameRun & { phase: string; stop: boolean } }

/** The in-page sampler. Self-contained: Playwright sends its source to the page. */
function install(args: { sel: typeof SEL; anchor: string; count: Record<string, string> | null }): void {
  // An init script runs in every frame of the page; only the app's own document is sampled.
  if (window !== window.top) return
  const w = window as unknown as Win
  const run = { frames: [] as FrameSample[], clicks: [] as number[], shifts: [] as LayoutShift[], phase: 'start', stop: false }
  w.__frames = run
  const { sel } = args
  addEventListener('click', () => { run.clicks.push(performance.now()) }, true)
  new PerformanceObserver(list => {
    for (const e of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) run.shifts.push({ t: e.startTime, value: e.value, hadRecentInput: e.hadRecentInput })
  }).observe({ type: 'layout-shift', buffered: true })
  const shown = (el: Element) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  const inView = (el: Element) => {
    if (!shown(el)) return false
    const r = el.getBoundingClientRect()
    return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && r.height > 0
  }
  const any = (q: string) => [...document.querySelectorAll(q)].some(inView)
  const read = () => {
    const scroller = document.querySelector(sel.scroller)
    const view = scroller?.getBoundingClientRect()
    const tops: Record<string, number> = {}
    const heights: Record<string, number> = {}
    const rows = document.querySelectorAll(sel.row)
    if (view) {
      for (const row of rows) {
        const r = row.getBoundingClientRect()
        const id = row.getAttribute('data-message-id')
        if (id !== null && r.bottom > view.top && r.top < view.bottom && shown(row)) { tops[id] = r.top; heights[id] = r.height }
      }
    }
    const anchor = document.querySelector(args.anchor)
    run.frames.push({
      t: performance.now(), phase: run.phase, hash: location.hash,
      shell: any(sel.shell), hero: any(sel.hero), threadSkeleton: any(sel.threadSkeleton),
      rawMarkdown: [...document.querySelectorAll(sel.rawMarkdown)].filter(inView).length,
      rows: rows.length, tops, heights,
      anchor: anchor ? anchor.getBoundingClientRect().top : null,
      scrollTop: scroller ? scroller.scrollTop : null,
      ...(args.count ? { counts: Object.fromEntries(Object.entries(args.count).map(([k, q]) => [k, [...document.querySelectorAll(q)].filter(inView).length])) } : {}),
    })
  }
  // A frame, then the task after it: the frame as painted.
  const after = new MessageChannel()
  after.port1.onmessage = () => { read(); if (!run.stop) requestAnimationFrame(tick) }
  const tick = () => after.port2.postMessage(null)
  requestAnimationFrame(tick)
}

/** A sampler running in a page. */
export interface Sampler {
  /** Labels the frames from now on. */
  phase(name: string): Promise<void>
  /** Waits until at least `n` more frames have been read. */
  more(n: number): Promise<void>
  /** Stops it and returns the run. */
  stop(): Promise<FrameRun>
}

function samplerOf(page: Page): Sampler {
  const count = () => page.evaluate(() => (window as unknown as Win).__frames!.frames.length)
  return {
    phase: name => page.evaluate(n => { (window as unknown as Win).__frames!.phase = n }, name),
    more: async n => {
      const want = await count() + n
      await page.waitForFunction(m => (window as unknown as Win).__frames!.frames.length >= m, want)
    },
    stop: () => page.evaluate(() => {
      const run = (window as unknown as Win).__frames!
      run.stop = true
      return { frames: run.frames, clicks: run.clicks, shifts: run.shifts }
    }),
  }
}

const argsOf = (o: SamplerOptions) => ({ sel: SEL, anchor: o.anchor ?? SEL.newestQuestion, count: o.count ?? null })

/** Starts sampling the page as it is now (a switch, a return). */
export async function sampleFrames(page: Page, options: SamplerOptions = {}): Promise<Sampler> {
  await page.evaluate(install, argsOf(options))
  return samplerOf(page)
}

/**
 * Samples every document the page loads from its first frame (a reload, a cold load): the sampler starts with the
 * document's first script, before the app's. Call before the navigation; `stop` reads the document loaded last.
 */
export async function sampleFramesFromLoad(page: Page, options: SamplerOptions = {}): Promise<Sampler> {
  await page.addInitScript(install, argsOf(options))
  return samplerOf(page)
}

/** Writes the run next to the test's video, as `frames-<name>.json`, with what the scenario measured. */
export function saveFrames(info: TestInfo, name: string, run: FrameRun, measured: Record<string, unknown>): void {
  writeFileSync(info.outputPath(`frames-${name}.json`), JSON.stringify({ measured, ...run }, null, 1))
}

// ---------- the checks: pure ----------

/** What a frame shows, from the most finished state down: rows, the thread's skeleton, the hero, the shell, nothing. */
export type FrameState = 'rows' | 'skeleton' | 'hero' | 'shell' | 'blank'
export function stateOf(f: FrameSample): FrameState {
  if (Object.keys(f.tops).length > 0) return 'rows'
  if (f.threadSkeleton) return 'skeleton'
  if (f.hero) return 'hero'
  if (f.shell) return 'shell'
  return 'blank'
}

/** The states in order with repeats folded: `['blank', 'shell', 'skeleton', 'rows']` is one swap per step. */
export function stateRuns(frames: readonly FrameSample[]): FrameState[] {
  const out: FrameState[] = []
  for (const f of frames) { const s = stateOf(f); if (out.at(-1) !== s) out.push(s) }
  return out
}

/**
 * Where the states go backwards against `order` (earliest first): each step from a later state to an earlier one, or to
 * a state not in `order`. Empty when the frames only move forward.
 */
export function statesForward(frames: readonly FrameSample[], order: readonly FrameState[]): string[] {
  const out: string[] = []
  let at = -1
  frames.forEach((f, i) => {
    const s = stateOf(f)
    const k = order.indexOf(s)
    if (k === -1) out.push(`frame ${i} (${f.t.toFixed(0)}ms): ${s} is not one of ${order.join(' > ')}`)
    else if (k < at) out.push(`frame ${i} (${f.t.toFixed(0)}ms): back from ${order[at]} to ${s}`)
    else at = k
  })
  return out
}

/** The indexes of the frames where `test` holds. */
export function framesWhere(frames: readonly FrameSample[], test: (f: FrameSample) => boolean): number[] {
  return frames.flatMap((f, i) => (test(f) ? [i] : []))
}

/** The index of the first frame read after `t` (a click's time), or -1. */
export function firstFrameAfter(frames: readonly FrameSample[], t: number): number {
  return frames.findIndex(f => f.t > t)
}

/**
 * Whether a frame shows a row `before` didn't (`before`: the last frame before a click): the chat opened, not the one left.
 * A frame still showing only the old chat's rows counts as not showing yet, as a blank one does.
 */
export function showsNewRows(f: FrameSample, before: FrameSample | undefined): boolean {
  return Object.keys(f.tops).some(id => before === undefined || !(id in before.tops))
}

/** The index of the first frame from `from` on with rows in view, or -1. */
export function firstRowsFrame(frames: readonly FrameSample[], from = 0): number {
  const i = frames.slice(from).findIndex(f => stateOf(f) === 'rows')
  return i === -1 ? -1 : from + i
}

export interface RowShift { px: number; id: string | null; frame: number }

/**
 * The most any row moved from where it first showed, from frame `from` on (the first rows frame, after a click): each
 * row's top against its top in the first frame it was in view. Only meaningful while nothing scrolls on purpose.
 */
export function maxRowShift(frames: readonly FrameSample[], from: number): RowShift {
  const first = new Map<string, number>()
  let worst: RowShift = { px: 0, id: null, frame: -1 }
  for (let i = Math.max(0, from); i < frames.length; i++) {
    for (const [id, top] of Object.entries(frames[i]!.tops)) {
      const was = first.get(id)
      if (was === undefined) { first.set(id, top); continue }
      const px = Math.abs(top - was)
      if (px > worst.px) worst = { px, id, frame: i }
    }
  }
  return worst
}

/**
 * The most any row's height changed from its height in the first frame it was in view, from frame `from` on: growth (or
 * shrinking) inside a row, which `maxRowShift` can't see when it's the last row. `only` limits it to those rows.
 */
export function maxRowGrowth(frames: readonly FrameSample[], from: number, only?: (id: string) => boolean): RowShift {
  const first = new Map<string, number>()
  let worst: RowShift = { px: 0, id: null, frame: -1 }
  for (let i = Math.max(0, from); i < frames.length; i++) {
    for (const [id, h] of Object.entries(frames[i]!.heights ?? {})) {
      if (only && !only(id)) continue
      const was = first.get(id)
      if (was === undefined) { first.set(id, h); continue }
      const px = Math.abs(h - was)
      if (px > worst.px) worst = { px, id, frame: i }
    }
  }
  return worst
}

/** The layout shift (the browser's own score, as CLS counts it: input-driven shifts left out) at or after `t`. */
export function layoutShiftAfter(run: FrameRun, t: number): number {
  return run.shifts.filter(s => !s.hadRecentInput && s.t >= t).reduce((a, s) => a + s.value, 0)
}

/** Frames a second over the run. */
export function fps(frames: readonly FrameSample[]): number {
  if (frames.length < 2) return 0
  return (frames.length - 1) / ((frames.at(-1)!.t - frames[0]!.t) / 1000)
}
