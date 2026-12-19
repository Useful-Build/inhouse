// @vitest-environment jsdom
// An HTML preview while it loads. Ways it could break, written down first: the box is a blank grey area with nothing
// saying it is on its way; the loading look stays over a page that has loaded; it goes before the page's own address
// answered (a page that can't be had would flash in the frame).
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { LibraryFile } from '../../agent'
import { GalleryCard } from './GalleryCard'
import { PageFrame } from './Previews'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const loader = () => host.querySelector('[data-preview-loading]')

describe('an HTML preview', () => {
  test('shows the app\'s loading look until its address answers and the page has loaded, then only the page', async () => {
    let answer!: (r: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(r => { answer = r })))
    act(() => root.render(createElement(PageFrame, { src: '/api/library/f1/preview', title: 'Preview of page.html', phone: false, fill: true })))
    expect(loader()?.getAttribute('role')).toBe('status')
    expect(loader()?.textContent).toBe('Loading…')
    expect(loader()?.querySelector('svg')).not.toBeNull()

    await act(async () => { answer(new Response('', { status: 200 })) })
    expect(loader()).not.toBeNull()
    act(() => { host.querySelector('iframe')!.dispatchEvent(new Event('load')) })
    expect(loader()).toBeNull()
    expect(host.querySelector('iframe')!.classList.contains('invisible')).toBe(false)
  })

  test('a list read again hands the card the same page and keeps its one status read', async () => {
    const signals: AbortSignal[] = []
    vi.stubGlobal('fetch', vi.fn((_url: string, init: { signal: AbortSignal }) => { signals.push(init.signal); return new Promise(() => {}) }))
    const frame = () => createElement(PageFrame, { src: '/api/library/f1/preview', title: 'Preview of page.html', phone: false, fill: true })
    act(() => root.render(frame()))
    act(() => root.render(frame()))
    expect(signals).toHaveLength(1)
    expect(signals[0].aborted).toBe(false)
    act(() => root.unmount())
    expect(signals[0].aborted).toBe(true)
  })
})

describe('an HTML gallery card', () => {
  test('asks for its page once, through its frame, and keeps that frame when the list is read again', () => {
    vi.stubGlobal('ResizeObserver', class {
      private readonly cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) { this.cb = cb }
      observe(el: Element) { this.cb([{ target: el, contentRect: { width: 240, height: 165 } } as ResizeObserverEntry], this as unknown as ResizeObserver) }
      disconnect() {}
    })
    vi.stubGlobal('IntersectionObserver', class {
      private readonly cb: IntersectionObserverCallback
      constructor(cb: IntersectionObserverCallback) { this.cb = cb }
      observe(el: Element) { this.cb([{ target: el, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
      disconnect() {}
    })
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const fileAt = (id: string) => ({
      id, rev: 1, name: `${id}.html`, type: 'HTML', size: '2 KB', at: 0, from: 'You', frame: `/api/library/${id}/preview`,
    }) as unknown as LibraryFile
    const files = [fileAt('page-a'), fileAt('page-b')]
    const renderCards = (list: LibraryFile[]) => act(() => root.render(createElement(TooltipProvider, null,
      list.map(f => createElement(GalleryCard, { key: f.id, file: f, selecting: false, on: false, onClick: () => {}, menu: null })))))
    const frames = () => [...host.querySelectorAll('iframe')]

    renderCards(files)
    const first = frames()
    expect(first.map(f => f.getAttribute('src'))).toEqual(['/api/library/page-a/preview', '/api/library/page-b/preview'])
    expect(fetchSpy).not.toHaveBeenCalled()

    renderCards([fileAt('page-a'), fileAt('page-b')])
    const again = frames()
    expect(again).toHaveLength(2)
    expect(again.every((f, i) => f === first[i])).toBe(true)
    expect(again.map(f => f.getAttribute('src'))).toEqual(['/api/library/page-a/preview', '/api/library/page-b/preview'])
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
