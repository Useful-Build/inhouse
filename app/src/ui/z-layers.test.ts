// @vitest-environment jsdom
// The one stacking order (index.css), and that sheets and the media viewer sit on it. Ways it could break, written
// first: a layer token is renumbered so a window opened from a sheet or a viewer slides under it; two layers share
// a number, so DOM order decides; a scrim lands on another layer; the sheet falls back to the base file's hard-coded
// z-50; the media viewer, or a chart or diagram card's enlarge window, goes back to a layer under the sheet.
// @ts-expect-error node types are not in the app tsconfig; this test only reads the files beside it.
import { readFileSync } from 'node:fs'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Sheet, SheetContent, SheetTitle } from './sheet'
import { Window } from './index'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const read = (from: string) => readFileSync(new URL(from, import.meta.url), 'utf8')
const css = read('../index.css')
const SOURCES = {
  imageWindow: read('../screens/chat/ImageWindow.tsx'),
  chart: read('../screens/chat/markdown/chart.tsx'),
  diagram: read('../screens/chat/markdown/diagram.tsx'),
}

/** The `--app-z-*` values by layer name, failing loud rather than passing on a token nobody can find. */
function layerValues(): Map<string, number> {
  const values = new Map<string, number>()
  for (const [, name, value] of css.matchAll(/--app-z-([\w-]+):\s*(\d+);/g)) {
    const prior = values.get(name)
    if (prior !== undefined && prior !== Number(value)) throw new Error(`--app-z-${name} is defined twice with different values`)
    values.set(name, Number(value))
  }
  return values
}

/** The `@theme inline` mapping of each `--z-index-*` class, by class name (a scrim name keeps its `-scrim`). */
function classMappings(): Map<string, string> {
  const mappings = new Map<string, string>()
  for (const [, name, value] of css.matchAll(/--z-index-([\w-]+):\s*([^;]+);/g)) mappings.set(name, value.trim())
  return mappings
}

// Bottom to top: every layer over exactly what it can be opened from.
const ORDER = ['raised', 'sidebar', 'composer', 'panel', 'window', 'bar', 'trace', 'sheet', 'viewer', 'confirm', 'toast', 'dev'] as const
const SCRIMMED = ['window', 'trace', 'sheet', 'viewer', 'confirm'] as const

describe('the stacking layers', () => {
  test('every layer sits over the one below it, and no two layers share a number', () => {
    const values = layerValues()
    const numbers = ORDER.map(name => {
      const value = values.get(name)
      if (value === undefined) throw new Error(`--app-z-${name} is missing from index.css`)
      return value
    })
    for (let i = 1; i < ORDER.length; i++) {
      expect(numbers[i], `${ORDER[i]} (${numbers[i]}) over ${ORDER[i - 1]} (${numbers[i - 1]})`).toBeGreaterThan(numbers[i - 1])
    }
    expect(new Set(numbers).size, 'no two layers share a number').toBe(numbers.length)
  })

  test('a sheet and the media viewer sit over what they can be opened from, and a question over the viewer', () => {
    const values = layerValues()
    const over = (above: string, below: string) =>
      expect(values.get(above)!, `${above} over ${below}`).toBeGreaterThan(values.get(below)!)
    over('sheet', 'panel')
    over('sheet', 'window')
    over('viewer', 'sheet')
    over('viewer', 'window')
    over('confirm', 'viewer')
    over('confirm', 'sheet')
    over('confirm', 'window')
    over('trace', 'window')
    over('confirm', 'trace')
    over('toast', 'confirm')
  })

  test('every scrim is exactly one below its layer, and lands on no other layer', () => {
    const values = layerValues()
    const mappings = classMappings()
    const layerNumbers = new Set(values.values())
    for (const name of SCRIMMED) {
      expect(mappings.get(name), `${name} maps to its token`).toBe(`var(--app-z-${name})`)
      expect(mappings.get(`${name}-scrim`), `${name}-scrim is one below its layer`).toBe(`calc(var(--app-z-${name}) - 1)`)
      expect(layerNumbers.has(values.get(name)! - 1), `${name}-scrim (${values.get(name)! - 1}) is no layer`).toBe(false)
    }
    expect(mappings.get('sheet'), 'the sheet class maps to the sheet token').toBe('var(--app-z-sheet)')
    expect(mappings.get('viewer'), 'the viewer class maps to the viewer token').toBe('var(--app-z-viewer)')
  })

  test('the sheet wrapper and the media viewer use their layer classes', () => {
    expect(SOURCES.imageWindow, 'the media viewer opens on the viewer layer').toContain('layer="viewer"')
    // A routine run's report draws through the chat's renderer inside its sheet, so the cards' enlarge windows sit over it too.
    expect(SOURCES.chart, 'the chart card enlarges on the viewer layer').toContain('layer="viewer"')
    expect(SOURCES.diagram, 'the diagram card enlarges on the viewer layer').toContain('layer="viewer"')
  })
})

let root: ReturnType<typeof createRoot> | null = null
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = '' })

function render(node: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(node))
}

describe('what the layers render', () => {
  test('a sheet renders on z-sheet over a z-sheet-scrim, not the base z-50', () => {
    render(createElement(Sheet, { open: true },
      createElement(SheetContent, { 'aria-describedby': undefined },
        createElement(SheetTitle, null, 'A sheet'))))
    const content = document.querySelector('[data-slot="sheet-content"]')
    const overlay = document.querySelector('[data-slot="sheet-overlay"]')
    expect(content?.classList.contains('z-sheet'), 'the sheet content is on the sheet layer').toBe(true)
    expect(content?.className, 'the base z-50 does not survive the merge').not.toContain('z-50')
    expect(overlay?.className, 'the sheet scrim is on the sheet scrim layer').toContain('z-sheet-scrim')
    expect(overlay?.className, 'the base z-50 does not survive the merge').not.toContain('z-50')
  })

  test('a window on the viewer layer renders on z-viewer over a z-viewer-scrim', () => {
    render(createElement(Window, { onClose: () => {}, label: 'Image: a.svg', size: 'fill', layer: 'viewer', children: 'A picture' }))
    const content = document.querySelector('[data-slot="dialog-content"]')
    const overlay = document.querySelector('[data-slot="dialog-overlay"]')
    expect(content?.classList.contains('z-viewer'), 'the viewer is on the viewer layer').toBe(true)
    expect(content?.className, 'the base z-50 does not survive the merge').not.toContain('z-50')
    expect(overlay?.className, 'the viewer scrim is on the viewer scrim layer').toContain('z-viewer-scrim')
  })

  test('a right sheet sits flush at full height with a left hairline and no shadow; a bottom sheet keeps its floating classes', () => {
    render(createElement(Sheet, { open: true },
      createElement(SheetContent, { side: 'right', 'aria-describedby': undefined, className: 'w-activity-panel' },
        createElement(SheetTitle, null, 'A right sheet'))))
    const right = document.querySelector('[data-slot="sheet-content"]')!
    for (const cls of ['inset-y-0', 'right-0', 'h-full', 'rounded-none', 'border-0', 'border-l', 'border-border', 'shadow-none', 'sm:max-w-none', 'w-activity-panel']) {
      expect(right.classList.contains(cls), `right sheet has ${cls}`).toBe(true)
    }
    expect(right.className).not.toContain('shadow-window')
    expect(right.className).not.toContain('shadow-menu')

    act(() => root?.unmount())
    root = null
    render(createElement(Sheet, { open: true },
      createElement(SheetContent, { side: 'bottom', 'aria-describedby': undefined, className: 'inset-x-2.5 bottom-2.5 h-auto rounded-2xl border shadow-menu' },
        createElement(SheetTitle, null, 'A phone sheet'))))
    const bottom = document.querySelector('[data-slot="sheet-content"]')!
    for (const cls of ['inset-x-2.5', 'bottom-2.5', 'h-auto', 'rounded-2xl', 'border', 'shadow-menu']) {
      expect(bottom.classList.contains(cls), `bottom sheet keeps ${cls}`).toBe(true)
    }
    expect(bottom.classList.contains('rounded-none')).toBe(false)
    expect(bottom.classList.contains('shadow-none')).toBe(false)
  })
})
