// @vitest-environment jsdom
// A finding card's lines. Ways it could break, written first: a short value with a code ("Ridge Compass (P4-0089)") is cut
// though the detail could give it a line; on a full card a value's third line takes the detail's last one, or pushes the
// lead number or the suggestion off the card; a card that empties later keeps the old, tighter clamps.
// jsdom lays nothing out, so the sizes come from a small model of the card: a fixed height the values and the detail share.
import { describe, expect, test } from 'vitest'
import { fitCardLines } from './card-lines'

const LINE = 20
/** `shared`: the lines the card has for its values and its detail together. Each `wants` is the lines the words need. */
function card(shared: number, wants: { value: number; detail: number }) {
  const room = { shared }
  const value = document.createElement('div'), detail = document.createElement('p')
  detail.style.lineHeight = `${LINE}px`
  document.body.append(value, detail)
  const clamp = (el: HTMLElement) => Number(el.style.webkitLineClamp || 3)
  const valueLines = () => Math.min(wants.value, clamp(value))
  const detailLines = () => Math.max(0, Math.min(wants.detail, clamp(detail), room.shared - valueLines()))
  Object.defineProperty(detail, 'clientHeight', { get: () => detailLines() * LINE })
  Object.defineProperty(detail, 'scrollHeight', { get: () => wants.detail * LINE })
  const fit = () => { fitCardLines(detail, [value]); return { value: valueLines(), detail: detailLines(), over: valueLines() + detailLines() > room.shared } }
  return { fit, room }
}

describe('fitCardLines', () => {
  test('a value that needs three lines gets them, and the detail gives up one', () => {
    expect(card(5, { value: 3, detail: 3 }).fit()).toEqual({ value: 3, detail: 2, over: false })
    expect(card(6, { value: 3, detail: 3 }).fit()).toEqual({ value: 3, detail: 3, over: false })
  })
  test('on a full card values keep two lines, so the detail keeps one and nothing runs over', () => {
    expect(card(3, { value: 3, detail: 3 }).fit()).toEqual({ value: 2, detail: 1, over: false })
  })
  test('a card with more room later fits again from the start', () => {
    const c = card(3, { value: 3, detail: 3 })
    c.fit()
    c.room.shared = 5
    expect(c.fit()).toEqual({ value: 3, detail: 2, over: false })
  })
})
