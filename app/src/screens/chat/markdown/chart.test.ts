// @vitest-environment jsdom
// The chart card in an answer, through the real renderer. Ways it could break, written first:
//  - a chart fence (or its type word as the fence word) stays a code block, or a lookalike turns into a chart;
//  - a still-open fence draws half a chart, flashes an error, or holds a box of another height than the drawn card's;
//  - a block the reader refuses, or a drawing that throws, breaks the answer instead of showing the failed card;
//  - the table drops a row, misnames a column or formats a value unlike the chart;
//  - Copy CSV copies something other than the block's data, or a label that runs as a spreadsheet formula;
//  - the entrance replays when the same chart is mounted again (a chat reopened, the enlarged window);
//  - a source line links somewhere the answer itself couldn't.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Markdown } from './renderer'
import { CHART_BODY_PX } from './chart-frame'
import { chartFileName, chartPng, lineRuns } from './chart-export'
import { peekChartText } from './chart-text'
import { xText as chartXText } from '../../../charts/block-model'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
  var chartDraws: { drawn: boolean; height: number; type: string }[]
  var chartThrows: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const copied: [string, string | undefined][] = []
vi.mock('../copy', () => ({ copyText: (text: string, done?: string) => { copied.push([text, done]) } }))
// The real drawings, with each draw's props written down, and a switch that makes one throw.
vi.mock('../../../charts', async importOriginal => {
  const real = await importOriginal<typeof import('../../../charts')>()
  const { createElement: h } = await import('react')
  return {
    ...real,
    default: (props: Parameters<typeof real.default>[0]) => {
      if (globalThis.chartThrows) throw new Error('a drawing that throws')
      globalThis.chartDraws.push({ drawn: props.drawn ?? false, height: props.height ?? 0, type: props.model.type })
      return h(real.default, props)
    },
  }
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
beforeEach(() => {
  globalThis.chartDraws = []
  globalThis.chartThrows = false
  copied.length = 0
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 640 })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  if (width) Object.defineProperty(HTMLElement.prototype, 'clientWidth', width)
  vi.unstubAllGlobals()
})

const fence = (body: string, word = 'chart') => `Here it is:\n\n\`\`\`${word}\n${body}\n\`\`\`\n\nThat's all.`
const render = (text: string, o: { live?: boolean; linkHosts?: string[]; unchecked?: boolean } = {}) =>
  act(() => root.render(createElement(TooltipProvider, null, createElement(Markdown, { text, ...o }))))
const card = () => host.querySelector<HTMLElement>('[data-md-chart]')
const state = () => card()?.getAttribute('data-state')
/** Once the card's own code has loaded and the card shows `want` (it is the streaming frame until then). */
const settled = (want: 'ready' | 'failed') => vi.waitFor(() => { if (state() !== want) throw new Error(`still ${state()}`) }, { timeout: 5000 })
/** Once the lazy drawings have loaded and drawn. */
const drawn = () => vi.waitFor(() => { if (!host.querySelector('[data-chart]')) throw new Error('not drawn yet') }, { timeout: 5000 })
const button = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent === name)!
const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })

const BAR = [
  'type: bar',
  'title: Orders fell 18% after Nov 28',
  'subtitle: Web and app orders',
  'unit: USD',
  'source: Shopify, Nov 1 to Dec 18',
  'stacked: true',
  'line: 7-day average',
  'day,Web,App,7-day average',
  '2026-12-01,1190,80,190',
  '2026-12-02,131,,200.5',
  '2026-12-03,120,82,205',
].join('\n')

const SAMPLES: [string, string, string][] = [
  ['line', 'line', 'type: line\ntitle: Sessions\nday,Web,App\n2026-12-01,10,4\n2026-12-02,12,5'],
  ['area', 'area', 'type: area\ntitle: Sessions\nmonth,Web\n2026-10,10\n2026-11,12'],
  ['bar', 'bar', BAR],
  ['horizontal bar', 'bar', 'type: bar\nhorizontal: true\ntitle: Top products\nproduct,Sold\nBottle,40\nShell,30'],
  ['pie', 'pie', 'type: donut\ntitle: Revenue by channel\nchannel,revenue\nShopify,14300\nAmazon,7200'],
  ['funnel', 'funnel', 'type: funnel\ntitle: Checkout\nstage,people\nVisited,1000\nCart,400\nPaid,120'],
]

describe('a chart fence draws a chart card', () => {
  it.each(SAMPLES)('%s', async (_, type, body) => {
    await render(fence(body))
    await drawn()
    expect(state()).toBe('ready')
    expect(card()!.querySelector('[data-chart]')!.getAttribute('data-chart')).toBe(type)
    expect(card()!.querySelector('svg')).not.toBeNull()
    expect(card()!.getAttribute('role')).toBe('figure')
    expect(host.querySelector('[data-md-code]')).toBeNull()
    // The answer around it is still there.
    expect(host.textContent).toContain("That's all.")
  })

  it('takes its type word as the fence word, and a lookalike stays code', async () => {
    await render(fence('label,value\nShopify,3\nAmazon,1', 'pie'))
    await drawn()
    expect(host.querySelector('[data-chart]')!.getAttribute('data-chart')).toBe('pie')
    await render(fence('label,value\nShopify,3', 'charts'))
    expect(card()).toBeNull()
    expect(host.querySelector('[data-md-code]')).not.toBeNull()
  })

  it('has its title, subtitle, source line, view switch and named actions', async () => {
    await render(fence(BAR))
    await drawn()
    const c = card()!
    expect(c.getAttribute('aria-labelledby')).toBe(c.querySelector('[id]')!.id)
    expect(c.textContent).toContain('Orders fell 18% after Nov 28')
    expect(c.textContent).toContain('Web and app orders')
    expect(c.querySelector('[data-chart-source]')!.textContent).toBe('Shopify, Nov 1 to Dec 18')
    expect([...c.querySelectorAll('[role="radio"]')].map(r => r.textContent)).toEqual(['Chart', 'Table'])
    for (const name of ['Copy CSV', 'Save PNG', 'Enlarge', 'Code']) expect(button(name), name).toBeDefined()
    expect(button('Code').getAttribute('aria-pressed')).toBe('false')
  })

  it("takes no code block's number", async () => {
    await render(`${fence(BAR)}\n\n\`\`\`sql\nselect 1\n\`\`\``)
    expect(host.querySelector('[data-md-code] [role="region"]')!.getAttribute('aria-label')).toBe('Code block 1, sql')
  })
})

describe('while the fence is still open', () => {
  const open = (body: string) => `Here it is:\n\n\`\`\`chart\n${body}`

  it('holds the drawn card\'s frame and height, shows whole header lines only, and never an error', async () => {
    await render(open('type: bar\ntitle: Orders fell'), { live: true })
    expect(state()).toBe('drawing')
    expect(card()!.getAttribute('aria-busy')).toBe('true')
    // The title line isn't finished: it may still be growing.
    expect(card()!.textContent).not.toContain('Orders fell')
    expect(card()!.textContent).toContain('Drawing chart…')

    await render(open('type: bar\ntitle: Orders fell 18%\nsource: Shopify\nday,Web,App\n2026-12-01,12,n/a\n2026-12'), { live: true })
    expect(state()).toBe('drawing')
    expect(card()!.textContent).toContain('Orders fell 18%')
    expect(card()!.textContent).toContain('Shopify')
    expect(card()!.textContent).not.toContain("Couldn't draw")
    expect(host.querySelector('[data-chart]')).toBeNull()
    expect(card()!.querySelector<HTMLElement>('[data-chart-body]')!.style.height).toBe(`${CHART_BODY_PX}px`)

    await render(open('type: bar\ntitle: Orders fell 18%\nsource: Shopify\nday,Web,App\n2026-12-01,12,4\n2026-12-02,10,5\n```'), { live: true })
    await drawn()
    expect(state()).toBe('ready')
    expect(card()!.querySelector<HTMLElement>('[data-chart-body]')!.style.minHeight).toBe(`${CHART_BODY_PX}px`)
    // The legend's row comes out of the area: legend and drawing fill the same height the streaming box held.
    expect(globalThis.chartDraws.at(-1)!.height).toBe(CHART_BODY_PX - 28)
  })

  it('a one-series chart draws at the whole area height', async () => {
    await render(fence('type: line\nday,Web\n2026-12-01,1\n2026-12-02,2'))
    await drawn()
    expect(globalThis.chartDraws.at(-1)!.height).toBe(CHART_BODY_PX)
  })
})

describe("a chart that can't be drawn", () => {
  it('says so with the reader\'s reason, over the block\'s source', async () => {
    const body = 'type: bar\ntitle: Orders\nday,Web\n2026-12-01,n/a'
    await render(fence(body))
    await settled('failed')
    expect(card()!.textContent).toContain("Couldn't draw this chart.")
    expect(card()!.textContent).toContain('Row 1, Web: "n/a" isn\'t a number.')
    expect(card()!.querySelector('[role="region"][aria-label="Chart source"]')!.textContent).toBe(body)
    expect(host.textContent).toContain("That's all.")
  })

  it('refuses a funnel over eight stages with a plain sentence, over its source', async () => {
    const stages = Array.from({ length: 9 }, (_, i) => `Stage ${i + 1},${9 - i}`).join('\n')
    const body = `type: funnel\ntitle: Too many stages\nstage,people\n${stages}`
    await render(fence(body))
    await settled('failed')
    expect(card()!.textContent).toContain("Couldn't draw this chart.")
    expect(card()!.textContent).toContain('The funnel has 9 stages; the most is 8, so group the smallest ones together.')
    expect(card()!.querySelector('[data-chart]')).toBeNull()
    expect(card()!.querySelector('[role="region"][aria-label="Chart source"]')!.textContent).toBe(body)
  })

  it('a drawing that throws lands on the same card, and is logged', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    globalThis.chartThrows = true
    await render(fence(BAR))
    await vi.waitFor(() => { if (state() !== 'failed') throw new Error('not failed yet') })
    expect(card()!.textContent).toContain("Couldn't draw this chart.")
    expect(card()!.querySelector('[aria-label="Chart source"]')!.textContent).toBe(BAR)
    expect(log.mock.calls.some(c => String(c[0]).includes('could not draw a chart'))).toBe(true)
    log.mockRestore()
  })
})

describe('the table, Copy CSV, Code and Enlarge', () => {
  it('the table holds every row and column, formatted as the chart formats them', async () => {
    await render(fence(BAR))
    await drawn()
    const chart = host.querySelector('[data-chart]')
    await click(card()!.querySelectorAll('[role="radio"]')[1]!)
    const table = card()!.querySelector('table')!
    expect(card()!.querySelector('[data-chart-table]')!.getAttribute('aria-label')).toBe('Orders fell 18% after Nov 28, table')
    expect([...table.querySelectorAll('thead th')].map(th => th.textContent)).toEqual(['day', 'Web', 'App', '7-day average'])
    const rows = [...table.querySelectorAll('tbody tr')].map(tr => [...tr.children].map(c => c.textContent))
    expect(rows).toEqual([
      ['Tue, Dec 1', '$1,190', '$80', '$190'],
      ['Wed, Dec 2', '$131', 'No data', '$200.50'],
      ['Thu, Dec 3', '$120', '$82', '$205'],
    ])
    expect(table.querySelector('tbody th')!.getAttribute('scope')).toBe('row')
    // The chart stays drawn behind it (the same element), so switching back doesn't draw it again.
    expect(host.querySelector('[data-chart-area]')!.className).toContain('invisible')
    await click(card()!.querySelectorAll('[role="radio"]')[0]!)
    expect(card()!.querySelector('table')).toBeNull()
    expect(host.querySelector('[data-chart]')).toBe(chart)
  })

  it('Copy CSV copies the block\'s data, quoted as the block is written, with a toast', async () => {
    await render(fence('type: bar\nproduct,"Sold, units"\n"Bottle, 1 l",40\n"=HYPERLINK(""x"")",-3.5\nShell,'))
    await drawn()
    await click(button('Copy CSV'))
    expect(copied).toEqual([['product,"Sold, units"\n"Bottle, 1 l",40\n"\'=HYPERLINK(""x"")",-3.5\nShell,\n', 'CSV copied']])
  })

  it('Code shows the raw block, and hides it again', async () => {
    await render(fence(BAR))
    await drawn()
    await click(button('Code'))
    expect(button('Code').getAttribute('aria-pressed')).toBe('true')
    expect(card()!.querySelector('[role="region"][aria-label="Chart source"]')!.textContent).toBe(BAR)
    await click(button('Code'))
    expect(card()!.querySelector('[aria-label="Chart source"]')).toBeNull()
  })

  it('Enlarge opens the chart larger in a window that Escape closes; the entrance played only once', async () => {
    // A block no other test drew: the page remembers the charts it drew.
    await render(fence(BAR.replace('Web and app orders', 'Enlarged')))
    await drawn()
    expect(globalThis.chartDraws[0]!.drawn).toBe(false)
    await click(button('Enlarge'))
    const dialog = await vi.waitFor(() => document.querySelector<HTMLElement>('[role="dialog"]')!)
    expect(dialog.getAttribute('aria-label')).toBe('Orders fell 18% after Nov 28')
    expect(dialog.closest('[data-slot="dialog-content"]')?.className, 'over a routine run sheet: the viewer layer').toContain('z-viewer')
    await vi.waitFor(() => { if (!dialog.querySelector('[data-chart]')) throw new Error('not drawn yet') })
    const big = globalThis.chartDraws.filter(d => d.height > CHART_BODY_PX)
    expect(big.length).toBeGreaterThan(0)
    expect(big.every(d => d.drawn)).toBe(true)
    await act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('the same chart mounted again starts in place', async () => {
    const again = BAR.replace('Web and app orders', 'Mounted again')
    await render(fence(again))
    await drawn()
    expect(globalThis.chartDraws.every(d => !d.drawn)).toBe(true)
    act(() => root.unmount())
    root = createRoot(host)
    globalThis.chartDraws = []
    await render(fence(again))
    await drawn()
    expect(globalThis.chartDraws.every(d => d.drawn)).toBe(true)
  })
})

describe('the source line', () => {
  const withSource = (source: string) => fence(`type: pie\nsource: ${source}\nlabel,value\nA,1`)
  const link = () => card()!.querySelector('[data-chart-source] a')

  it('links a web address on a listed host, as an answer\'s link would', async () => {
    await render(withSource('https://shop.example.test/report'), { linkHosts: ['shop.example.test'] })
    await settled('ready')
    expect(link()!.getAttribute('href')).toBe('https://shop.example.test/report')
    expect(link()!.getAttribute('rel')).toBe('noreferrer')
  })

  it.each([
    ['an unlisted host', 'https://elsewhere.example.test/report', {}],
    ['words around the address', 'Shopify, see https://shop.example.test/report', {}],
    ['javascript', 'javascript:alert(1)', {}],
    ['unchecked words', 'https://shop.example.test/report', { unchecked: true }],
  ])('keeps %s as text', async (_, source, o) => {
    await render(withSource(source), { linkHosts: ['shop.example.test'], ...o })
    await settled('ready')
    expect(link()).toBeNull()
    expect(card()!.querySelector('[data-chart-source]')!.textContent).toBe(source)
  })
})

describe('the card\'s words', () => {
  it('peekChartText reads whole header lines up to the CSV', () => {
    expect(peekChartText('type: bar\ntitle: Orders\nsubtitle: By day\nsource: Shopify\nday,Web\n')).toEqual({ title: 'Orders', subtitle: 'By day', source: 'Shopify' })
    expect(peekChartText('type: bar\ntitle: Ord')).toEqual({})
    expect(peekChartText('day,Web\ntitle: not a header\n')).toEqual({})
    expect(peekChartText(`title: ${'x'.repeat(500)}\n`).title).toHaveLength(200)
  })

  it('chartXText names dates and months as the tooltip does', () => {
    expect(chartXText('date', '2026-11-17')).toBe('Tue, Nov 17')
    expect(chartXText('month', '2026-11')).toBe('Nov 2026')
    expect(chartXText('category', '2026-11-17 batch')).toBe('2026-11-17 batch')
  })

  it('chartFileName is the title without what a file name can\'t hold', () => {
    expect(chartFileName('Orders fell 18% after Nov 28')).toBe('Orders fell 18% after Nov 28.png')
    expect(chartFileName('Q3: web/app "split"?')).toBe('Q3 web app split.png')
    expect(chartFileName('..')).toBe('chart.png')
    expect(chartFileName(undefined)).toBe('chart.png')
    expect(chartFileName('x'.repeat(300))).toBe(`${'x'.repeat(100)}.png`)
  })

  it('PNG text runs follow the browser when a word breaks over two lines', () => {
    const original = Range.prototype.getBoundingClientRect
    Range.prototype.getBoundingClientRect = function () {
      const start = this.startOffset
      const first = start < 10
      const left = (first ? 100 : 40) + (first ? start : start - 10) * 6
      const top = first ? 100 : 120
      return { x: left, y: top, left, top, width: 6, height: 12, right: left + 6, bottom: top + 12, toJSON: () => ({}) } as DOMRect
    }
    try {
      expect(lineRuns(document.createTextNode('Supercalifragilistic'))).toEqual([
        { text: 'Supercalif', left: 100, top: 100 },
        { text: 'ragilistic', left: 40, top: 120 },
      ])
    } finally {
      Range.prototype.getBoundingClientRect = original
    }
  })

  it('a PNG paints no series name or colour key under the legend\'s "+N more" button or past its edge', async () => {
    // Three names of 100 px in a 250 px row, the button over its last 50 px.
    const LEGEND = { left: 0, top: 0, right: 250, bottom: 28 }
    const at: Record<string, [number, number]> = { Web: [20, 100], App: [120, 200], Wholesale: [220, 300], '+1 more': [205, 245] }
    const rect = (left: number, top: number, right: number, bottom: number) => ({ x: left, y: top, left, top, right, bottom, width: right - left, height: bottom - top, toJSON: () => ({}) }) as DOMRect
    const el = document.createElement('div')
    el.innerHTML = `<div data-chart-legend>${['Web', 'App', 'Wholesale'].map(n => `<button aria-pressed="true"><span data-key="${n}" style="background-color: var(--chart-1)"></span><span>${n}</span></button>`).join('')}<button>+1 more</button></div>`
    host.append(el)
    const original = { range: Range.prototype.getBoundingClientRect, el: Element.prototype.getBoundingClientRect, ctx: HTMLCanvasElement.prototype.getContext, blob: HTMLCanvasElement.prototype.toBlob }
    Range.prototype.getBoundingClientRect = function () {
      const [left, right] = at[this.startContainer.textContent!]!
      const w = (right - left) / this.startContainer.textContent!.length
      return rect(left + this.startOffset * w, 6, left + this.endOffset * w, 20)
    }
    Element.prototype.getBoundingClientRect = function () {
      if (this.hasAttribute('data-chart-legend')) return rect(LEGEND.left, LEGEND.top, LEGEND.right, LEGEND.bottom)
      const key = this.getAttribute('data-key')
      if (key !== null) return rect(at[key]![0] - 16, 8, at[key]![0] - 6, 18)
      const box = at[this.textContent!]
      return box ? rect(box[0] - 5, 0, box[1] + 5, 28) : rect(0, 0, 400, 100)
    }
    // Where each fill ends, cut by the clip in force: names, then colour keys.
    const names: Record<string, number> = {}
    const keys: number[] = []
    let clips: number[] = [Infinity]
    let path: [number, number] = [0, 0]
    const ctx = {
      scale() {}, fillRect() {}, beginPath() {}, drawImage() {},
      save() { clips.push(clips.at(-1)!) }, restore() { clips.pop() },
      rect(x: number, _y: number, w: number) { path = [x, x + w] }, roundRect(x: number, _y: number, w: number) { path = [x, x + w] },
      clip() { clips = [...clips.slice(0, -1), Math.min(clips.at(-1)!, path[1])] },
      fill() { if (path[0] < clips.at(-1)!) keys.push(Math.min(path[1], clips.at(-1)!)) },
      measureText: () => ({ width: 0, fontBoundingBoxAscent: 10 }),
      fillText(text: string, x: number) { if (x < clips.at(-1)!) names[text] = Math.min(at[text]![1], clips.at(-1)!) },
    }
    HTMLCanvasElement.prototype.getContext = (() => ctx) as unknown as typeof original.ctx
    HTMLCanvasElement.prototype.toBlob = cb => cb(new Blob(['png']))
    try {
      await chartPng(el)
      expect(names).toEqual({ Web: 100, App: 200, '+1 more': 245 })
      // The third entry's key, at 204 to 214, sits under the button, which starts at 200.
      expect(keys).toEqual([14, 114])
    } finally {
      Range.prototype.getBoundingClientRect = original.range
      Element.prototype.getBoundingClientRect = original.el
      HTMLCanvasElement.prototype.getContext = original.ctx
      HTMLCanvasElement.prototype.toBlob = original.blob
    }
  })
})
