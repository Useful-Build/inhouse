// @vitest-environment jsdom
// A chart kept as a Library file, over the real reader and drawings. Ways it could break, written first: its tile shows
// Markdown, or a legend, axis or button nobody can use there; its window has a task card's buttons as well as its own, or
// "Copy the numbers" copies something else; a long chart's text is cut and read as broken; a text with no chart, a chart
// with no data or a read that fails leaves a blank tile or a window with no way to the file; a screen reader hears
// nothing of it; it's counted under Documents.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { LibraryFile, LibraryPlace } from '../../agent'
import { agent } from '../../agent'

const made = vi.hoisted(() => ({ copied: [] as [string, string | undefined][], saved: [] as string[], png: 'ok' as 'ok' | 'fails' }))
vi.mock('../chat/copy', () => ({ copyText: (text: string, done?: string) => { made.copied.push([text, done]) } }))
vi.mock('@/lib/save-file', async real => ({ ...await real<object>(), saveBlob: (name: string) => { made.saved.push(name) } }))
vi.mock('../chat/markdown/chart-export', async real => ({ ...await real<object>(), chartPng: () => (made.png === 'ok' ? Promise.resolve(new Blob()) : Promise.reject(new Error('no canvas'))) }))

const { GalleryCard } = await import('./GalleryCard')
const { Viewer } = await import('./Viewer')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await import('./ChartFile')
await import('../../charts')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const BARS = '```chart\ntype: bar\ntitle: Every day beat last week\nsubtitle: Revenue by day, Nov 7 to 13\nunit: USD\nsource: Shopify, Nov 7 to 13\nday,This week,Last week\nSat,7900,7600\nSun,8250,7940\nMon,8640,8150\n```\n'
const NO_DATA = '```chart\ntype: bar\ntitle: Every day beat last week\n```\n'

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
beforeEach(() => {
  made.copied = []; made.saved = []; made.png = 'ok'
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 640 })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  // Every card is near the view.
  vi.stubGlobal('IntersectionObserver', class {
    readonly tell: IntersectionObserverCallback
    constructor(tell: IntersectionObserverCallback) { this.tell = tell }
    observe() { this.tell([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
    disconnect() {}
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  if (width) Object.defineProperty(HTMLElement.prototype, 'clientWidth', width)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

let n = 0
/** An id no other test used: a text is kept for the visit. */
const file = (o: Partial<LibraryFile> = {}) => ({ id: `f_chart${++n}`, name: 'Revenue by day', type: 'MD', kind: 'documents', chart: true, place: 'routines', from: 'From a routine', routineName: 'Weekly numbers report',
  link: { to: 'routines' }, by: 'Inhouse agent', madeByAgent: true, size: '277 B', at: { ms: 1, iso: '2026-01-01T00:00:00.000Z' }, rev: 1, text: BARS, ...o }) as LibraryFile
const settle = () => act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve() })
const tile = async (f: LibraryFile) => {
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(GalleryCard, { file: f, selecting: false, on: false, menu: null, onClick: () => {} }))))
  await settle()
  return host.querySelector<HTMLElement>('[data-tile]')!
}
const downloads = vi.fn()
const open = async (f: LibraryFile) => {
  const place: LibraryPlace = { id: 'routines', name: 'Routines', icon: 'event_repeat' }
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(Viewer, { file: f, place, onClose: () => {}, onLeave: () => {}, onDownload: downloads }))))
  await settle()
  return document.querySelector<HTMLElement>('[role="dialog"]')!
}
const button = (within: ParentNode, words: string) => [...within.querySelectorAll('button')].find(b => b.textContent?.endsWith(words))
const click = (b: HTMLElement | undefined) => act(async () => { b!.click(); await Promise.resolve() })

describe('the tile', () => {
  test('is the chart itself: its title over its bars, with no axis, legend or button, and its words for a screen reader', async () => {
    const t = await tile(file())
    expect(t.querySelector('[data-sheet="drawn"]')!.textContent).toBe('Every day beat last week')
    expect(t.querySelectorAll('[data-chart-bar]')).toHaveLength(6)
    expect(t.querySelectorAll('svg text, button, [data-chart-legend]')).toHaveLength(0)
    expect(t.querySelector('[data-chart]')!.closest('[inert]')).not.toBeNull()
    expect(t.querySelector('.sr-only')!.textContent).toBe('Every day beat last week. Bar chart: This week, Last week')
    expect(t.querySelector('span')!.textContent).toBe('Chart')
  })

  test.each([
    ['a line', 'type: line\nday,Units\n2026-11-08,341\n2026-11-09,322\n2026-11-10,300', '[data-chart-line]', 1],
    ['a pie', 'type: pie\nChannel,Orders\nWeb,80\nShop,20\nPhone,5\nFair,3', '[data-chart-slice]', 4],
    ['a funnel', 'type: funnel\nStage,People\nVisited,900\nAdded,300\nPaid,120\nKept,80', '[data-chart-stage]', 4],
  ])('draws %s too', async (_what, block, marks, count) => {
    const t = await tile(file({ text: `\`\`\`chart\n${block}\n\`\`\`` }))
    expect(t.querySelectorAll(marks)).toHaveLength(count)
    expect(t.querySelectorAll('button, [data-chart-legend]')).toHaveLength(0)
  })

  test.each([['no data', NO_DATA], ['no chart in it', '# Just a note\n'], ['its fence cut off', BARS.slice(0, 120)]])('says so when its text has %s', async (_what, text) => {
    const t = await tile(file({ text }))
    expect(t.querySelector('.sr-only')!.textContent).toBe("Couldn't draw this chart.")
    expect(t.querySelector('[data-sheet="drawn"]')!.textContent).toContain("Couldn't draw this chart.")
  })

  // An open window hides the page behind it, but for a live region and what holds it: a tile with one stays, with no name.
  test.each(['line', 'area', 'bar', 'pie', 'funnel'])('a %s holds no live region, which would keep its tile in reach behind an open window', async type => {
    const t = await tile(file({ text: `\`\`\`chart\ntype: ${type}\nday,Orders\n2026-11-07,79\n2026-11-08,62\n2026-11-09,41\n\`\`\`\n` }))
    expect(t.querySelector(`[data-chart="${type}"] svg`)).not.toBeNull()
    expect(t.querySelector('[aria-live]')).toBeNull()
  })

  test('reads the whole of a real file, past the 16 KB another card stops at, and says so when it cannot', async () => {
    vi.spyOn(agent, 'fileDownloadUrl').mockImplementation(id => `/api/library/${id}/download`)
    vi.spyOn(agent, 'checkLibraryFile').mockResolvedValue()
    const long = `\`\`\`chart\ntype: bar\nitem,Units\n${Array.from({ length: 900 }, (_, i) => `A product with a long enough name ${i},${i + 1}`).join('\n')}\n\`\`\`\n`
    expect(long.length).toBeGreaterThan(16 * 1024)
    const ranges: (string | null)[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      ranges.push(new Headers(init.headers).get('range'))
      return new Response(long, { status: 206, headers: { 'Content-Range': `bytes 0-${long.length - 1}/${long.length}` } })
    })
    // A restore's own answer carries the text cut where a card cuts it: no use to a chart.
    expect((await tile(file({ text: long.slice(0, 16 * 1024), textCut: true }))).querySelectorAll('[data-chart-bar]')).toHaveLength(900)
    expect(ranges).toEqual(['bytes=0-66559'])
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', async () => new Response('no', { status: 404 }))
    expect((await tile(file({ text: undefined }))).textContent).toContain("Couldn't load this chart.")
  })
})

describe('the window', () => {
  test("is a task's chart card beside the facts, with the two buttons under them and none in its foot", async () => {
    const w = await open(file())
    const card = w.querySelector<HTMLElement>('[data-md-chart]')!
    expect(card.getAttribute('data-state')).toBe('ready')
    expect(card.textContent).toContain('Shopify, Nov 7 to 13')
    expect([...card.querySelectorAll('[role="radio"]')].map(r => r.textContent)).toEqual(['Chart', 'Table'])
    for (const words of ['Copy CSV', 'Save PNG', 'Enlarge', 'Code']) expect(button(card, words), words).toBeUndefined()
    expect(w.querySelector('dl')!.textContent).toContain('TypeChart')
    await click(button(w, 'Copy the numbers'))
    expect(made.copied).toEqual([['day,This week,Last week\nSat,7900,7600\nSun,8250,7940\nMon,8640,8150\n', 'Numbers copied']])
    await click(button(w, 'Save as PNG'))
    expect(made.saved).toEqual(['Every day beat last week.png'])
    expect(button(w, 'Download')).toBeUndefined()
  })

  test('its table gives every number in words', async () => {
    const w = await open(file())
    await click([...w.querySelectorAll<HTMLElement>('[role="radio"]')].find(r => r.textContent === 'Table'))
    await settle()
    expect(w.querySelector('[data-chart-table]')!.textContent).toContain('Sun$8,250$7,940')
  })

  test('a PNG the browser cannot make says so, and the numbers still copy', async () => {
    made.png = 'fails'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const w = await open(file())
    await click(button(w, 'Save as PNG'))
    await settle()
    expect(w.querySelector('[role="alert"]')!.textContent).toBe("Couldn't save this chart as a PNG. Copy the numbers still works.")
    expect(button(w, 'Copy the numbers')).toBeDefined()
  })

  test.each([['no data', NO_DATA], ['no chart in it', '# Just a note\n']])('with %s still opens: it says so, and has the facts and Download', async (_what, text) => {
    downloads.mockClear()
    const w = await open(file({ text }))
    expect(w.textContent).toContain("Couldn't draw this chart.")
    expect(w.querySelector('dl')!.textContent).toContain('277 B')
    expect(button(w, 'Copy the numbers')).toBeUndefined()
    await click(button(w, 'Download'))
    expect(downloads).toHaveBeenCalledTimes(1)
  })

  test('keeps Download while its text is on its way', async () => {
    vi.spyOn(agent, 'fileDownloadUrl').mockReturnValue('/api/library/x/download')
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    const w = await open(file({ text: undefined }))
    expect(button(w, 'Download')).toBeDefined()
    expect(button(w, 'Save as PNG')).toBeUndefined()
  })

  test('a file that cannot be read says so and keeps Download', async () => {
    vi.spyOn(agent, 'fileDownloadUrl').mockReturnValue('/api/library/x/download')
    vi.spyOn(agent, 'checkLibraryFile').mockResolvedValue()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', async () => new Response('no', { status: 404 }))
    const w = await open(file({ text: undefined }))
    expect(w.textContent).toContain("Couldn't load this chart. Download it instead.")
    expect(button(w, 'Download')).toBeDefined()
  })
})
