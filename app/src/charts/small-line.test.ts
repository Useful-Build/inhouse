// @vitest-environment jsdom
// The chart's small form. Ways it could break, written first: what was read and what is still to come look alike without
// colour; the line doesn't end on the run-out day, or a missed day closes up; the note runs off the card or over the line;
// two dates overlap; it takes a focus stop or a control on a card that is dragged; its sentence isn't its name.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import Chart, { type ChartModel } from '.'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const WIDTH = 354, HEIGHT = 50
const SIZES = { clientWidth: WIDTH, clientHeight: HEIGHT }
const real = Object.keys(SIZES).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)!] as const)
beforeAll(() => { for (const [k, size] of Object.entries(SIZES)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => size }) })
afterAll(() => { for (const [k, was] of real) Object.defineProperty(Element.prototype, k, was) })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const draw = (days: string[], left: (number | null)[], note = '20 left today') => {
  const model: ChartModel = { type: 'area', x: { kind: 'date', values: days }, series: [{ name: 'Stock', values: left, color: 'var(--chart-1)' }], format: String }
  act(() => root.render(createElement(Chart, { model, small: { label: 'Stock fell.', note } })))
}
const q = (sel: string) => host.querySelector(sel)!
const num = (el: Element, name: string) => Number(el.getAttribute(name))
const pointsOf = (sel: string) => [...q(sel).getAttribute('d')!.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])] as const)
const dates = () => [...host.querySelectorAll('[data-chart-x]')].map(t => t.textContent)
const WEEK = ['2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16', '2026-11-20']

test('a solid line to the last day read, then a dashed one to an open dot on the day it ends, under one name and no control', () => {
  draw(WEEK, [64, 58, 51, 47, 40, 33, 29, 24, 20, 0])
  expect(q('svg').getAttribute('aria-label')).toBe('Stock fell.')
  expect(host.querySelectorAll('button, [tabindex], [data-chart-hit], [data-chart-grid]')).toHaveLength(0)
  const read = pointsOf('[data-chart-line]'), ahead = pointsOf('[data-chart-ahead]')
  expect([read.length, ahead.length]).toEqual([9, 2])
  expect(q('[data-chart-line]').hasAttribute('stroke-dasharray')).toBe(false)
  expect(q('[data-chart-ahead]').getAttribute('stroke-dasharray')).toBe('5 4')
  expect(ahead[0]).toEqual(read[8])
  expect(ahead[1]![1]).toBe(HEIGHT - 22)
  expect(num(q('[data-chart-end]'), 'cx')).toBeCloseTo(ahead[1]![0])
  // A date's digits are 9px tall: clear of the dot above it, and of what stands under the chart.
  const end = q('[data-chart-end]'), dot = num(end, 'cy') + num(end, 'r') + num(end, 'stroke-width') / 2
  for (const date of host.querySelectorAll('[data-chart-x]')) {
    expect(num(date, 'y') - 9).toBeGreaterThan(dot)
    expect(HEIGHT - num(date, 'y')).toBeGreaterThanOrEqual(7)
  }
  // Four days to go are as wide as four days gone.
  expect(ahead[1]![0] - ahead[0]![0]).toBeCloseTo(read[8]![0] - read[4]![0])
  const note = q('[data-chart-label]')
  expect(note.textContent).toBe('20 left today')
  expect(num(note, 'x')).toBeGreaterThan(read[8]![0])
  expect(num(note, 'y')).toBeLessThan(read[8]![1])
  expect(dates()).toEqual(['Nov 8', 'Nov 16', 'Nov 20'])
})

test('a day nobody read keeps its room, and days over a year\'s end say no year', () => {
  draw(['2026-12-28', '2026-12-30', '2026-12-31', '2027-01-02', '2027-01-08'], [9, 7, 6, 4, 0])
  const [a, b, c] = pointsOf('[data-chart-line]')
  expect(b![0] - a![0]).toBeCloseTo(2 * (c![0] - b![0]))
  expect(dates()).toEqual(['Dec 28', 'Jan 2', 'Jan 8'])
})

test('gone the same day: the note stays on the card and clear of the line, and the dates don\'t run into each other', () => {
  draw([...WEEK.slice(0, 9), '2026-11-16'], [64, 58, 51, 47, 40, 33, 29, 24, 20, 0], '1,200 left today')
  const note = q('[data-chart-label]')
  const x = num(note, 'x')
  expect(x + '1,200 left today'.length * 6.6).toBeLessThanOrEqual(WIDTH)
  const line = pointsOf('[data-chart-line]')
  const under = line.filter((_, i) => i === line.length - 1 || line[i + 1]![0] >= x)
  for (const [, y] of under) expect(num(note, 'y')).toBeLessThan(y)
  expect(dates()).toEqual(['Nov 8', 'Nov 16'])
})

test('a long note stays on the card, clear of the line and inside its room, whatever the stock did', () => {
  const note = '6 on hand today, 60 on the way'
  for (const left of [[64, 58, 51, 47, 40, 33, 29, 24, 6, 0], [6, 6, 6, 6, 6, 6, 6, 6, 6, 0], [1, 9, 2, 64, 64, 3, 64, 2, 6, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]]) {
    for (const end of ['2026-11-16', '2026-11-18', '2027-01-20']) {
      draw([...WEEK.slice(0, 9), end], left, note)
      const text = q('[data-chart-label]'), x = num(text, 'x'), y = num(text, 'y')
      const line = pointsOf('[data-chart-line]')
      expect(x + note.length * 6.6, end).toBeLessThanOrEqual(WIDTH)
      // Its capitals are 9px tall.
      expect(y - 9, `${left} to ${end}`).toBeGreaterThanOrEqual(0)
      for (const [, at] of line.filter((_, i) => i === line.length - 1 || line[i + 1]![0] >= x)) expect(y, `${left} to ${end}`).toBeLessThanOrEqual(at - 5)
    }
  }
})

test('an end far off leaves the days read a third of the width, each as wide as the next', () => {
  draw(['2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16', '2027-01-20'], [21, 18, 15, 12, 0])
  const read = pointsOf('[data-chart-line]').map(p => p[0])
  expect(read[3]! - read[0]!).toBeCloseTo((WIDTH - 38) / 3)
  expect(read[1]! - read[0]!).toBeCloseTo(read[3]! - read[2]!)
  expect(num(q('[data-chart-end]'), 'cx')).toBeCloseTo(WIDTH - 32)
  expect(dates()).toEqual(['Nov 13', 'Nov 16', 'Jan 20'])
})

test('the first date and the dot\'s own never touch, however far off the end is', () => {
  for (let ahead = 1; ahead <= 40; ahead++) {
    const end = new Date(Date.UTC(2026, 10, 16 + ahead)).toISOString().slice(0, 10)
    draw(['2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16', end], [21, 18, 15, 12, 0])
    const [first, next] = [...host.querySelectorAll('[data-chart-x]')]
    const half = (next!.textContent!.length * 6.6) / 2
    expect(num(next!, 'x') - half, `${ahead} days ahead`).toBeGreaterThan(num(first!, 'x') + first!.textContent!.length * 6.6)
  }
})

test('a gap has no small form: it throws, never a line through a day nobody knows', () => {
  const quiet = console.error
  console.error = () => {}
  try { expect(() => draw(WEEK.slice(0, 4), [3, null, 1, 0])).toThrow('no gaps') } finally { console.error = quiet }
})
