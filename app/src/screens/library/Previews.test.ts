// @vitest-environment jsdom
// An HTML preview while it loads. Ways it could break, written down first: the box is a blank grey area with nothing
// saying it is on its way; the loading look stays over a page that has loaded; it goes before the page's own address
// answered (a page that can't be had would flash in the frame); a page that answers and never draws, or whose frame then
// fails, loads for ever; a preview lost to an ended sign-in never asks the client, so nothing says it ended.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { LibraryFile } from '../../agent'
import { agent } from '../../agent'
import { PANEL_READ_DEADLINE_MS } from '../chat/panel/limits'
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
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const loader = () => host.querySelector('[data-preview-loading]')

describe('an HTML preview', () => {
  test('shows the app\'s loading look until its address answers and the page has loaded, then only the page', async () => {
    let answer!: (r: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(r => { answer = r })))
    act(() => root.render(createElement(PageFrame, { src: '/api/library/f1/preview', title: 'Preview of page.html', phone: false, fill: true })))
    expect(loader()?.getAttribute('role')).toBe('status')
    expect(loader()?.textContent).toBe('Loading…')
    expect(loader()?.querySelector('img')?.getAttribute('src')).toBe('/mark.svg')

    await act(async () => { answer(new Response('', { status: 200 })) })
    expect(loader()).not.toBeNull()
    act(() => { host.querySelector('iframe')!.dispatchEvent(new Event('load')) })
    expect(loader()).toBeNull()
    expect(host.querySelector('iframe')!.classList.contains('invisible')).toBe(false)
  })

  const opened = (status: number) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status })))
    return act(async () => root.render(createElement(PageFrame, { src: '/api/library/f1/preview', title: 'Preview of page.html', phone: false, fill: 'framed', fileId: 'f1' })))
  }
  const REFUSED = "Couldn't load the preview. Download it instead."

  test('whose frame fails after a good answer says so, and asks the client about the file', async () => {
    const check = vi.spyOn(agent, 'checkLibraryFile').mockResolvedValue()
    await opened(200)
    expect(loader()).not.toBeNull()
    expect(check).not.toHaveBeenCalled()
    act(() => { host.querySelector('iframe')!.dispatchEvent(new Event('error')) })
    expect(host.textContent).toBe(REFUSED)
    expect(check.mock.calls).toEqual([['f1']])
  })

  test('whose frame fails before its address answers stays failed when the good answer comes', async () => {
    vi.spyOn(agent, 'checkLibraryFile').mockResolvedValue()
    let answer!: (r: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(r => { answer = r })))
    act(() => root.render(createElement(PageFrame, { src: '/api/library/f1/preview', title: 'Preview of page.html', phone: false, fill: 'framed', fileId: 'f1' })))
    act(() => { host.querySelector('iframe')!.dispatchEvent(new Event('error')) })
    await act(async () => { answer(new Response('', { status: 200 })) })
    expect(host.textContent).toBe(REFUSED)
  })

  test('that never loads after a good answer says so at the deadline, and one that loaded stays', async () => {
    vi.spyOn(agent, 'checkLibraryFile').mockResolvedValue()
    vi.useFakeTimers()
    await opened(200)
    act(() => { vi.advanceTimersByTime(PANEL_READ_DEADLINE_MS - 1) })
    expect(loader()).not.toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(host.textContent).toBe(REFUSED)

    act(() => root.render(null))
    await opened(200)
    act(() => { host.querySelector('iframe')!.dispatchEvent(new Event('load')) })
    act(() => { vi.advanceTimersByTime(PANEL_READ_DEADLINE_MS) })
    expect(host.querySelector('iframe')!.classList.contains('invisible')).toBe(false)
  })

  test('whose address refuses asks the client about the file', async () => {
    const check = vi.spyOn(agent, 'checkLibraryFile').mockResolvedValue()
    await opened(401)
    expect(host.textContent).toBe(REFUSED)
    expect(check.mock.calls).toEqual([['f1']])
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

describe('a picture on a gallery card', () => {
  beforeEach(() => vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} }))
  const photo = (small?: string) => ({
    id: 'p1', rev: 1, name: 'p1.jpg', type: 'JPG', kind: 'images', size: '6 MB', at: 0, from: 'You', src: '/api/library/p1/download', ...(small ? { small } : {}),
  }) as unknown as LibraryFile
  const show = (file: LibraryFile) => act(() => root.render(createElement(TooltipProvider, null,
    createElement(GalleryCard, { file, selecting: false, on: false, onClick: () => {}, menu: null }))))
  const drawn = () => host.querySelector('img')?.getAttribute('src')

  test('draws its small copy, and the picture itself once the copy can\'t be had', () => {
    const check = vi.spyOn(agent, 'checkLibraryFile').mockResolvedValue()
    show(photo('/api/library/p1/preview'))
    expect(drawn()).toBe('/api/library/p1/preview')
    act(() => { host.querySelector('img')!.dispatchEvent(new Event('error')) })
    expect(drawn()).toBe('/api/library/p1/download')
    expect(check).not.toHaveBeenCalled()
    // The list read again doesn't ask for the failed copy again.
    show(photo('/api/library/p1/preview'))
    expect(drawn()).toBe('/api/library/p1/download')
  })

  test('draws the picture itself when the server names no small copy', () => {
    show(photo())
    expect(drawn()).toBe('/api/library/p1/download')
  })

  test('asks the client about the file once the picture itself can\'t be had', () => {
    const check = vi.spyOn(agent, 'checkLibraryFile').mockResolvedValue()
    show(photo())
    act(() => { host.querySelector('img')!.dispatchEvent(new Event('error')) })
    expect(check.mock.calls).toEqual([['p1']])
  })
})

describe('an HTML gallery card', () => {
  const stubObservers = () => {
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
  }
  const fileAt = (id: string) => ({
    id, rev: 1, name: `${id}.html`, type: 'HTML', size: '2 KB', at: 0, from: 'You', frame: `/api/library/${id}/preview`,
  }) as unknown as LibraryFile
  const renderCards = (list: LibraryFile[]) => act(() => root.render(createElement(TooltipProvider, null,
    list.map(f => createElement(GalleryCard, { key: f.id, file: f, selecting: false, on: false, onClick: () => {}, menu: null })))))
  const frames = () => [...host.querySelectorAll('iframe')]
  // The HTML type's icon, as IconFace draws it.
  const htmlIcon = () => [...host.querySelectorAll('span')].some(el => el.textContent === 'web_asset')

  test('asks for its page once, through its frame, and keeps that frame when the list is read again', () => {
    stubObservers()
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    renderCards([fileAt('page-a'), fileAt('page-b')])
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

  test('shows the HTML type\'s icon face when its frame never loads by the deadline', () => {
    vi.useFakeTimers()
    stubObservers()
    vi.stubGlobal('fetch', vi.fn())
    renderCards([fileAt('page-a')])
    expect(frames()).toHaveLength(1)
    expect(loader()).not.toBeNull()
    expect(htmlIcon()).toBe(false)

    act(() => { vi.advanceTimersByTime(PANEL_READ_DEADLINE_MS - 1) })
    expect(frames()).toHaveLength(1)
    expect(loader()).not.toBeNull()

    act(() => { vi.advanceTimersByTime(1) })
    expect(frames()).toHaveLength(0)
    expect(loader()).toBeNull()
    expect(htmlIcon()).toBe(true)
  })

  test('keeps its miniature when its frame loads in time', () => {
    vi.useFakeTimers()
    stubObservers()
    vi.stubGlobal('fetch', vi.fn())
    renderCards([fileAt('page-a')])
    const frame = frames()[0]
    expect(frame).toBeDefined()

    act(() => { frame!.dispatchEvent(new Event('load')) })
    expect(loader()).toBeNull()
    expect(frame!.classList.contains('invisible')).toBe(false)

    act(() => { vi.advanceTimersByTime(PANEL_READ_DEADLINE_MS) })
    expect(frames()[0]).toBe(frame)
    expect(htmlIcon()).toBe(false)
  })

  test('shows the HTML type\'s icon face when its frame reports an error', () => {
    vi.useFakeTimers()
    stubObservers()
    vi.stubGlobal('fetch', vi.fn())
    renderCards([fileAt('page-a')])
    const frame = frames()[0]
    expect(frame).toBeDefined()

    act(() => { frame!.dispatchEvent(new Event('error')) })
    expect(frames()).toHaveLength(0)
    expect(loader()).toBeNull()
    expect(htmlIcon()).toBe(true)
  })
})
