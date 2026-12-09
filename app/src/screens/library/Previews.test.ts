// @vitest-environment jsdom
// An HTML preview while it loads. Ways it could break, written down first: the box is a blank grey area with nothing
// saying it is on its way; the loading look stays over a page that has loaded; it goes before the page's own address
// answered (a page that can't be had would flash in the frame).
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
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
})
