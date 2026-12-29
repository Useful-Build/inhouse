// The path the caret takes as it writes dictated text in: from the first new word to the last, line by line. Pure
// numbers, so "no word shows ahead of the caret" can be tested without a browser.

/** A cubic Bézier curve through (0,0) and (1,1), as CSS timing functions are: how far along at `x`. */
export function bezier(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
  const at = (t: number, a: number, b: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3
  return x => {
    let low = 0
    let high = 1
    for (let i = 0; i < 20; i++) { const mid = (low + high) / 2; if (at(mid, x1, x2) < x) low = mid; else high = mid }
    return at((low + high) / 2, y1, y2)
  }
}
export const WRITE_CURVE = 'cubic-bezier(.4, 0, .2, 1)'
const written = bezier(0.4, 0, 0.2, 1)
/** When the caret has come `share` of the way. */
export function whenWritten(share: number): number {
  let low = 0
  let high = 1
  for (let i = 0; i < 24; i++) { const mid = (low + high) / 2; if (written(mid) < share) low = mid; else high = mid }
  return (low + high) / 2
}

export interface WordBox { left: number; right: number; top: number }
/** How long a caret takes from one line's end to the next one's start, in shares of the whole time. */
const JUMP = 1e-4
/** The caret at one moment: `offset` of the whole time, on `line`, at `x`. */
export interface CaretPoint { offset: number; line: number; x: number }
export interface WritePath {
  ms: number
  /** Each line's top. */
  tops: number[]
  points: CaretPoint[]
  /** Which line each word is on. */
  lineOf: number[]
}

const SAMPLES = 24
const SAME_LINE = 3
const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v))

export function writePath(words: readonly WordBox[]): WritePath {
  const lines: { top: number; from: number; to: number }[] = []
  const lineOf = words.map(w => {
    const line = lines.at(-1)
    if (!line || Math.abs(line.top - w.top) > SAME_LINE) lines.push({ top: w.top, from: w.left, to: w.right })
    else line.to = w.right
    return lines.length - 1
  })
  const ends: number[] = []
  let length = 0
  for (const line of lines) { length += line.to - line.from; ends.push(length) }
  const total = Math.max(1, length)
  const breaks = ends.slice(0, -1).map(end => whenWritten(end / total))
  const samples: CaretPoint[] = Array.from({ length: SAMPLES + 1 }, (_, i) => {
    const offset = i / SAMPLES
    const done = length * written(offset)
    let line = 0
    while (line < lines.length - 1 && done > ends[line]!) line++
    return { offset, line, x: lines[line]!.to - (ends[line]! - done) }
  })
  // At a line break the caret jumps: two moments, one right after the other. It never cuts across the words.
  // A sample taken during a jump, or a rounding error before it, is already on the next line and would send it back.
  const points = samples.filter(p => !breaks.some(at => Math.abs(p.offset - at) <= JUMP))
  breaks.forEach((offset, line) => {
    points.push({ offset, line, x: lines[line]!.to }, { offset: Math.min(1, offset + JUMP), line: line + 1, x: lines[line + 1]!.from })
  })
  points.sort((a, b) => a.offset - b.offset || a.line - b.line || a.x - b.x)
  return { ms: clamp(160 + length / 6, 160, 420), tops: lines.map(l => l.top), points, lineOf }
}

/** How much of a word's right side is still hidden at a point: all of it before the caret gets there, none after. */
export function hiddenRight(word: WordBox, line: number, point: CaretPoint): number {
  const width = word.right - word.left
  if (point.line < line) return width + 2
  if (point.line > line) return -2
  return clamp(word.right - point.x, -2, width + 2)
}
/** How much of a selected word's left side the caret has wiped at a point. */
export function wipedLeft(left: number, width: number, line: number, point: CaretPoint): number {
  if (point.line < line) return -2
  if (point.line > line) return width + 2
  return clamp(point.x - left, -2, width + 2)
}
