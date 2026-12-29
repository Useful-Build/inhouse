import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { hiddenRight, whenWritten, wipedLeft, writePath, type WordBox } from './write-path'

/** Words laid out as a browser would: a space between them, wrapped at `width`. */
function layOut(widths: number[], from: number, width: number): WordBox[] {
  let left = from
  let top = 0
  return widths.map((w, i) => {
    if (i > 0 && left + w > width) { left = 0; top += 22 }
    const box = { left, right: left + w, top }
    left += w + 4
    return box
  })
}
const words = fc.tuple(fc.array(fc.integer({ min: 6, max: 120 }), { minLength: 1, maxLength: 80 }), fc.integer({ min: 0, max: 600 }), fc.constantFrom(682, 690))

describe('writing the text in', () => {
  test.prop([words])('no word shows ahead of the caret', ([widths, from, width]) => {
    const boxes = layOut(widths, from, width)
    const path = writePath(boxes)
    for (const p of path.points) {
      boxes.forEach((word, i) => {
        const line = path.lineOf[i]!
        const shown = word.right - Math.max(0, hiddenRight(word, line, p))
        if (line === p.line) expect(shown).toBeLessThanOrEqual(Math.max(word.left, p.x) + 0.01)
        if (line > p.line) expect(shown).toBeLessThanOrEqual(word.left)
        if (line < p.line) expect(shown).toBe(word.right)
      })
    }
  })
  // The example samples the caret in the middle of a jump between lines.
  test.prop([words], { examples: [[[[59, 116, 42, 117, 35, 117, 119, 6, 49], 177, 682]]] })('it goes forward only, starts at the first word and ends with everything showing', ([widths, from, width]) => {
    const boxes = layOut(widths, from, width)
    const path = writePath(boxes)
    path.points.reduce((a, b) => {
      expect(b.offset).toBeGreaterThanOrEqual(a.offset)
      expect(b.line > a.line || (b.line === a.line && b.x >= a.x - 0.01)).toBe(true)
      return b
    })
    expect(path.points[0]!.x).toBeCloseTo(boxes[0]!.left, 1)
    boxes.forEach((word, i) => expect(hiddenRight(word, path.lineOf[i]!, path.points.at(-1)!)).toBeLessThanOrEqual(0.1))
    expect(path.ms).toBeGreaterThanOrEqual(160)
    expect(path.ms).toBeLessThanOrEqual(420)
  })
  it('wipes a selected word from its left as the caret passes', () => {
    expect([0, 50, 75, 100, 200].map(x => wipedLeft(50, 50, 0, { offset: 0, line: 0, x }))).toEqual([-2, 0, 25, 50, 52])
  })
  it('is 92% of the way two thirds into the time', () => {
    expect(whenWritten(0.92)).toBeCloseTo(0.66, 1)
  })
})
