// The places of an answer's made pictures. Ways it can fail, written first: a picture lands in another's place, or in the
// order it came instead of its own; a place waits for ever once the turn is over, or a failed one shows as waiting; a Stop
// leaves empty places; two calls mix; a turn with its trace gone loses its pictures; the ratio's words say another shape;
// Retry offers what can't help, or sends a refused prompt as it was; a picture made for a file takes a place in the chat, or
// one that ended up in no file is hidden for good.
import { describe, expect, it, test } from 'vitest'
import { IMAGE_NOT_MADE } from '../../../shared/contract/images'
import type { TurnFile } from '../../../shared/contract/runs'
import { inlineOf, placesOf, readyWords, type AnswerCall } from './made-images'
import { NOT_MADE_TEXT, retryWords, shapeWords } from './made-words'

const file = (call: string, n: number, size = {}): TurnFile => ({ turnId: 't_1', fileId: `f_${call}${n}`, name: `${call}-${n}.png`, bytes: 1, contentType: 'image/png', image: { call, n, model: 'Muse Image 2.0', ...size } })
const call = (id: string, count: number, over: Partial<AnswerCall> = {}): AnswerCall => ({ call: id, count, width: 4, height: 5, notMade: [], live: true, ...over })
const said = (files: TurnFile[], calls: AnswerCall[]) => placesOf(files, calls).map(p => `${p.key} ${p.state === 'ready' ? p.file.fileId : p.state === 'failed' ? p.why : 'waiting'}`)

describe('placesOf', () => {
  it('fills each place by its number, whatever the order the pictures came in, and keeps the calls apart', () => {
    expect(said([file('b', 1), file('a', 3), file('a', 1)], [call('a', 4, { notMade: [{ n: 2, name: 'a-2', why: 'policy' }] }), call('b', 1)]))
      .toEqual(['a.1 f_a1', 'a.2 policy', 'a.3 f_a3', 'a.4 waiting', 'b.1 f_b1'])
  })
  it('waits only while the turn runs, and a Stop leaves no empty place', () => {
    expect(said([file('a', 1)], [call('a', 3, { live: false, notMade: [{ n: 2, name: 'a-2', why: 'stopped' }] })])).toEqual(['a.1 f_a1'])
  })
  it("shows a call only its files tell of, and leaves the answer's other files out", () => {
    const { image: _, ...chart } = file('x', 1)
    expect(said([chart, file('old', 2)], [])).toEqual(['old.2 f_old2'])
  })
  it("a picture's own size is its place's shape; until then it is the one asked for", () => {
    expect(placesOf([file('a', 1, { width: 1200, height: 800 }), file('a', 2)], [call('a', 3)]).map(p => [p.width, p.height])).toEqual([[1200, 800], [4, 5], [4, 5]])
  })
})

describe('inlineOf: pictures made for a file of the same answer', () => {
  const { image: _, ...page } = file('page', 1)
  const drawn = (files: TurnFile[], calls: AnswerCall[]) => {
    const inline = inlineOf(files, calls)
    return { files: inline.files.map(f => f.fileId), places: said([...inline.files], [...inline.calls]) }
  }
  it('hold no place and draw no picture while the answer runs, and the answer\'s own pictures keep theirs', () => {
    expect(drawn([file('m', 1), file('a', 1)], [call('m', 2, { forFile: true }), call('a', 2)])).toEqual({ files: ['f_a1'], places: ['a.1 f_a1', 'a.2 waiting'] })
    expect(drawn([], [call('m', 2, { forFile: true })])).toEqual({ files: [], places: [] })
  })
  it('stay out once the file is saved: the file is the result', () => {
    expect(drawn([file('m', 1), file('m', 2), page], [call('m', 2, { forFile: true, live: false })])).toEqual({ files: [page.fileId], places: [] })
  })
  it('are drawn after all when the answer ends with no file to hold them', () => {
    expect(drawn([file('m', 1), file('m', 2)], [call('m', 2, { forFile: true, live: false })])).toEqual({ files: ['f_m1', 'f_m2'], places: ['m.1 f_m1', 'm.2 f_m2'] })
  })
  it('a call that says nothing is drawn as before, with a file beside it or not', () => {
    const [files, calls] = [[file('a', 1), page], [call('a', 2)]]
    expect(inlineOf(files, calls)).toEqual({ files, calls })
  })
})

test('readyWords counts only while some are there and others still come', () => {
  const words = (files: TurnFile[], c: AnswerCall) => readyWords(placesOf(files, [c]))
  expect(words([], call('a', 4))).toBeNull()
  expect(words([file('a', 2), file('a', 4)], call('a', 4))).toBe('2 of 4 ready')
  expect(words([file('a', 2)], call('a', 2, { notMade: [{ n: 1, name: 'a-1', why: 'late' }] }))).toBeNull()
})

test('every reason has its words, and Retry changes what the model refused', () => {
  for (const why of IMAGE_NOT_MADE) if (why !== 'stopped') expect(NOT_MADE_TEXT[why]).toMatch(/^[A-Z][^.]+$/)
  expect(retryWords('mug-7c1e40-3', 'late')).toBe('Try the image "mug-7c1e40-3" again.')
  expect(retryWords('mug-7c1e40-3', 'policy')).toBe('Try the image "mug-7c1e40-3" again with a different description.')
  expect(retryWords('mug-7c1e40-3', 'setup')).toBeNull()
})

test.each([[1024, 1024, '1:1'], [896, 1120, '4:5'], [1344, 768, '16:9'], [768, 1344, '9:16'], [1536, 672, '21:9'], [1000, 370, '1000 x 370']])('%i by %i is %s', (w, h, words) => {
  expect(shapeWords(w, h)).toBe(words)
})
