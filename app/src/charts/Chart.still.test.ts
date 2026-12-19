// @vitest-environment jsdom
// The charts with reduced motion asked for. Its own file because Motion reads the setting once per page. Ways it could
// break, written first: a bar still starts flat and grows, a slice still sweeps from nothing, a line still draws in, an
// area or funnel stage still waits behind a closed clip, so a person who asked for stillness sees the motion anyway or a
// blank first frame; a resize or a legend toggle still glides the marks to their new place.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, test, vi } from 'vitest'
import Chart from '.'
import type { ChartModel } from './model'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
let cardWidth = 640
let observers: (() => void)[] = []
beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb) } observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion'), media: query,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
  }))
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => cardWidth })
})
afterAll(() => {
  vi.unstubAllGlobals()
  if (width) Object.defineProperty(HTMLElement.prototype, 'clientWidth', width)
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  cardWidth = 640
  observers = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = (model: ChartModel) => act(() => root.render(createElement(Chart, { model })))
const all = (sel: string) => [...host.querySelectorAll(sel)]
const ys = (d: string) => [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map(m => Number(m[2]))
const fmt = (n: number) => String(n)
const resizeTo = (px: number) => { cardWidth = px; act(() => { for (const cb of observers) cb() }) }
/** One of Motion's frames: a tween has barely started in it. */
const frame = () => act(() => new Promise<void>(r => requestAnimationFrame(() => r())))
const attrs = (sel: string, attr: string) => all(sel).map(el => el.getAttribute(attr))
const series = [{ name: 'Web', values: [120, 131, 90], color: 'var(--s1)' }, { name: 'App', values: [80, 82, 79], color: 'var(--s2)' }]
const x = { kind: 'category' as const, values: ['A', 'B', 'C'] }

describe('with reduced motion', () => {
  test('bars render at their full height from the first frame', () => {
    draw({ type: 'bar', x, series, format: fmt })
    const bars = all('[data-chart-bar]')
    expect(bars).toHaveLength(6)
    for (const bar of bars) {
      const y = ys(bar.getAttribute('d')!)
      expect(Math.max(...y) - Math.min(...y)).toBeGreaterThan(10)
    }
  })

  test('lines are drawn whole, with no draw-in', () => {
    draw({ type: 'line', x, series, format: fmt })
    for (const line of all('[data-chart-line]')) {
      expect(line.getAttribute('d')).toMatch(/^M/)
      expect(line.getAttribute('opacity')).toBe('1')
      // Motion draws a path in by its dash: the whole of it is dash from the start.
      expect(line.getAttribute('stroke-dasharray')).toBe('1 1')
    }
  })

  test('an area\'s reveal and a funnel\'s stages are open from the start', () => {
    draw({ type: 'area', x, series, format: fmt })
    // Motion writes the width with its unit ("648px").
    expect(Number.parseFloat(host.querySelector('[data-chart-reveal]')!.getAttribute('width')!)).toBeGreaterThan(500)
    act(() => root.render(createElement(Chart, { model: { type: 'funnel', x: { kind: 'category', values: ['Visitors'] }, series: [{ name: 'In', values: [10], color: 'var(--s1)' }, { name: 'Out', values: [4], color: 'var(--s2)' }], format: fmt } })))
    for (const r of all('[data-chart-reveal]')) expect(Number.parseFloat(r.getAttribute('width')!)).toBeGreaterThan(200)
  })

  test('a resize or a legend toggle puts the marks in their new place with no glide', async () => {
    const bars = { type: 'bar' as const, x, series, format: fmt }
    const funnel: ChartModel = { type: 'funnel', x: { kind: 'category', values: ['Visitors'] }, series: [{ name: 'In', values: [10], color: 'var(--s1)' }, { name: 'Out', values: [4], color: 'var(--s2)' }], format: fmt }
    // What each chart draws when it first appears at 400 px, or with App off: where the marks must land.
    cardWidth = 400
    draw(bars)
    const narrow = attrs('[data-chart-bar]', 'd')
    draw({ ...bars, series: [series[0]] })
    const webOnly = attrs('[data-chart-bar]', 'd')
    draw({ type: 'area', x, series, format: fmt })
    const reveal = attrs('[data-chart-reveal]', 'width')
    draw(funnel)
    const stages = attrs('[data-chart-reveal]', 'width')
    act(() => root.render(null))

    cardWidth = 640
    draw(bars)
    resizeTo(400)
    await frame()
    expect(attrs('[data-chart-bar]', 'd')).toEqual(narrow)
    act(() => (all('[data-chart-legend] button')[1] as HTMLButtonElement).click())
    await frame()
    expect(attrs('[data-chart-bar]', 'd')).toEqual(webOnly)
    act(() => root.render(null))
    for (const [model, want] of [[{ type: 'area', x, series, format: fmt } as ChartModel, reveal], [funnel, stages]] as const) {
      cardWidth = 640
      draw(model)
      resizeTo(400)
      await frame()
      expect(attrs('[data-chart-reveal]', 'width')).toEqual(want)
      act(() => root.render(null))
    }
  })

  test('donut slices are whole from the first frame', () => {
    draw({ type: 'pie', x: { kind: 'category', values: ['Revenue'] }, series: [{ name: 'A', values: [3], color: 'var(--s1)' }, { name: 'B', values: [1], color: 'var(--s2)' }], format: fmt })
    const slices = all('[data-chart-slice]')
    expect(slices).toHaveLength(2)
    for (const s of slices) expect(s.getAttribute('d')).toMatch(/A/)
    // Turning A off gives B the whole ring: its arc is redrawn, not left at its old sweep.
    const before = host.querySelector('[data-chart-slice="B"]')!.getAttribute('d')
    act(() => (all('[data-chart-legend] button')[0] as HTMLButtonElement).click())
    expect(all('[data-chart-slice]')).toHaveLength(1)
    expect(host.querySelector('[data-chart-slice="B"]')!.getAttribute('d')).not.toBe(before)
  })
})
