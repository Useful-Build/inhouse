// When the composer that opens (Today, a blank New Task) is open, and its height. Ways it could fail, written first:
//  - it stays open after focus leaves with the field empty (or only spaces) and no card attached, so the page never
//    gets its room back after a click away, Escape or a send;
//  - it closes while words are in the field, a card is attached, a menu is open or files sit over the field;
//  - a quiet hold (a trigger or menu in focus, a menu, dictation or a row over the field) opens a resting pill, or closes
//    a box that was already open;
//  - a blank New Task's box (held open) closes at all;
//  - the box isn't the board's 56px pill, 110px open or 146px with a card chip, or the rows over the field don't add
//    their height on top of the open box, or the open field's extra growth grows it past the 8-line cap;
//  - the placeholder or the open tools label ran under the model picker when its name is longer than the board's "Fast".
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from '../../shared/testing/prop-runs'
import { composerHeight, composerOpen, FIELD_GROWTH_MAX, flexRoom, OPEN_HEIGHT, REST_HEIGHT, type OpenHolds } from './composer-open'

const params = { numRuns: runs('default') }
const holds = fc.record({
  held: fc.boolean(),
  fieldFocused: fc.boolean(),
  draft: fc.string({ unit: fc.constantFrom(' ', '\n', '\t', 'a', 'é') }),
  about: fc.boolean(),
  dragging: fc.boolean(),
  wasOpen: fc.boolean(),
  focused: fc.boolean(),
  busy: fc.boolean(),
})
const words = (draft: string) => /\S/.test(draft)
const openers = (h: OpenHolds) => h.held || h.fieldFocused || words(h.draft) || h.about || h.dragging

describe('composerOpen', () => {
  test.prop([holds], params)('is open exactly when something holds it: the page, focus, words, a card or something going on', h => {
    expect(composerOpen(h)).toBe(openers(h) || (h.wasOpen && (h.focused || h.busy)))
  })

  test.prop([holds], params)('focus leaving closes it only when nothing else holds it', h => {
    const left: OpenHolds = { ...h, fieldFocused: false, focused: false, wasOpen: true }
    expect(composerOpen(left)).toBe(h.held || words(h.draft) || h.about || h.dragging || h.busy)
  })

  test.prop([holds], params)('quiet holds never open a box at rest', h => {
    const resting: OpenHolds = { ...h, held: false, fieldFocused: false, draft: h.draft.replace(/\S/g, ' '), about: false, dragging: false, wasOpen: false }
    expect(composerOpen(resting)).toBe(false)
  })

  test.prop([holds], params)('field focus, words, an attached card, a dragged file and the page hold still open it', h => {
    const resting: OpenHolds = { ...h, held: false, fieldFocused: false, draft: '', about: false, dragging: false, wasOpen: false, focused: false, busy: false }
    expect(composerOpen({ ...resting, fieldFocused: true })).toBe(true)
    expect(composerOpen({ ...resting, draft: 'a' })).toBe(true)
    expect(composerOpen({ ...resting, about: true })).toBe(true)
    expect(composerOpen({ ...resting, dragging: true })).toBe(true)
    expect(composerOpen({ ...resting, held: true })).toBe(true)
  })

  test.prop([holds], params)('with the box open, quiet holds never close it', h => {
    const resting: OpenHolds = { ...h, held: false, fieldFocused: false, draft: ' ', about: false, dragging: false, wasOpen: true }
    expect(composerOpen({ ...resting, focused: h.focused, busy: h.busy })).toBe(h.focused || h.busy)
    if (composerOpen({ ...h, wasOpen: true })) expect(composerOpen({ ...h, wasOpen: true, focused: true, busy: true })).toBe(true)
  })

  const idle: OpenHolds = { held: false, fieldFocused: false, draft: '', about: false, dragging: false, wasOpen: false, focused: false, busy: false }
  test.each([
    ['at rest', idle, false],
    ['focused (a click, a Tab or a menu)', { ...idle, fieldFocused: true }, true],
    ['focus left with only spaces typed', { ...idle, draft: '  \n ' }, false],
    ['focus left with a question typed', { ...idle, draft: 'Where is order 4821?' }, true],
    ['a card attached, focus gone', { ...idle, about: true }, true],
    ['after a send: the field emptied, the card dropped, focus taken out', { ...idle, draft: '' }, false],
    ['a file dragged over it or a file waiting over the field', { ...idle, dragging: true }, true],
    ['a blank New Task, focus elsewhere', { ...idle, held: true }, true],
    ['a trigger or menu item in focus at rest', { ...idle, focused: true }, false],
    ['a menu, dictation or a row over the field at rest', { ...idle, busy: true }, false],
    ['files waiting in the pill at rest', { ...idle, busy: true, wasOpen: false }, false],
    ['focus on a button in the open box', { ...idle, wasOpen: true, focused: true }, true],
    ['a menu or dictation in the open box', { ...idle, wasOpen: true, busy: true }, true],
    ['focus leaving the open box with nothing else going on', { ...idle, wasOpen: true }, false],
    ['focus left the open box with a question typed', { ...idle, wasOpen: true, draft: 'Where is order 4821?' }, true],
    ['focus left the open box with a card still attached', { ...idle, wasOpen: true, about: true }, true],
    ['a menu over a blank New Task, focus elsewhere', { ...idle, held: true, busy: true }, true],
  ] as const)('%s', (_, h, open) => {
    expect(composerOpen(h)).toBe(open)
  })
})

describe('composerHeight', () => {
  test('the board: a 56px pill, 110px open, 146px open with a card chip (28px and its 10px gap)', () => {
    expect(composerHeight(false, 0, 0)).toBe(56)
    expect(composerHeight(true, 0, 0)).toBe(110)
    expect(composerHeight(true, 38, 0)).toBe(146)
  })

  test('the open field grows the box 1:1 up to the 8-line cap and no further', () => {
    expect(composerHeight(true, 0, 10)).toBe(118)
    expect(composerHeight(true, 38, 10)).toBe(156)
    expect(composerHeight(true, 0, FIELD_GROWTH_MAX)).toBe(250)
    expect(composerHeight(true, 0, FIELD_GROWTH_MAX + 100)).toBe(250)
    expect(composerHeight(true, 38, FIELD_GROWTH_MAX + 100)).toBe(288)
    expect(composerHeight(true, 0, -10)).toBe(OPEN_HEIGHT)
    expect(composerHeight(false, 0, 10)).toBe(REST_HEIGHT)
  })

  test.prop([fc.boolean(), fc.integer({ min: 0, max: 400 }), fc.integer({ min: -100, max: 400 })], params)(
    'closed is always the pill; open grows by the rows over the field, never below 110',
    (open, above, rawExtra) => {
      const h = composerHeight(open, above, rawExtra)
      if (!open) expect(h).toBe(REST_HEIGHT)
      else {
        expect(h).toBeGreaterThanOrEqual(OPEN_HEIGHT)
        const extra = Math.min(Math.max(rawExtra, 0), FIELD_GROWTH_MAX)
        expect(composerHeight(true, above + 1, rawExtra)).toBeGreaterThanOrEqual(h)
        expect(composerHeight(true, above, extra + 1)).toBeGreaterThanOrEqual(h)
        // A real row (an attached card, a file) or field growth is taller than the 2px the open box spares: it adds its whole height.
        if (above >= 2) expect(composerHeight(true, above + 1, rawExtra) - h).toBe(1)
        if (extra < FIELD_GROWTH_MAX && above + extra >= 2) expect(composerHeight(true, above, extra + 1) - h).toBe(1)
        // Past the cap the field scrolls instead of growing the box.
        expect(h).toBeLessThanOrEqual(composerHeight(true, above, FIELD_GROWTH_MAX))
        if (rawExtra >= FIELD_GROWTH_MAX) expect(h).toBe(composerHeight(true, above, FIELD_GROWTH_MAX))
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
