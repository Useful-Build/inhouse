// When the composer that opens (Today, a blank New Task) is open, and its height. Ways it could fail, written first:
//  - it stays open after focus leaves with the field empty (or only spaces) and no card attached, so the page never
//    gets its room back after a click away, Escape or a send;
//  - it closes while words are in the field, a card is attached, a menu is open or files sit over the field;
//  - a blank New Task's box (held open) closes at all;
//  - the box isn't the board's 56px pill, 110px open or 146px with a card chip, or the rows over the field don't add
//    their height on top of the open box;
//  - the placeholder or the open tools label ran under the model picker when its name is longer than the board's "Fast".
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from '../../shared/testing/prop-runs'
import { composerHeight, composerOpen, flexRoom, OPEN_HEIGHT, REST_HEIGHT, type OpenHolds } from './composer-open'

const params = { numRuns: runs('default') }
const holds = fc.record({ held: fc.boolean(), focused: fc.boolean(), draft: fc.string({ unit: fc.constantFrom(' ', '\n', '\t', 'a', 'é') }), about: fc.boolean(), busy: fc.boolean() })
const words = (draft: string) => /\S/.test(draft)

describe('composerOpen', () => {
  test.prop([holds], params)('is open exactly when something holds it: the page, focus, words, a card or something going on', h => {
    expect(composerOpen(h)).toBe(h.held || h.focused || words(h.draft) || h.about || h.busy)
  })

  test.prop([holds], params)('focus leaving closes it only when nothing else holds it', h => {
    const left: OpenHolds = { ...h, focused: false }
    expect(composerOpen(left)).toBe(h.held || words(h.draft) || h.about || h.busy)
  })

  const idle: OpenHolds = { held: false, focused: false, draft: '', about: false, busy: false }
  test.each([
    ['at rest', idle, false],
    ['focused (a click, a Tab or a menu)', { ...idle, focused: true }, true],
    ['focus left with only spaces typed', { ...idle, draft: '  \n ' }, false],
    ['focus left with a question typed', { ...idle, draft: 'Where is order 4821?' }, true],
    ['a card attached, focus gone', { ...idle, about: true }, true],
    ['after a send: the field emptied, the card dropped, focus taken out', { ...idle, draft: '' }, false],
    ['a file dragged over it or a file waiting over the field', { ...idle, busy: true }, true],
    ['a blank New Task, focus elsewhere', { ...idle, held: true }, true],
  ] as const)('%s', (_, h, open) => {
    expect(composerOpen(h)).toBe(open)
  })
})

describe('composerHeight', () => {
  test('the board: a 56px pill, 110px open, 146px open with a card chip (28px and its 10px gap)', () => {
    expect(composerHeight(false, 0)).toBe(56)
    expect(composerHeight(true, 0)).toBe(110)
    expect(composerHeight(true, 38)).toBe(146)
  })

  test.prop([fc.boolean(), fc.integer({ min: 0, max: 400 })], params)('closed is always the pill; open grows by the rows over the field, never below 110', (open, above) => {
    const h = composerHeight(open, above)
    if (!open) expect(h).toBe(REST_HEIGHT)
    else {
      expect(h).toBeGreaterThanOrEqual(OPEN_HEIGHT)
      expect(composerHeight(true, above + 1)).toBeGreaterThanOrEqual(h)
      // A real row (an attached card, a file) is taller than the 2px the open box spares: it adds its whole height.
      if (above >= 2) expect(composerHeight(true, above + 1) - h).toBe(1)
    }
  })
})

describe('flexRoom', () => {
  test.prop([fc.integer({ min: 1, max: 300 })], params)('the field at rest and the open tools stack both end clear of the model, whatever its width', model => {
    const { fieldRest, toolsEnd } = flexRoom(model)
    // The model's left edge: 8px in at rest, 10px open, past Send and Dictate (36px each, 4px apart) and its own width.
    expect(fieldRest).toBe(8 + 36 + 4 + 36 + 4 + model + 2)
    expect(toolsEnd).toBe(10 + 36 + 4 + 36 + 4 + model + 4)
  })

  test('with no model picker, the room ends at Dictate', () => {
    expect(flexRoom(0)).toEqual({ fieldRest: 86, toolsEnd: 90 })
  })
})
