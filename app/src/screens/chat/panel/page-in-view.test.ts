import { expect, test } from 'vitest'
import { pageInView } from './page-in-view'

/** `count` pages of `height` px, a view of `clientHeight` scrolled to `scrollTop`. */
const at = (scrollTop: number, { count, height, clientHeight }: { count: number; height: number; clientHeight: number }) =>
  pageInView(Array.from({ length: count }, (_, i) => i * height - scrollTop), { scrollTop, clientHeight, scrollHeight: Math.max(clientHeight, count * height) })

test('a page counts as the one in view once its top passes the top third', () => {
  const pdf = { count: 3, height: 900, clientHeight: 600 }
  expect(at(0, pdf)).toBe(1)
  expect(at(600, pdf)).toBe(1)
  expect(at(750, pdf)).toBe(2)
  expect(at(2100, pdf)).toBe(3)
})

test('slides that share a screen: the first at the start, the last at the end, and the first when nothing scrolls', () => {
  const deck = { count: 6, height: 175, clientHeight: 800 }
  expect(at(0, deck)).toBe(1)
  expect(at(250, deck)).toBe(6)
  expect(at(100, deck)).toBe(3)
  expect(at(0, { ...deck, count: 4 })).toBe(1)
})
