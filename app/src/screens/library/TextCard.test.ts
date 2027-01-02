// @vitest-environment jsdom
// A text file's gallery card reads its own text. Ways it could break, written down first: every card of a big Library
// reads at once, or reads far from the view; a fast scroll leaves the cards on screen waiting behind the ones passed; a
// list read again blanks a drawn card or reads it twice; a failed read shows an error, moves the card or is never tried
// again; a list that still carries the text (a Worker from before, an upload's answer) is read a second time.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { LibraryFile } from '../../agent'
import { agent } from '../../agent'
import { GalleryCard } from './GalleryCard'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** Every observer alive, by the tile it watches: `scroll` says which cards are near the view. */
let watching: { el: Element; tell: IntersectionObserverCallback }[] = []
class FakeObserver {
  readonly tell: IntersectionObserverCallback
  constructor(tell: IntersectionObserverCallback) { this.tell = tell }
  observe(el: Element) { watching.push({ el, tell: this.tell }) }
  disconnect() { watching = watching.filter(w => w.tell !== this.tell) }
}
interface Read { id: string; range: string | null; signal: AbortSignal; answer: (r: Response) => void }
let reads: Read[] = []
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  watching = []
  reads = []
  vi.stubGlobal('IntersectionObserver', FakeObserver)
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => new Promise<Response>((answer, fail) => {
    const signal = init.signal!
    signal.addEventListener('abort', () => fail(signal.reason as Error))
    reads.push({ id: url.split('/')[3]!, range: new Headers(init.headers).get('range'), signal, answer })
  }))
  vi.spyOn(agent, 'fileDownloadUrl').mockImplementation(id => `/api/library/${id}/download`)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

let n = 0
/** Ids no other test used: a text is kept for the visit. */
const newIds = (count: number) => Array.from({ length: count }, () => `f_${++n}`)
const file = (id: string, o: Partial<LibraryFile> = {}) => ({ id, name: `${id}.md`, type: 'MD', kind: 'documents', place: 'chats', from: 'Task: Notes', by: 'Inhouse agent', madeByAgent: true,
  size: '20 B', at: { ms: 1, iso: '2026-01-01T00:00:00.000Z' }, rev: 1, ...o }) as unknown as LibraryFile
const show = (files: LibraryFile[]) => act(() => root.render(createElement(TooltipProvider, null, files.map(f => createElement(GalleryCard, { key: f.id, file: f, selecting: false, on: false, menu: null })))))
const tile = (id: string) => host.querySelector(`[data-file-id="${id}"] [data-tile]`)!
const scroll = (near: (id: string) => boolean) => act(async () => {
  for (const { el, tell } of [...watching]) tell([{ isIntersecting: near(el.closest('[data-file-id]')!.getAttribute('data-file-id')!) } as IntersectionObserverEntry], {} as IntersectionObserver)
})
const answer = (r: Read, body: string, status = 206) => act(async () => {
  r.answer(new Response(body, { status, headers: { 'Content-Range': `bytes 0-${body.length - 1}/${body.length}` } }))
  for (let i = 0; i < 20; i++) await Promise.resolve()
})

test('reads only the cards near the view, their first 16 KB, six at a time', async () => {
  const ids = newIds(40)
  show(ids.map(id => file(id)))
  expect(reads).toHaveLength(0)
  await scroll(id => ids.indexOf(id) < 10)
  expect(reads.map(r => r.id)).toEqual(ids.slice(0, 6))
  expect(new Set(reads.map(r => r.range))).toEqual(new Set(['bytes=0-16383']))
  await answer(reads[0]!, '# Friday email')
  expect(tile(ids[0]!).textContent).toContain('Friday email')
  expect(tile(ids[0]!).textContent).not.toContain('#')
  expect(reads.map(r => r.id)).toEqual(ids.slice(0, 7))
})

test('a card scrolled away before its text came gives its place to the ones on screen', async () => {
  const ids = newIds(60)
  show(ids.map(id => file(id)))
  await scroll(id => ids.indexOf(id) < 50)
  await scroll(id => ids.indexOf(id) >= 50)
  expect(reads.slice(0, 6).every(r => r.signal.aborted)).toBe(true)
  expect(reads.slice(6).map(r => r.id)).toEqual(ids.slice(50, 56))
})

test('a list read again, or a scroll away and back, keeps a drawn card and reads it once', async () => {
  const [id] = newIds(1) as [string]
  show([file(id)])
  await scroll(() => true)
  show([file(id)])
  expect(reads).toHaveLength(1)
  await answer(reads[0]!, 'Kept words')
  await scroll(() => false)
  expect(tile(id).textContent).toContain('Kept words')
  await scroll(() => true)
  show([file(id)])
  expect(tile(id).textContent).toContain('Kept words')
  expect(reads).toHaveLength(1)
})

test("a text that can't be read shows the type's icon, and is tried again the next time the card comes near", async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const check = vi.spyOn(agent, 'checkLibraryFile').mockResolvedValue()
  const [id] = newIds(1) as [string]
  show([file(id)])
  await scroll(() => true)
  // The waiting card is the drawn sheet's box, in a tile whose size the text never sets.
  const blank = tile(id).querySelector('.bg-paper')!.className
  await answer(reads[0]!, 'nope', 404)
  expect(tile(id).textContent).not.toContain('nope')
  expect(tile(id).querySelector('[data-sheet="drawn"]')).toBeNull()
  // The icon's own, narrower sheet, in the same tile.
  expect(tile(id).querySelector('.bg-paper')!.className).not.toBe(blank)
  expect(warn).toHaveBeenCalledTimes(1)
  // The client knows whether it was the sign-in that ended.
  expect(check.mock.calls).toEqual([[id]])
  await scroll(() => false)
  await scroll(() => true)
  expect(reads).toHaveLength(2)
  await answer(reads[1]!, 'Here now')
  expect(tile(id).textContent).toContain('Here now')
  for (const box of blank.split(' ').filter(c => /^(absolute|inset|top|-bottom)/.test(c))) expect(tile(id).querySelector('[data-sheet="drawn"]')!.classList).toContain(box)
})

test('a file whose text came with it is drawn with no read, and stays drawn when the next list leaves it out', async () => {
  const [id] = newIds(1) as [string]
  show([file(id, { text: 'From the list' })])
  await scroll(() => true)
  show([file(id)])
  expect(tile(id).textContent).toContain('From the list')
  expect(reads).toHaveLength(0)
})
