import { describe, expect, it } from 'vitest'
import { colourDrift, readLines, survived, type Graded, type Seen, type Verdict } from './score.ts'

const saw = (...texts: string[]): Seen[] => texts.map(text => ({ text, ground: [243, 235, 217] }))
const kept = (line: string, ...texts: string[]) => readLines([line], saw(...texts))[0]!.kept

describe('reading a label back', () => {
  it('finds a line the reader split, joined or put in other capitals', () => {
    expect(kept('Cedar & Salt', 'TOLVANNE', 'Cedar', '& Salt', 'HAND WASH')).toBe(true)
    expect(kept('Net 125 g', 'Net 125g')).toBe(true)
    expect(kept('HAND WASH', 'Hand wash')).toBe(true)
  })
  it('does not accept a letter wrong, lost, added or part of a longer word, and says what was read', () => {
    for (const wrong of ['TOLVANME', 'TOLVANE', 'TOLVANNNE', 'TOLVANNES']) expect(readLines(['TOLVANNE'], saw('Cedar & Salt', wrong))).toEqual([{ line: 'TOLVANNE', kept: false, nearest: wrong }])
  })
  it('says nothing like it was read when the line is gone', () => {
    expect(readLines(['Batch 0417'], saw('HAND WASH'))).toEqual([{ line: 'Batch 0417', kept: false, nearest: null }])
    expect(readLines(['Batch 0417'], [])).toEqual([{ line: 'Batch 0417', kept: false, nearest: null }])
  })
})

describe('whether a label survived', () => {
  const same: Verdict = { words: 'same', logo: 'same', colours: 'same', shape: 'same', why: '' }
  const graded = (o: Partial<Graded>): Graded => ({ id: 'x', lines: [{ line: 'A', kept: true, nearest: 'A' }], drift: [0], verdicts: [same, same], judgeUsd: 0, ...o })
  it('needs every line, and the same logo, colours and shape in both orders', () => {
    expect(survived(graded({}))).toBe(true)
    expect(survived(graded({ lines: [{ line: 'A', kept: true, nearest: 'A' }, { line: 'B', kept: false, nearest: null }] }))).toBe(false)
    for (const point of ['logo', 'colours', 'shape'] as const) {
      expect(survived(graded({ verdicts: [same, { ...same, [point]: 'changed' }] })), point).toBe(false)
      expect(survived(graded({ verdicts: [{ ...same, [point]: 'hidden' }, same] })), point).toBe(false)
    }
  })
  it("leaves the judge's reading of the words to the report: the reader decides them", () => {
    expect(survived(graded({ verdicts: [{ ...same, words: 'changed' }, same] }))).toBe(true)
  })
})

it('measures colour drift as the eye would: none, a shade, another colour', () => {
  expect(colourDrift([243, 235, 217], [243, 235, 217])).toBe(0)
  expect(colourDrift([0, 0, 0], [255, 255, 255])).toBeCloseTo(100, 0)
  expect(colourDrift([24, 74, 54], [28, 78, 58])).toBeLessThan(5)
  expect(colourDrift([24, 74, 54], [22, 34, 78])).toBeGreaterThan(30)
})
