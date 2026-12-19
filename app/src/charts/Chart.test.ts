// @vitest-environment jsdom
// The chart drawings (index.tsx and the files it draws with). Ways they could break, written first:
//  - a series draws the wrong number of marks (a null drawn as a zero bar or a joined line instead of a gap);
//  - turning a series off in the legend recolours the others (colour by position, not by name), or leaves its marks;
//  - the tooltip is missing on hover or on keyboard focus, or names the wrong x or value;
//  - the value axis shows a tick like 187.5, or a bar axis starts above 0;
//  - a line over bars gets its own axis or is drawn as a bar;
//  - the entry motion never starts (the marks are drawn at their end from the first frame even with motion on);
//  - a model that doesn't line up draws half a chart instead of failing.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import Chart from '.'
import { checkModel, type ChartModel } from './model'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
beforeEach(() => {
  // jsdom lays nothing out: the chart's box reads as 640 px wide.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 640 })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  if (width) Object.defineProperty(HTMLElement.prototype, 'clientWidth', width)
})

const draw = (model: ChartModel) => act(() => root.render(createElement(Chart, { model })))
const all = (sel: string) => [...host.querySelectorAll(sel)]
const tooltip = () => host.querySelector('[data-chart-tooltip]')?.textContent ?? null
const fire = (el: Element, type: string, init: MouseEventInit = {}) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init })) })
const fmt = (n: number) => `$${n}`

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
const fillOf = (name: string) => [...new Set(all(`[data-chart-bar="${name}"]`).map(b => b.getAttribute('fill')))]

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
})

describe('an area chart', () => {
  test('fills each series down to its baseline behind a reveal, its axis from 0', () => {
    draw(lineModel('area'))
    expect(all('[data-chart-area]')).toHaveLength(2)
    expect(all('[data-chart-line]')).toHaveLength(2)
    expect(host.querySelector('[data-chart-reveal]')).not.toBeNull()
    expect(all('[data-chart-tick]')[0].textContent).toBe('$0')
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

  test('starts each bar flat on the baseline when motion is on', () => {
    draw(barModel())
    for (const bar of all('[data-chart-bar]')) {
      const y = ys(bar.getAttribute('d')!)
      expect(Math.max(...y) - Math.min(...y)).toBe(0)
    }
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

  test('lays bars sideways with the categories down the left', () => {
    draw(barModel({ horizontal: true }))
    expect(all('[data-chart-bar]')).toHaveLength(5)
    expect(all('[data-chart-x]').map(l => l.textContent)).toEqual(['Bags', 'Shoes', 'Hats'])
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
})

describe('a model that doesn\'t line up', () => {
  test('throws instead of drawing part of it', () => {
    expect(() => checkModel(barModel({ series: [{ name: 'Web', values: [1, 2], color: 'var(--s1)' }] }))).toThrow(/2 values for 3/)
    expect(() => checkModel(barModel({ horizontal: true, series: [{ name: 'A', values: [1, 2, 3], color: 'var(--s1)' }, { name: 'B', values: [1, 2, 3], color: 'var(--s1)', as: 'line' }] }))).toThrow(/horizontal/)
    expect(() => checkModel({ ...pieModel, series: [{ name: 'A', values: [-1], color: 'var(--s1)' }] })).toThrow(/negative/)
    expect(() => checkModel(barModel({ series: [{ name: 'Web', values: [1, Number.NaN, 3], color: 'var(--s1)' }] }))).toThrow(/finite/)
  })
})
