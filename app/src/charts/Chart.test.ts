// @vitest-environment jsdom
// The chart drawings (index.tsx and the files it draws with). Ways they could break, written first:
//  - a series draws the wrong number of marks (a null drawn as a zero bar or a joined line instead of a gap);
//  - turning a series off in the legend recolours the others (colour by position, not by name), or leaves its marks;
//  - the tooltip is missing on hover or on keyboard focus, or names the wrong x or value;
//  - the value axis shows a tick like 187.5, or a bar axis starts above 0;
//  - a line over bars gets its own axis or is drawn as a bar;
//  - the entry motion never starts (the marks are drawn at their end from the first frame even with motion on), or
//    plays again with its stagger on a resize, a legend toggle or new data, so the marks lag behind their axis;
//  - a model that doesn't line up draws half a chart instead of failing.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import Chart, { ChartTable } from '.'
import { PAD, segmentIntersectsRect } from './geometry'
import { checkModel, type ChartModel } from './model'
import { CHAR_W } from './x'
import type { ChartBlock } from '../../shared/chart-block'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
let cardWidth = 640
let observers: (() => void)[] = []
beforeEach(() => {
  // jsdom lays nothing out: the chart's box reads as `cardWidth` wide, and `resizeTo` plays the observer's part.
  cardWidth = 640
  observers = []
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => cardWidth })
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb) } observe() {} disconnect() {} })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  if (width) Object.defineProperty(HTMLElement.prototype, 'clientWidth', width)
  vi.unstubAllGlobals()
})

const draw = (model: ChartModel) => act(() => root.render(createElement(Chart, { model })))
const all = (sel: string) => [...host.querySelectorAll(sel)]
const tooltip = () => host.querySelector('[data-chart-tooltip]')?.textContent ?? null
const fire = (el: Element, type: string, init: MouseEventInit = {}) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init })) })
const fmt = (n: number) => `$${n}`
const resizeTo = (px: number) => { cardWidth = px; act(() => { for (const cb of observers) cb() }) }
/** Lets Motion run one frame: a snap lands in it, while a replayed entrance is still near its start. */
const frame = () => act(() => new Promise<void>(r => requestAnimationFrame(() => r())))
const num = (el: Element, attr: string) => Number.parseFloat(el.getAttribute(attr)!)
/** Where the plot starts inside the svg (its group's translate). */
const plotLeft = () => Number(/translate\(([\d.]+),/.exec(host.querySelector('svg[role="img"] > g')!.getAttribute('transform')!)![1])

const days = ['2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21']
const lineModel = (type: 'line' | 'area' = 'line'): ChartModel => ({
  type,
  x: { kind: 'date', values: days },
  series: [
    { name: 'Web', values: [120, 131, null, 104, 110], color: 'var(--s1)' },
    { name: 'App', values: [80, 82, 79, 85, 88], color: 'var(--s2)' },
  ],
  format: fmt,
})
const barModel = (o: Partial<ChartModel> = {}): ChartModel => ({
  type: 'bar',
  x: { kind: 'category', values: ['Bags', 'Shoes', 'Hats'] },
  series: [
    { name: 'Web', values: [120, 131, null], color: 'var(--s1)' },
    { name: 'App', values: [80, 82, 79], color: 'var(--s2)' },
  ],
  format: fmt,
  ...o,
})
/** The y coordinates in an upright bar's path ("x,y" pairs). */
const ys = (d: string) => [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map(m => Number(m[2]))
const xsOf = (d: string) => [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map(m => Number(m[1]))
/** Each upright bar is at its end geometry: centred under its value label and reaching up to it. */
const barsAtLabels = () => {
  const bars = all('[data-chart-bar]'), labels = all('[data-chart-label]')
  expect(bars).toHaveLength(labels.length)
  bars.forEach((bar, j) => {
    const d = bar.getAttribute('d')!
    expect((Math.min(...xsOf(d)) + Math.max(...xsOf(d))) / 2).toBeCloseTo(num(labels[j], 'x'), 1)
    expect(Math.min(...ys(d))).toBeCloseTo(num(labels[j], 'y') + 6, 1)
  })
}
const fillOf = (name: string) => [...new Set(all(`[data-chart-bar="${name}"]`).map(b => b.getAttribute('fill')))]
/** The data points of a d3 curve: the M point, then the end point of each C command. */
const curvePoints = (d: string): [number, number][] => {
  const tokens = d.match(/[MC]|-?[\d.]+(?:e[-+]?\d+)?/g) ?? []
  const out: [number, number][] = []
  for (let i = 0; i < tokens.length;) {
    const cmd = tokens[i++]
    if (cmd === 'M') out.push([Number(tokens[i++]), Number(tokens[i++])])
    else if (cmd === 'C') { i += 4; out.push([Number(tokens[i++]), Number(tokens[i++])]) }
  }
  return out
}
/** The box a centred or end-anchored text label's glyphs take, estimated from its font size and CHAR_W. */
const labelBox = (el: Element, anchor: 'end' | 'middle') => {
  const width = Math.ceil((el.textContent ?? '').length * CHAR_W)
  const x = num(el, 'x')
  const y = num(el, 'y') + (el.getAttribute('dy') === '0.8em' ? 0.8 * 12 : 0)
  const left = anchor === 'middle' ? x - width / 2 : x - width
  return { left, right: left + width, top: y - 12, bottom: y }
}
/** Every line path's points in one chart, as [x, y] pairs. */
const linePointSets = () => all('[data-chart-line]').map(l => curvePoints(l.getAttribute('d')!))

describe('a line chart', () => {
  test('draws a line per series, breaks a line at a null and names the series at their ends', () => {
    draw(lineModel())
    const lines = all('[data-chart-line]')
    expect(lines).toHaveLength(2)
    expect(lines[0].getAttribute('stroke')).toBe('var(--s1)')
    // Web's null splits its line in two pieces (two move-tos); App's is one piece.
    expect(lines[0].getAttribute('d')!.match(/M/g)).toHaveLength(2)
    expect(lines[1].getAttribute('d')!.match(/M/g)).toHaveLength(1)
    expect(all('[data-chart-label]').map(l => l.textContent)).toEqual(['Web', 'App'])
    expect(all('[data-chart-x]').map(l => l.textContent)).toContain('Nov 17')
  })

  test('starts each line undrawn when motion is on', () => {
    draw(lineModel())
    for (const line of all('[data-chart-line]')) {
      expect(line.getAttribute('opacity')).toBe('0')
      expect(line.getAttribute('stroke-dasharray')).toBe('0 1')
    }
  })

  test('shows every series at the x under the pointer, and at the last x on keyboard focus', () => {
    draw(lineModel())
    expect(tooltip()).toBeNull()
    // The plot is 640 px less its margins; the pointer at its left edge is the first day.
    fire(host.querySelector('[data-chart-hit]')!, 'pointermove', { clientX: 0 })
    expect(tooltip()).toBe('Tue, Nov 17Web$120App$80')
    expect(host.querySelector('[data-chart-crosshair]')).not.toBeNull()
    fire(host.querySelector('svg')!, 'pointerout', { relatedTarget: document.body })
    expect(tooltip()).toBeNull()
    act(() => (host.querySelector('svg[role="img"]') as SVGElement).focus())
    expect(tooltip()).toBe('Sat, Nov 21Web$110App$88')
    expect(host.querySelector('svg[role="img"]')!.getAttribute('aria-describedby')).toBe(host.querySelector('[data-chart-tooltip]')!.id)
  })

  test('a null shows as no data in the tooltip, never as zero', () => {
    draw(lineModel())
    act(() => (host.querySelector('svg[role="img"]') as SVGElement).focus())
    const hit = host.querySelector('[data-chart-hit]')!
    // Nov 19 sits at the middle of the plot.
    const plot = Number(hit.getAttribute('width'))
    fire(hit, 'pointermove', { clientX: plot / 2 })
    expect(tooltip()).toBe('Thu, Nov 19WebNo dataApp$79')
  })

  test('the legend turns a series off and on, and the other keeps its colour', () => {
    draw(lineModel())
    const [web, app] = all('[data-chart-legend] button')
    expect(web.getAttribute('aria-pressed')).toBe('true')
    act(() => (web as HTMLButtonElement).click())
    expect(web.getAttribute('aria-pressed')).toBe('false')
    const lines = all('[data-chart-line]')
    expect(lines).toHaveLength(1)
    expect(lines[0].getAttribute('stroke')).toBe('var(--s2)')
    // The last series showing stays on.
    act(() => (app as HTMLButtonElement).click())
    expect(all('[data-chart-line]')).toHaveLength(1)
    act(() => (web as HTMLButtonElement).click())
    expect(all('[data-chart-line]').map(l => l.getAttribute('stroke'))).toEqual(['var(--s1)', 'var(--s2)'])
  })

  test('a lone series is labelled with its last value, has no legend and its axis needn\'t start at 0', () => {
    draw({ type: 'line', x: { kind: 'month', values: ['2026-11', '2026-12', '2027-01'] }, series: [{ name: 'Repeat', values: [22, 28, 34], color: 'var(--s1)' }], format: n => `${n}%` })
    expect(host.querySelector('[data-chart-legend]')).toBeNull()
    expect(all('[data-chart-label]').map(l => l.textContent)).toEqual(['34%'])
    const ticks = all('[data-chart-tick]').map(t => t.textContent)
    expect(ticks).not.toContain('0%')
    expect(ticks.length).toBeGreaterThanOrEqual(3)
    expect(all('[data-chart-x]').map(l => l.textContent)).toEqual(['Nov 2026', 'Dec', 'Jan 2027'])
  })

  test('a long series name is cut at its line end instead of squeezing the plot, at card and phone widths', () => {
    const names = [
      { px: 400, name: 'Average order value across every storefront and app, 7-day rolling, in euros (EUR)' },
      { px: 360, name: 'Average order value, 7-day rolling (EUR)' },
    ]
    for (const { px, name } of names) {
      cardWidth = px
      draw({ ...lineModel(), series: [{ ...lineModel().series[0], name }, lineModel().series[1]] })
      expect(num(host.querySelector('[data-chart-hit]')!, 'width')).toBeGreaterThanOrEqual(px * 0.6)
      const label = all('[data-chart-label]')[0]
      expect(label.textContent).toMatch(/…$/)
      // The cut name ends inside the svg: the plot starts `left` in, and the name runs from its x.
      expect(plotLeft() + num(label, 'x') + label.textContent!.length * CHAR_W).toBeLessThanOrEqual(px)
      act(() => root.render(null))
    }
  })

  test('a lone point, which makes no segment, is drawn as a dot', () => {
    draw({ type: 'line', x: { kind: 'date', values: ['2026-11-17'] }, series: [{ name: 'Web', values: [5], color: 'var(--s1)' }], format: fmt })
    expect(all('[data-chart-dot]')).toHaveLength(1)
    draw({ ...lineModel(), series: [{ name: 'Web', values: [1, null, 3, null, 5], color: 'var(--s1)' }] })
    expect(all('[data-chart-dot]')).toHaveLength(3)
    draw(lineModel())
    expect(all('[data-chart-dot]')).toHaveLength(0)
  })

  test('counts get whole ticks, never halves', () => {
    draw({ ...lineModel(), series: [{ name: 'Orders', values: [0, 1, 3, 2, 1], color: 'var(--s1)' }] })
    expect(all('[data-chart-tick]').map(t => t.textContent)).toEqual(['$0', '$1', '$2', '$3'])
  })
})

describe('an area chart', () => {
  test('fills each series down to its baseline behind a reveal, its axis from 0', () => {
    draw(lineModel('area'))
    expect(all('[data-chart-area]')).toHaveLength(2)
    expect(all('[data-chart-line]')).toHaveLength(2)
    expect(host.querySelector('[data-chart-reveal]')).not.toBeNull()
    expect(all('[data-chart-tick]')[0].textContent).toBe('$0')
  })

  test('a resize opens the reveal to the new width at once instead of sweeping it again', async () => {
    draw(lineModel('area'))
    resizeTo(900)
    await frame()
    expect(num(host.querySelector('[data-chart-reveal]')!, 'width')).toBeCloseTo(num(host.querySelector('[data-chart-hit]')!, 'width') + 8, 1)
  })

  test('the lone end value label clears the last line segment instead of sitting on it', () => {
    draw({ type: 'area', x: { kind: 'month', values: ['2026-08', '2026-09', '2026-10', '2026-11'] }, series: [{ name: 'Returning share', values: [21.5, 23.8, 26.1, 29.4], color: 'var(--s1)' }], format: n => `${n}%` })
    const label = all('[data-chart-label]')[0]!
    expect(label.textContent).toBe('29.4%')
    const points = linePointSets()[0]!
    const [a, b] = [points.at(-2)!, points.at(-1)!]
    const box = labelBox(label, 'end')
    expect(segmentIntersectsRect(a[0], a[1], b[0], b[1], box)).toBe(false)
  })
})

describe('a bar chart', () => {
  test('draws a bar per value, none for a null, on an axis from 0 with round ticks', () => {
    draw(barModel())
    expect(all('[data-chart-bar="Web"]')).toHaveLength(2)
    expect(all('[data-chart-bar="App"]')).toHaveLength(3)
    const ticks = all('[data-chart-tick]').map(t => t.textContent)
    expect(ticks[0]).toBe('$0')
    for (const t of ticks) expect(Number(t!.slice(1)) % 1).toBe(0)
    // Few categories: each bar carries its value.
    expect(all('[data-chart-label]').map(l => l.textContent)).toEqual(['$120', '$131', '$80', '$82', '$79'])
  })

  test('a bar at the top keeps its value label inside the svg, clear of the focus ring', () => {
    draw(barModel({ x: { kind: 'category', values: ['Mugs', 'Totes', 'Caps', 'Socks'] }, series: [{ name: 'Units', values: [40, 30, 20, 10], color: 'var(--s1)' }], format: n => String(n) }))
    const label = all('[data-chart-label]').find(l => l.textContent === '40')!
    // The label's 12px box ends at its baseline; the plot group starts PAD.top below the svg's top, where the 2px ring draws outside it.
    expect(PAD.top + num(label, 'y') - 12).toBeGreaterThanOrEqual(2)
  })

  test('starts each bar flat on the baseline when motion is on', () => {
    draw(barModel())
    for (const bar of all('[data-chart-bar]')) {
      const y = ys(bar.getAttribute('d')!)
      expect(Math.max(...y) - Math.min(...y)).toBe(0)
    }
  })

  test('the entrance plays once: a resize, a legend toggle or new data moves the bars at once', async () => {
    draw(barModel())
    resizeTo(400)
    await frame()
    barsAtLabels()
    act(() => (all('[data-chart-legend] button')[1] as HTMLButtonElement).click())
    await frame()
    barsAtLabels()
    draw(barModel({ series: [{ name: 'Web', values: [60, 200, 30], color: 'var(--s1)' }, barModel().series[1]] }))
    await frame()
    barsAtLabels()
  })

  test('takes 187.5 onto an axis of 0, 50, 100, 150 and 200', () => {
    draw(barModel({ series: [{ name: 'Orders', values: [187.5, 40, 12], color: 'var(--s1)' }] }))
    expect(all('[data-chart-tick]').map(t => t.textContent)).toEqual(['$0', '$50', '$100', '$150', '$200'])
  })

  test('the legend hides a series\' bars and keeps the other\'s colour', () => {
    draw(barModel())
    const app = all('[data-chart-legend] button')[1] as HTMLButtonElement
    act(() => app.click())
    expect(all('[data-chart-bar="App"]')).toHaveLength(0)
    expect(fillOf('Web')).toEqual(['var(--s1)'])
    act(() => app.click())
    expect(fillOf('App')).toEqual(['var(--s2)'])
  })

  test('the hovered category\'s tooltip has every series, and keyboard focus shows the last one', () => {
    draw(barModel())
    fire(host.querySelector('[data-chart-hit="1"]')!, 'pointerover')
    expect(tooltip()).toBe('ShoesWeb$131App$82')
    expect(host.querySelector('[data-chart-column]')).not.toBeNull()
    fire(host.querySelector('[data-chart-hit="1"]')!, 'pointerout', { relatedTarget: document.body })
    expect(tooltip()).toBeNull()
    act(() => (host.querySelector('svg[role="img"]') as SVGElement).focus())
    expect(tooltip()).toBe('HatsWebNo dataApp$79')
  })

  test('stacks bars into one column per category, the total labelled on top', () => {
    draw(barModel({ stacked: true }))
    const web = all('[data-chart-bar="Web"]').map(b => b.getAttribute('d'))
    const app = all('[data-chart-bar="App"]').map(b => b.getAttribute('d'))
    expect(web).toHaveLength(2)
    expect(app).toHaveLength(3)
    expect(all('[data-chart-label]').map(l => l.textContent)).toEqual(['$200', '$213', '$79'])
  })

  test('draws a line series over the bars on the same axis, not as bars', () => {
    draw(barModel({ series: [...barModel().series, { name: 'Average', values: [100, 106, 79], color: 'var(--s4)', as: 'line' }] }))
    expect(all('[data-chart-bar="Average"]')).toHaveLength(0)
    expect(all('[data-chart-line]')).toHaveLength(1)
    expect(all('svg[role="img"]')).toHaveLength(1)
    expect(all('[data-chart-legend] button').map(b => b.textContent)).toEqual(['Web', 'App', 'Average'])
    fire(host.querySelector('[data-chart-hit="0"]')!, 'pointerover')
    expect(tooltip()).toBe('BagsWeb$120App$80Average$100')
  })

  test('lifts a stacked total label clear of a line point that would run through it', () => {
    draw({
      type: 'bar', stacked: true,
      x: { kind: 'category', values: ['Nov 2', 'Nov 9', 'Nov 16', 'Nov 23', 'Nov 30', 'Dec 7'] },
      series: [
        { name: 'Web', values: [820, 860, 910, 980, 790, 760], color: 'var(--s1)' },
        { name: 'App', values: [410, 430, 450, 470, 390, 380], color: 'var(--s2)' },
        { name: '3-week average', values: [1190, 1243, 1293, 1370, 1300, 1227], color: 'var(--s3)', as: 'line' },
      ],
      format: n => `$${n}`,
    })
    const points = linePointSets()[0]!
    const labels = all('[data-chart-label]')
    expect(labels.map(l => l.textContent)).toEqual(['$1230', '$1290', '$1360', '$1450', '$1180', '$1140'])
    for (const label of labels) {
      const box = labelBox(label, 'middle')
      for (const [x, y] of points) {
        const inside = x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
        expect(inside, `${label.textContent} box contains line point ${x},${y}`).toBe(false)
      }
    }
  })

  test('lays bars sideways with the categories down the left', () => {
    draw(barModel({ horizontal: true }))
    expect(all('[data-chart-bar]')).toHaveLength(5)
    expect(all('[data-chart-x]').map(l => l.textContent)).toEqual(['Bags', 'Shoes', 'Hats'])
  })

  test('a negative sideways bar\'s value keeps clear of its category name', () => {
    for (const px of [640, 320]) {
      cardWidth = px
      draw(barModel({ horizontal: true, x: { kind: 'category', values: ['Trail Shell jacket', 'Summit beanie'] }, series: [{ name: 'Change', values: [120, -98], color: 'var(--s1)' }] }))
      const value = all('[data-chart-label]').find(l => l.textContent === '$-98')!
      const name = all('[data-chart-x]')[1]!
      expect(num(value, 'x') - value.textContent!.length * CHAR_W).toBeGreaterThanOrEqual(num(name, 'x'))
      // The name still starts inside the svg.
      expect(plotLeft() + num(name, 'x') - name.textContent!.length * CHAR_W).toBeGreaterThanOrEqual(0)
      act(() => root.render(null))
    }
  })

  test('a stack of negative parts is rounded and totalled at its far end', async () => {
    draw(barModel({ stacked: true, x: { kind: 'category', values: ['Nov'] }, series: [{ name: 'Web', values: [-50], color: 'var(--s1)' }, { name: 'App', values: [-30], color: 'var(--s2)' }] }))
    resizeTo(600)
    await frame()
    const path = (name: string) => host.querySelector(`[data-chart-bar="${name}"]`)!.getAttribute('d')!
    const [web, app] = [path('Web'), path('App')]
    const label = all('[data-chart-label]')[0]!
    expect(label.textContent).toBe('$-80')
    expect(num(label, 'y')).toBeGreaterThanOrEqual(Math.max(...ys(app)))
    // A path runs from its square base to its rounded data end: Web from 0, App from Web's end to -80.
    const from = (d: string) => ys(d)[0]!
    expect(from(web)).toBe(Math.min(...ys(web)))
    expect(from(app)).toBe(Math.min(...ys(app)))
    // A square corner puts the curve's three points on one spot; App's spread out.
    const corner = (d: string) => new Set(ys(d).slice(1, 4).map(y => y.toFixed(2))).size
    expect(corner(web)).toBe(1)
    expect(corner(app)).toBeGreaterThan(1)
  })

  test('a long sideways ranking keeps every other label it can fit, each inside the svg, on a narrow card', () => {
    cardWidth = 320
    const products = Array.from({ length: 30 }, (_, i) => `Organic cotton crew-neck tee ${i + 1}`)
    draw(barModel({ horizontal: true, x: { kind: 'category', values: products }, series: [{ name: 'Revenue', values: products.map((_, i) => 3000 - i * 90), color: 'var(--s1)' }] }))
    const labels = all('[data-chart-x]')
    // 222 px of plot down 30 rows: one label in two, each row 14 px or more from the next.
    expect(labels).toHaveLength(15)
    expect(labels[0].textContent).toMatch(/^Organic/)
    labels.slice(1).forEach((l, j) => expect(num(l, 'y') - num(labels[j], 'y')).toBeGreaterThanOrEqual(14))
    // Each label ends 8 px left of the plot and starts inside the svg.
    for (const l of labels) expect(l.textContent!.length * CHAR_W).toBeLessThanOrEqual(plotLeft() - 8)
    expect(labels.some(l => l.textContent!.endsWith('…'))).toBe(true)
  })

  test('days in two years say their year on the axis and in the tooltip; days in one don\'t', () => {
    const series = [{ name: 'Orders', values: [120, 131], color: 'var(--s1)' }]
    draw(barModel({ x: { kind: 'date', values: ['2025-11-28', '2026-11-27'] }, series }))
    expect(all('[data-chart-x]').map(l => l.textContent)).toEqual(['Nov 28, 2025', 'Nov 27, 2026'])
    const title = (i: number) => { fire(host.querySelector(`[data-chart-hit="${i}"]`)!, 'pointerover'); return tooltip() }
    expect(title(0)).toBe('Fri, Nov 28, 2025Orders$120')
    expect(title(1)).toBe('Fri, Nov 27, 2026Orders$131')
    draw(barModel({ x: { kind: 'date', values: ['2026-11-26', '2026-11-27'] }, series }))
    expect(all('[data-chart-x]').map(l => l.textContent)).toEqual(['Nov 26', 'Nov 27'])
    expect(title(1)).toBe('Fri, Nov 27Orders$131')
  })

  test('counts get whole ticks, never halves', () => {
    draw(barModel({ series: [{ name: 'Orders', values: [1, 3, 2], color: 'var(--s1)' }] }))
    expect(all('[data-chart-tick]').map(t => t.textContent)).toEqual(['$0', '$1', '$2', '$3'])
  })

  test('past 400 bars they\'re drawn whole from the first frame, with no tween per bar', () => {
    const cats = Array.from({ length: 60 }, (_, i) => `C${i}`)
    draw(barModel({ x: { kind: 'category', values: cats }, series: Array.from({ length: 8 }, (_, k) => ({ name: `S${k}`, values: cats.map((_, i) => 10 + i + k), color: `var(--s${k + 1})` })) }))
    const bars = all('[data-chart-bar]')
    expect(bars).toHaveLength(480)
    for (const bar of bars) {
      const y = ys(bar.getAttribute('d')!)
      expect(Math.max(...y) - Math.min(...y)).toBeGreaterThan(0)
    }
  })
})

const pieModel: ChartModel = {
  type: 'pie',
  x: { kind: 'category', values: ['Revenue'] },
  series: [
    { name: 'Accessories', values: [48], color: 'var(--s1)' },
    { name: 'Bags', values: [39], color: 'var(--s2)' },
    { name: 'Other', values: [13], color: 'var(--s3)' },
  ],
  format: fmt,
}

describe('a pie chart', () => {
  test('draws a donut slice per series with the total in the middle and a list beside it', () => {
    draw(pieModel)
    expect(all('[data-chart-slice]').map(s => s.getAttribute('fill'))).toEqual(['var(--s1)', 'var(--s2)', 'var(--s3)'])
    expect(host.querySelector('[data-chart-total]')!.textContent).toBe('$100')
    expect(all('[data-chart-legend] button').map(b => b.textContent)).toEqual(['Accessories$4848%', 'Bags$3939%', 'Other$1313%'])
  })

  test('a slice shows its value and share on hover and on focus', () => {
    draw(pieModel)
    const bags = host.querySelector('[data-chart-slice="Bags"]')!
    fire(bags, 'pointerover')
    expect(tooltip()).toBe('Bags$3939%')
    fire(bags, 'pointerout', { relatedTarget: document.body })
    expect(tooltip()).toBeNull()
    act(() => (host.querySelector('[data-chart-slice="Other"]') as SVGElement).focus())
    expect(tooltip()).toBe('Other$1313%')
  })

  test('the list turns a slice off, the total and shares follow, and the colours stay', () => {
    draw(pieModel)
    act(() => (all('[data-chart-legend] button')[0] as HTMLButtonElement).click())
    expect(all('[data-chart-slice]').map(s => s.getAttribute('fill'))).toEqual(['var(--s2)', 'var(--s3)'])
    expect(host.querySelector('[data-chart-total]')!.textContent).toBe('$52')
    expect(all('[data-chart-legend] button')[1].textContent).toBe('Bags$3975%')
  })
})

describe('a pie chart\'s shares', () => {
  test('a slice with no value says so, with no share and no zero', () => {
    draw({ ...pieModel, series: [{ ...pieModel.series[0], values: [null] }, ...pieModel.series.slice(1)] })
    expect(all('[data-chart-legend] button').map(b => b.textContent)).toEqual(['AccessoriesNo data', 'Bags$39', 'Other$13'])
    expect(host.querySelector('[data-chart-total]')!.textContent).toBe('No data')
    expect(host.querySelector('svg')!.getAttribute('aria-label')).toBe('Pie chart of Revenue, total No data')
    expect(all('[data-chart-slice]').map(s => s.getAttribute('aria-label'))).toEqual(['Accessories: No data', 'Bags: $39', 'Other: $13'])
    fire(host.querySelector('[data-chart-slice="Bags"]')!, 'pointerover')
    expect(tooltip()).toBe('Bags$39')
    const slice = host.querySelector('[data-chart-slice="Accessories"]')!
    fire(slice, 'pointerover')
    expect(tooltip()).toBe('AccessoriesNo data')
    // Turned off, the blank slice is out of the sum, which is whole again.
    act(() => (all('[data-chart-legend] button')[0] as HTMLButtonElement).click())
    expect(host.querySelector('[data-chart-total]')!.textContent).toBe('$52')
    expect(all('[data-chart-legend] button').map(b => b.textContent)).toEqual(['AccessoriesNo data', 'Bags$3975%', 'Other$1325%'])
  })

  test('with no value at all, the total says no data rather than zero', () => {
    draw({ ...pieModel, series: pieModel.series.map(s => ({ ...s, values: [null] })) })
    expect(host.querySelector('[data-chart-total]')!.textContent).toBe('No data')
    expect(host.querySelector('svg')!.getAttribute('aria-label')).toBe('Pie chart of Revenue, no data')
  })

  test('a small slice keeps a decimal, and one too small for that still isn\'t zero', () => {
    draw({ ...pieModel, series: [{ ...pieModel.series[0], values: [99_698] }, { ...pieModel.series[1], values: [300] }, { ...pieModel.series[2], values: [2] }] })
    expect(all('[data-chart-legend] button').map(b => b.textContent)).toEqual(['Accessories$99698100%', 'Bags$3000.3%', 'Other$2<0.1%'])
  })
})

const funnelModel = (values: (number | null)[]): ChartModel => ({
  type: 'funnel',
  x: { kind: 'category', values: ['Visitors'] },
  series: values.map((v, i) => ({ name: `Stage ${i + 1}`, values: [v], color: `var(--s${i + 1})` })),
  format: fmt,
})

describe('a funnel\'s shares', () => {
  const stage = (n: number) => host.querySelector(`[data-chart-stage="Stage ${n}"]`)!
  const tipOf = (n: number) => { fire(stage(n), 'pointerover'); return tooltip() }

  test('leaves a share out when its stage or the stage it\'s measured against has no value', () => {
    draw(funnelModel([null, 400, 100]))
    expect(all('[data-chart-stage]').map(s => s.textContent)).toEqual(['No dataStage 1', '$400Stage 2', '$100Stage 3'])
    expect(all('[data-chart-stage]').map(s => s.getAttribute('aria-label'))).toEqual(['Stage 1: No data', 'Stage 2: $400', 'Stage 3: $100'])
    expect(tipOf(2)).toBe('Stage 2Visitors$400')
    draw(funnelModel([1000, null, 100]))
    expect(all('[data-chart-stage]').map(s => s.textContent)).toEqual(['$1000100%Stage 1', 'No dataStage 2', '$10010%Stage 3'])
    expect(tipOf(2)).toBe('Stage 2VisitorsNo data')
    expect(tipOf(3)).toBe('Stage 3Visitors$100Of the first stage10%')
  })

  test('a low share keeps a decimal instead of reading zero', () => {
    draw(funnelModel([50_000, 2100, 700, 210]))
    expect(stage(4).textContent).toBe('$2100.4%Stage 4')
    expect(stage(4).getAttribute('aria-label')).toBe('Stage 4: $210, 0.4% of the first stage')
    expect(tipOf(4)).toBe('Stage 4Visitors$210Of the first stage0.4%Of the stage before30%')
    act(() => root.render(null))
    draw(funnelModel([1_000_000, 100, 0]))
    expect(stage(2).textContent).toContain('<0.1%')
    expect(stage(3).textContent).toContain('0%Stage 3')
  })
})

describe('a funnel', () => {
  test('draws a stage per series, labelled with its value and share of the first', () => {
    draw({
      type: 'funnel',
      x: { kind: 'category', values: ['Visitors'] },
      series: [{ name: 'Visited', values: [1000], color: 'var(--s1)' }, { name: 'Added to cart', values: [400], color: 'var(--s2)' }, { name: 'Bought', values: [100], color: 'var(--s3)' }],
      format: fmt,
    })
    expect(all('[data-chart-stage]')).toHaveLength(3)
    expect(all('[data-chart-label]').map(l => l.textContent)).toEqual(['$1000', '$400', '$100'])
    fire(host.querySelector('[data-chart-stage="Bought"]')!, 'pointerover')
    expect(tooltip()).toBe('BoughtVisitors$100Of the first stage10%Of the stage before25%')
    expect(host.querySelector('[data-chart-legend]')).toBeNull()
  })

  test('never cuts a number: a value too wide for its stage is left to the tooltip, while a name is cut', () => {
    cardWidth = 360
    const steps = ['Visited the store', 'Viewed a product', 'Added to cart', 'Started checkout', 'Paid', 'Came back']
    draw({ type: 'funnel', x: { kind: 'category', values: ['Visitors'] }, series: steps.map((name, i) => ({ name, values: [i < 3 ? 12_345_678 - i * 1_000_000 : 40 - i], color: `var(--s${i + 1})` })), format: fmt })
    // Six stages of 57 px: "$12345678" can't fit, "$37" can.
    expect(all('[data-chart-label]').map(l => l.textContent)).toEqual(['$37', '$36', '$35'])
    expect(host.textContent).toMatch(/Visited…|Visit…/)
    fire(host.querySelector('[data-chart-stage="Visited the store"]')!, 'pointerover')
    expect(tooltip()).toContain('$12345678')
  })

  test('a resize opens each stage to its new width at once', async () => {
    draw({ type: 'funnel', x: { kind: 'category', values: ['Visitors'] }, series: [{ name: 'In', values: [10], color: 'var(--s1)' }, { name: 'Out', values: [4], color: 'var(--s2)' }], format: fmt })
    resizeTo(900)
    await frame()
    const stages = all('[data-chart-stage] > rect')
    all('[data-chart-reveal]').forEach((r, i) => expect(num(r, 'width')).toBeCloseTo(num(stages[i], 'width'), 1))
  })

  test('draws each stage as one solid shape with one crisp edge', () => {
    draw({ type: 'funnel', x: { kind: 'category', values: ['Visitors'] }, series: [{ name: 'In', values: [10], color: 'var(--s1)' }, { name: 'Out', values: [4], color: 'var(--s2)' }], format: fmt })
    for (const stage of all('[data-chart-stage]')) {
      const shapes = stage.querySelectorAll('path')
      expect(shapes).toHaveLength(1)
      expect(shapes[0]!.getAttribute('fill')).toMatch(/^var\(--s\d\)$/)
      expect(shapes[0]!.getAttribute('fill-opacity')).toBeNull()
    }
  })
})

describe('the chart table', () => {
  test('draws the first 100 rows and reveals the rest on request', () => {
    const block: ChartBlock = {
      type: 'bar', stacked: false, horizontal: false, palette: 'brand', colors: {}, lineSeries: [],
      xKind: 'category', xColumn: 'row', columns: ['Orders'],
      rows: Array.from({ length: 1000 }, (_, i) => ({ x: `r${i}`, values: [i] })),
    }
    act(() => root.render(createElement(ChartTable, { block, label: 'Orders, table' })))
    const rows = () => all('tbody tr')
    expect(rows()).toHaveLength(100)
    const more = [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all 1,000 rows')
    expect(more).toBeDefined()
    fire(more!, 'click')
    expect(rows()).toHaveLength(1000)
    expect(host.querySelector('tfoot')).toBeNull()
  })
})

describe('the chart table\'s days', () => {
  const heads = (days: string[]) => {
    const block: ChartBlock = {
      type: 'bar', stacked: false, horizontal: false, palette: 'brand', colors: {}, lineSeries: [],
      xKind: 'date', xColumn: 'day', columns: ['Orders'], rows: days.map((x, i) => ({ x, values: [i] })),
    }
    act(() => root.render(createElement(ChartTable, { block, label: 'Orders, table' })))
    return all('tbody th').map(th => th.textContent)
  }
  test('say their year when they fall in two', () => {
    expect(heads(['2025-11-28', '2026-11-27'])).toEqual(['Fri, Nov 28, 2025', 'Fri, Nov 27, 2026'])
    expect(heads(['2026-11-26', '2026-11-27'])).toEqual(['Thu, Nov 26', 'Fri, Nov 27'])
  })
})

describe('a crowded legend', () => {
  test('keeps one row with +N more, and its button scrolls the row to the entries that did not fit', () => {
    const names = [
      'Average order value across every storefront and app',
      'Organic cotton crew-neck tee, all sizes and colours',
      'Insulated steel bottle, 750 ml, every finish',
      'Trail Shell jacket, every colour and every size',
      'Ridge fleece pullover, unisex, all sizes',
      'Summit beanie, one size, three colours',
      'Camp mug, enamel, 350 ml, set of two',
      'Cairn daypack, 22 litres, forest green',
    ]
    draw({ type: 'line', x: { kind: 'category', values: ['W1', 'W2', 'W3', 'W4'] }, series: names.map((name, i) => ({ name, values: [10 + i, 12 + i, 11 + i, 14 + i], color: `var(--s${(i % 8) + 1})` })), format: fmt })
    const legend = host.querySelector('[data-chart-legend]')!
    expect(legend.className).toContain('flex-nowrap')
    expect(legend.className).toContain('h-7')
    const buttons = [...legend.querySelectorAll('button')]
    const seriesButtons = buttons.filter(b => b.hasAttribute('aria-pressed'))
    expect(seriesButtons).toHaveLength(names.length)
    const more = buttons.at(-1)!
    expect(more.textContent).toMatch(/^\+\d+ more$/)
    const hiddenCount = Number(/\d+/.exec(more.textContent!)![0])
    expect(hiddenCount).toBeGreaterThan(0)
    expect(hiddenCount).toBeLessThan(names.length)
    act(() => more.click())
    expect(more.textContent).toBe('Show first')
    act(() => more.click())
    expect(more.textContent).toMatch(/^\+\d+ more$/)
    const first = seriesButtons[0] as HTMLButtonElement
    act(() => first.click())
    expect(first.getAttribute('aria-pressed')).toBe('false')
  })
})

describe('a model that doesn\'t line up', () => {
  test('throws instead of drawing part of it', () => {
    expect(() => checkModel(barModel({ series: [{ name: 'Web', values: [1, 2], color: 'var(--s1)' }] }))).toThrow(/2 values for 3/)
    expect(() => checkModel(barModel({ horizontal: true, series: [{ name: 'A', values: [1, 2, 3], color: 'var(--s1)' }, { name: 'B', values: [1, 2, 3], color: 'var(--s1)', as: 'line' }] }))).toThrow(/horizontal/)
    expect(() => checkModel({ ...pieModel, series: [{ name: 'A', values: [-1], color: 'var(--s1)' }] })).toThrow(/negative/)
    expect(() => checkModel(barModel({ series: [{ name: 'Web', values: [1, Number.NaN, 3], color: 'var(--s1)' }] }))).toThrow(/finite/)
  })
})

describe('the keyboard', () => {
  const key = (name: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
    act(() => { document.activeElement!.dispatchEvent(e) })
    return e
  }
  const said = () => host.querySelector('[aria-live="polite"]')!.textContent
  const focus = (sel: string) => act(() => (host.querySelector(sel) as SVGElement).focus())
  /** What Tab reaches inside the drawing's svg, itself included. */
  const stops = () => all('svg[tabindex="0"], svg [tabindex="0"]')
  const funnel = () => funnelModel([1000, 400, 100])

  test.each([
    ['line', lineModel(), 'Fri, Nov 20: Web $104, App $85', 'Tue, Nov 17: Web $120, App $80', 'Sat, Nov 21: Web $110, App $88'],
    ['area', lineModel('area'), 'Fri, Nov 20: Web $104, App $85', 'Tue, Nov 17: Web $120, App $80', 'Sat, Nov 21: Web $110, App $88'],
    ['bar', barModel(), 'Shoes: Web $131, App $82', 'Bags: Web $120, App $80', 'Hats: Web No data, App $79'],
    ['sideways bar', barModel({ horizontal: true }), 'Shoes: Web $131, App $82', 'Bags: Web $120, App $80', 'Hats: Web No data, App $79'],
  ])('moves along a %s chart with the tooltip following, and says the point', (_, model, before, first, last) => {
    draw(model)
    focus('svg[role="img"]')
    // Focus alone says nothing here: the plot's own name and description are being read.
    expect(said()).toBe('')
    key('ArrowLeft')
    expect(said()).toBe(before)
    expect(tooltip()).toContain(before.split(':')[0])
    key('ArrowRight')
    expect(said()).toBe(last)
    expect(key('Home').defaultPrevented).toBe(true)
    expect(said()).toBe(first)
    // The ends don't wrap.
    key('ArrowLeft')
    expect(said()).toBe(first)
    key('ArrowRight')
    expect(said()).not.toBe(first)
    key('End')
    expect(said()).toBe(last)
    expect(tooltip()).toContain(last.split(':')[0])
    // One Tab stop, so Tab (the browser's, untouched) leaves in one press; Escape and Back stay the page's.
    expect(stops()).toHaveLength(1)
    for (const e of [key('Tab'), key('Escape'), key('ArrowLeft', { altKey: true })]) expect(e.defaultPrevented).toBe(false)
    expect(said()).toBe(last)
  })

  test.each([
    ['pie', pieModel, '[data-chart-slice]', ['Accessories: $48, 48%', 'Bags: $39, 39%', 'Other: $13, 13%']],
    ['funnel', funnel(), '[data-chart-stage]', ['Stage 1: $1000, 100% of the first stage', 'Stage 2: $400, 40% of the first stage', 'Stage 3: $100, 10% of the first stage']],
  ])('moves between a %s chart\'s marks on one Tab stop, and says each', (_, model, sel, words) => {
    draw(model)
    const marks = all(sel) as SVGElement[]
    const tabStops = () => marks.map(m => m.getAttribute('tabindex'))
    expect(tabStops()).toEqual(['0', '-1', '-1'])
    act(() => marks[0].focus())
    const at = (i: number) => {
      expect(document.activeElement).toBe(marks[i])
      expect(said()).toBe(words[i])
      expect(tooltip()).toContain(words[i].split(':')[0])
    }
    key('ArrowRight')
    at(1)
    key('End')
    at(2)
    key('ArrowRight')
    at(2)
    key('ArrowLeft')
    at(1)
    // Tab comes back to where the person was, and there's still only the one stop.
    expect(tabStops()).toEqual(['-1', '0', '-1'])
    expect(stops()).toHaveLength(1)
    expect(key('Tab').defaultPrevented).toBe(false)
    key('Home')
    at(0)
    act(() => marks[0].blur())
    expect(said()).toBe('')
  })

  test.each([
    ['line', lineModel(), 'svg[role="img"]'],
    ['pie', pieModel, '[data-chart-slice]'],
  ])('keeps the keys a %s chart handles from the page\'s own shortcuts, and lets the rest through', (_, model, sel) => {
    draw(model)
    focus(sel)
    const heard: string[] = []
    const listen = (e: KeyboardEvent) => { heard.push(e.key) }
    window.addEventListener('keydown', listen)
    for (const name of ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape']) key(name)
    key('ArrowLeft', { altKey: true })
    window.removeEventListener('keydown', listen)
    expect(heard).toEqual(['Escape', 'ArrowLeft'])
  })

  test('a slice turned off hands the Tab stop to the first one showing', () => {
    draw(pieModel)
    focus('[data-chart-slice="Accessories"]')
    act(() => (all('[data-chart-legend] button')[0] as HTMLButtonElement).click())
    expect(all('[data-chart-slice]').map(s => s.getAttribute('tabindex'))).toEqual(['0', '-1'])
  })
})
