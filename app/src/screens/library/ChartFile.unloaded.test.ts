// @vitest-environment jsdom
// A chart file whose code doesn't load (the connection drops, a deploy took the chunk away). Ways it could break: the
// error reaches the page's own boundary and the whole Library goes; the window has the chart's buttons and no way to the file.
import { act, createElement } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { LibraryFile } from '../../agent'

const lost = vi.hoisted(() => ({ what: 'card' as 'card' | 'drawings' }))
vi.mock('./ChartFile', async real => { if (lost.what === 'card') throw new Error('the chunk did not load'); return real() })
vi.mock('../../charts', () => { throw new Error('the chunk did not load') })

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const FILE = { id: 'f_chart', name: 'Revenue by day', type: 'MD', kind: 'documents', chart: true, place: 'routines', from: 'From a routine', link: { to: 'routines' }, by: 'Inhouse agent', madeByAgent: true,
  size: '277 B', at: { ms: 1, iso: '2026-01-01T00:00:00.000Z' }, rev: 1, text: '```chart\ntype: bar\ntitle: Every day beat last week\nday,Revenue\nSat,7900\nSun,8250\n```\n' } as LibraryFile

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.resetModules()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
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
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const show = async (what: ReactNode, until: () => boolean) => {
  // Loaded (or refused) first: what the wait below waits for is the app's own answer to it, never the load.
  await import('./ChartFile').catch(() => {})
  await act(async () => root.render(createElement(TooltipProvider, null, what)))
  await act(async () => { await vi.waitFor(() => { if (!until()) throw new Error('not yet') }) })
}

test.each(['card', 'drawings'] as const)('the tile says so in its place when the %s will not load, and keeps its name', async what => {
  lost.what = what
  const { GalleryCard } = await import('./GalleryCard')
  const says = () => host.querySelector('[data-tile] .sr-only')?.textContent
  await show(createElement(GalleryCard, { file: FILE, selecting: false, on: false, menu: null, onClick: () => {} }), () => says() === "Couldn't draw this chart.")
  expect(host.querySelector('[data-file]')!.textContent).toContain('Revenue by day')
})

test.each(['card', 'drawings'] as const)('the window says so, with the facts and Download, when the %s will not load', async what => {
  lost.what = what
  const { Viewer } = await import('./Viewer')
  const downloads = vi.fn()
  const buttons = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')]
  const named = (words: string) => buttons().find(b => b.textContent?.endsWith(words))
  await show(createElement(Viewer, { file: FILE, place: { id: 'routines', name: 'Routines', icon: 'event_repeat' }, onClose: () => {}, onLeave: () => {}, onDownload: downloads }),
    () => document.querySelector('[data-md-chart][data-state="failed"]') !== null && named('Download') !== undefined)
  const w = document.querySelector('[role="dialog"]')!
  expect(w.textContent).toContain("Couldn't draw this chart.")
  expect(w.querySelector('dl')!.textContent).toContain('277 B')
  expect(named('Copy the numbers')).toBeUndefined()
  act(() => named('Download')!.click())
  expect(downloads).toHaveBeenCalledTimes(1)
})
