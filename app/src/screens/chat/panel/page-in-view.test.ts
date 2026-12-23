import { expect, test } from 'vitest'
import { pageInView } from './page-in-view'

test('the page in view is the last one past the top third, and the last page at the end of the scroll', () => {
  expect(pageInView([0, 900, 1800], 600, 2100)).toBe(1)
  expect(pageInView([-600, 300, 1200], 600, 1500)).toBe(1)
  expect(pageInView([-700, 200, 1100], 600, 1400)).toBe(2)
  // Slides shorter than the view: at the end, the last one sits below the line.
  expect(pageInView([-1600, -1200, -800, -400, 0, 400], 800, 0)).toBe(6)
  // Pulled past its start (a rubber band), it's still on the first page.
  expect(pageInView([250, 1150], 600, 1400)).toBe(1)
})
