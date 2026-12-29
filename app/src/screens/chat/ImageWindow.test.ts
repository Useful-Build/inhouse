// @vitest-environment jsdom
// The media viewer's toolbar (ImageWindow.tsx), with the real lightbox library. Ways it could break, written first:
//  - a button goes back to the library's bare glyph, or loses its name;
//  - the ground the stylesheet gives the counter and the buttons no longer reaches one of them;
//  - Zoom out looks and acts as if it had somewhere to go on a picture that isn't zoomed.
// @ts-expect-error node types are not in the app tsconfig; this test only reads the app's stylesheet.
import { readFileSync } from 'node:fs'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import ImageWindow, { type LargeMedia } from './ImageWindow'
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

// The path goes in as a value: Vite rewrites a literal one inside `new URL` to an address jsdom would fetch.
const read = (from: string): string => readFileSync(new URL(from, import.meta.url), 'utf8')
// jsdom leaves out a colour that is a variable, so each ground is read as its token's name.
const rules = read('../../index.css').match(/^\.media-viewer[^{]*\{[^}]*\}/gm)!.join('\n').replaceAll(/background-color: var\(--([\w-]+)\)/g, '--ground: $1')
const items: LargeMedia[] = ['one', 'two'].map(n => ({ kind: 'image', name: `${n}.png`, src: `/${n}.png`, download: () => {} }))

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.head.replaceChildren(); vi.unstubAllGlobals() })

test("the counter and every button sit on a ground of their own, with the app's icons, and Zoom out starts disabled", async () => {
  document.head.append(Object.assign(document.createElement('style'), { textContent: rules }))
  await act(async () => { root.render(createElement(TooltipProvider, null, createElement(ImageWindow, { items, index: 0, onClose: () => {} }))) })
  const button = (name: string) => document.querySelector<HTMLButtonElement>(`.media-viewer button[aria-label="${name}"]`)!
  expect(['Zoom in', 'Zoom out', 'Download one.png', 'Close'].map(n => button(n).querySelector('[data-icon]')?.getAttribute('data-icon')))
    .toEqual(['composer_plus', 'viewer_minus', 'download_tray', 'close_x'])
  const counter = [...document.querySelectorAll('.media-viewer span')].find(s => s.textContent === '1 of 2')!
  const ground = (el: Element) => getComputedStyle(el).getPropertyValue('--ground').trim()
  expect([counter, button('Download one.png'), button('Close'), button('Next')].map(ground)).toEqual(Array(4).fill('popover'))
  expect(button('Zoom out').disabled).toBe(true)
  expect(ground(button('Zoom out'))).toBe('fill')
})
