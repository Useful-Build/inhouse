// @vitest-environment jsdom
// The pictures and videos under an answer (OutputMedia.tsx). Ways it could break, written first:
//  - a video reads its file before its card is near the screen (a long chat fetches every clip at once);
//  - the player misses the browser's controls, plays full screen on a phone, reads the whole file, or opens on a blank box;
//  - a file of another type gets a card here, or a video is asked for from the SVG preview route;
//  - a video the browser can't play stays as a broken box, or takes the picture next to it away;
//  - Enlarge opens the viewer on another file, leaves the card playing, or loses the second and size it had reached.
import { TooltipProvider } from '@/components/ui/tooltip'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { LargeMedia } from './ImageWindow'

const fake = vi.hoisted(() => ({ viewer: [] as { items: readonly unknown[]; index: number; onClose: () => void }[] }))
// The viewer is the lightbox library in its own chunk: here it is what it was handed.
vi.mock('./ImageWindow', () => ({ default: (p: { items: readonly unknown[]; index: number; onClose: () => void }) => { fake.viewer.push(p); return createElement('div', { 'data-viewer': '' }) } }))
const { OutputMedia } = await import('./OutputMedia')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await vi.importActual('./ImageWindow')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** jsdom has no IntersectionObserver: each one made is kept here, to say when its element comes near. */
const watchers: { el: Element | null; near: () => void }[] = []
class Watcher {
  private readonly entry: { el: Element | null; near: () => void }
  constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
    this.entry = { el: null, near: () => cb([{ isIntersecting: true }]) }
    watchers.push(this.entry)
  }
  observe(el: Element) { this.entry.el = el }
  disconnect() { this.entry.el = null }
}

// The demo's own saved files (agent/demo-files.ts): the demo client answers their addresses from its sample files.
const PNG = { fileId: 'f_demoJacketShotPng00001', name: 'jacket.png', contentType: 'image/png', src: '/library/trail-shell-jacket.png' }
const SVG = { fileId: 'f_demoRefundsByProduct01', name: 'chart.svg', contentType: 'image/svg+xml', src: '/library/refunds-by-product.svg' }
const MP4 = { fileId: 'f_demoJacketColoursMp401', name: 'clip.mp4', contentType: 'video/mp4', src: '/library/trail-shell-jacket-colours.mp4' }
const WEBM = { fileId: 'f_demoJacketColoursWebm1', name: 'clip.webm', contentType: 'video/webm', src: '/library/trail-shell-jacket-colours.webm' }
const CSV = { fileId: 'f_demoWeeklyNumbersCsv01', name: 'numbers.csv', contentType: 'text/csv', src: '/library/weekly-numbers.csv' }
/** A video type the app doesn't play, under a file the demo does serve. */
const MOV = { ...MP4, name: 'clip.mov', contentType: 'video/quicktime' }

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const pause = vi.fn()
beforeEach(() => {
  watchers.length = 0; fake.viewer.length = 0; pause.mockReset()
  vi.stubGlobal('IntersectionObserver', Watcher)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const render = (files: { fileId: string; name: string; contentType: string }[]) =>
  act(() => root.render(createElement(TooltipProvider, null, createElement(OutputMedia, { files }))))
const figures = () => [...host.querySelectorAll('[data-output-figure]')]
const videos = () => [...host.querySelectorAll<HTMLVideoElement>('[data-output-video]')]
const comeNear = (name: string) => act(() => { for (const w of watchers) if (w.el?.closest('[data-output-figure]')?.textContent?.includes(name)) w.near() })
const settle = () => act(async () => { await vi.dynamicImportSettled() })

test('a picture and a video each get a card; a file of another type gets none', async () => {
  render([PNG, CSV, MOV, WEBM])
  expect(figures()).toHaveLength(2)
  // Two pictures share the grid (PictureGrid.tsx), each a tile of its own.
  render([PNG, CSV, SVG, MOV, WEBM])
  await settle()
  expect(host.querySelectorAll('[data-picture="ready"]')).toHaveLength(2)
  expect(figures()).toHaveLength(1)
  expect([...host.querySelectorAll<HTMLImageElement>('[data-output-image]')].map(i => i.getAttribute('src'))).toEqual([PNG.src, SVG.src])
  expect(host.textContent).not.toContain('numbers.csv')
  expect(host.textContent).not.toContain('clip.mov')
})

test('a video asks for nothing until its card is near; then it is a player on its first frame that reads its opening only', () => {
  render([MP4, WEBM])
  expect(videos()).toHaveLength(0)
  expect(figures()).toHaveLength(2)
  comeNear('clip.webm')
  expect(videos().map(v => v.getAttribute('aria-label'))).toEqual(['clip.webm'])
  const v = videos()[0]!
  expect(v.getAttribute('src')).toBe(`${WEBM.src}#t=0.001`)
  expect(v.controls).toBe(true)
  expect(v.playsInline).toBe(true)
  expect(v.preload).toBe('metadata')
  expect(v.autoplay).toBe(false)
  comeNear('clip.mp4')
  expect(videos().map(x => x.getAttribute('src'))).toEqual([`${MP4.src}#t=0.001`, `${WEBM.src}#t=0.001`])
})

test("a video the browser can't play is left out, and the cards beside it stay", () => {
  render([PNG, MP4, WEBM])
  comeNear('clip.mp4'); comeNear('clip.webm')
  act(() => { videos()[0]!.dispatchEvent(new Event('error')) })
  expect(figures().map(f => f.querySelector('figcaption')?.textContent)).toEqual(['jacket.png', expect.stringContaining('clip.webm')])
  expect(videos().map(v => v.getAttribute('aria-label'))).toEqual(['clip.webm'])
})

test('Enlarge on a video stops its card and opens the viewer on it, at the second and size it had reached', async () => {
  render([PNG, MP4, WEBM])
  comeNear('clip.webm')
  const v = videos()[0]!
  Object.defineProperties(v, { videoWidth: { value: 720 }, videoHeight: { value: 900 }, currentTime: { value: 4.25 } })
  act(() => { host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge clip.webm"]')!.click() })
  await settle()
  expect(pause).toHaveBeenCalledTimes(1)
  const shown = fake.viewer.at(-1)!
  expect(shown.index).toBe(2)
  const items = shown.items as LargeMedia[]
  expect(items.map(m => [m.kind, m.name, m.src])).toEqual([
    ['image', 'jacket.png', PNG.src], ['video', 'clip.mp4', MP4.src], ['video', 'clip.webm', WEBM.src],
  ])
  expect(items[2]).toMatchObject({ contentType: 'video/webm', width: 720, height: 900, at: 4.25 })
  // The clip that wasn't enlarged carries no place of its own.
  expect(items[1]).not.toHaveProperty('at')
  act(() => shown.onClose())
  expect(host.querySelector('[data-viewer]')).toBeNull()
})

test('a click on a picture opens the viewer on that picture, an SVG marked as one', async () => {
  render([PNG, SVG])
  await settle()
  act(() => { host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge chart.svg"]')!.click() })
  await settle()
  const shown = fake.viewer.at(-1)!
  expect(shown.index).toBe(1)
  expect((shown.items as LargeMedia[]).map(m => m.kind)).toEqual(['image', 'svg'])
})
