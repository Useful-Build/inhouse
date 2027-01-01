// @vitest-environment jsdom
// The grid of an answer's pictures (PictureGrid.tsx, through OutputMedia.tsx). Ways it can fail, written first:
//  - the window light goes before its picture can be drawn, stays for ever, or opens on a tile that isn't ready;
//  - a picture that arrives takes another's tile away and with it the focus on it;
//  - a tile that failed says nothing, offers Retry where the person can't write, or asks for another picture's number;
//  - a control has no name of its own; Edit or Download acts on another picture;
//  - a rule of the app's stylesheet, meant for something else, leaves Edit's word unseen;
//  - one that can't be made holds a tall empty tile, or the others lose their numbers when it leaves the grid;
//  - where image making isn't set up nobody reads who can fix it, a Member is told an Admin can turn it on (it is on), or is offered the Admin's link;
//  - a tool's one picture is laid out another way, or its file shows a second time beside it;
//  - ten pictures don't fold, or a folded one can't be reached;
//  - with less motion asked for, a picture waits for a light that never opens.
import { TooltipProvider } from '@/components/ui/tooltip'
import { act, createElement } from 'react'
import postcss from 'postcss'
// @ts-expect-error node types are not in the app tsconfig; this test only reads the stylesheet.
import { readFileSync } from 'node:fs'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { TurnFile } from '../../../shared/contract/runs'
import { SUPPORT_LINE } from '../../../shared/support-contact'
import type { LargeMedia } from './ImageWindow'
import { placesOf, type AnswerCall } from './made-images'

vi.hoisted(() => { window.matchMedia = (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia })
const fake = vi.hoisted(() => ({ viewer: [] as { items: readonly unknown[]; index: number }[] }))
vi.mock('./ImageWindow', () => ({ default: (p: { items: readonly unknown[]; index: number }) => { fake.viewer.push(p); return null } }))
const { OutputMedia } = await import('./OutputMedia')
const { AnswerFiles } = await import('./AnswerFiles')
const { rivieraFiles } = await import('../../agent/demo-files')
const { agent } = await import('../../agent')
const { useUi } = await import('../../state/store')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const files: TurnFile[] = rivieraFiles(1, 10).map(({ fileId, name, bytes, contentType, image }) => ({ turnId: 't_1', fileId, name, bytes, contentType, image }))
const call = (count: number, over: Partial<AnswerCall> = {}): AnswerCall => ({ call: 'demo_1', count, width: 1, height: 1, notMade: [], live: true, ...over })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let decoded: (() => void)[]
let less: boolean
beforeEach(() => {
  vi.useFakeTimers()
  decoded = []; less = false; fake.viewer.length = 0
  vi.stubGlobal('matchMedia', () => ({ matches: less }))
  HTMLImageElement.prototype.decode = () => new Promise(r => { decoded.push(r) })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

const edited: string[] = [], retried: string[] = []
const render = async (shown: TurnFile[], calls: AnswerCall[], canWrite = true) => {
  const on = canWrite ? { onEdit: (f: { fileId: string }) => { edited.push(f.fileId) }, onRetry: (w: string) => { retried.push(w) } } : {}
  await act(async () => { root.render(createElement(TooltipProvider, null, createElement(OutputMedia, { files: shown, places: placesOf(shown, calls), downloads: true, ...on }))); await vi.dynamicImportSettled() })
}
const tiles = () => [...host.querySelectorAll<HTMLElement>('ol > li')]
const states = () => tiles().map(t => `${t.dataset.picture}${t.dataset.arriving ? ' arriving' : ''}${t.querySelector('[data-light]') ? ' light' : ''}`)
const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)

test('the window light opens onto a picture once it can be drawn, in any order, and the other tiles stay as they are', async () => {
  await render([], [call(3)])
  expect(states()).toEqual(['waiting light', 'waiting light', 'waiting light'])
  expect(tiles()[0]!.textContent).toBe('Making image 1')
  const before = tiles()
  await render([files[2]!], [call(3)])
  // Its bytes are still coming: nothing blank under a light that opens.
  expect(states()).toEqual(['waiting light', 'waiting light', 'waiting light'])
  await act(async () => { decoded[0]!() })
  expect(states()).toEqual(['waiting light', 'waiting light', 'waiting arriving light'])
  await act(async () => { vi.advanceTimersByTime(820) })
  expect(states()).toEqual(['waiting light', 'waiting light', 'ready'])
  await render([files[2]!, files[0]!], [call(3)])
  expect(tiles()).toEqual(before)
})

test('with less motion asked for, the picture is simply there', async () => {
  less = true
  await render([], [call(1)])
  await render([files[0]!], [call(1)])
  await act(async () => { decoded[0]!() })
  expect(states()).toEqual(['ready'])
})

test('an answer opened later shows its pictures at once, with no window light', async () => {
  await render(files.slice(0, 2), [call(2, { live: false })])
  expect(states()).toEqual(['ready', 'ready'])
})

test('a tile that failed says why, and Retry asks for that one, only where the person can write', async () => {
  const failed = call(3, { live: false, notMade: [{ n: 2, name: 'riviera-prints-7c1e41-2', why: 'late' }] })
  await render([files[0]!, files[2]!], [failed])
  expect(states()).toEqual(['ready', 'failed', 'ready'])
  expect(tiles()[1]!.textContent).toContain('This one took too long')
  act(() => { button('Retry image 2')!.click() })
  expect(retried).toEqual(['Try the image "riviera-prints-7c1e41-2" again.'])
  await render([files[0]!, files[2]!], [failed], false)
  expect(button('Retry image 2')).toBeNull()
  expect(button('Edit image 1')).toBeNull()
  expect(button(`Download ${files[0]!.name}`)).not.toBeNull()
})

const lines = () => [...host.querySelectorAll<HTMLElement>('ul[aria-label="Images not made"] > li')]
const miss = (n: number, why: 'setup' | 'key' | 'late') => ({ n, name: `riviera-prints-7c1e41-${n}`, why })

test("pictures that can't be made are one short line with no shape or Retry, not tiles", async () => {
  await render([], [call(2)])
  expect(states()).toEqual(['waiting light', 'waiting light'])
  await render([], [call(2, { notMade: [miss(1, 'setup'), miss(2, 'setup')] })])
  expect(host.querySelector('ol')).toBeNull()
  expect(lines().map(l => l.textContent)).toEqual([`!Image making isn't set up yet${SUPPORT_LINE}Open image settings`])
  expect(lines()[0]!.style.aspectRatio).toBe('')
  expect([...host.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Open image settings'])
})

test("a refused key says so, has no Retry and still leads to the model settings", async () => {
  await render([], [call(2, { notMade: [miss(1, 'key'), miss(2, 'key')] })])
  expect(host.querySelector('ol')).toBeNull()
  expect(lines().map(l => l.textContent)).toEqual([`!Muse's key was refused or has reached its limit. An Admin can switch Muse off in Settings > Models${SUPPORT_LINE}Open image settings`])
})

test("where image making isn't set up, the line says who to write to, and only an Admin's opens the setting", async () => {
  const unset = [call(1, { notMade: [miss(1, 'setup')] })]
  await render([], unset)
  await act(async () => { lines()[0]!.querySelector('button')!.click() })
  expect(useUi.getState()).toMatchObject({ page: 'settings', setTab: 'team-modes', setGroup: 'Image Models' })
  const me = agent.me()!
  const member = { ...me, role: 'member' as const, can: { ...me.can, editBrandSettings: false } }
  vi.spyOn(agent, 'me').mockImplementation(() => member)
  act(() => root.unmount())
  root = createRoot(host)
  await render([], unset)
  expect(lines()[0]!.textContent).toBe(`!Image making isn't set up yet${SUPPORT_LINE}`)
  expect(host.querySelector('button')).toBeNull()
})

test('beside other pictures each one that can\'t be made is its own line; a retryable failure keeps its tile and number', async () => {
  retried.length = 0
  await render([files[0]!], [call(4, { live: false, notMade: [miss(2, 'setup'), miss(3, 'late'), miss(4, 'setup')] })])
  expect(states()).toEqual(['ready', 'failed'])
  expect(tiles()[1]!.style.aspectRatio).toBe('1 / 1')
  act(() => { button('Retry image 3')!.click() })
  expect(retried).toEqual(['Try the image "riviera-prints-7c1e41-3" again.'])
  // What to do about it is said once.
  expect(lines().map(l => l.textContent!.includes(SUPPORT_LINE))).toEqual([true, false])
})

test('with two calls in one answer, Retry names the picture of the call it failed in, not its number in the grid', async () => {
  retried.length = 0
  const other = call(2, { call: 'demo_2', live: false, notMade: [{ n: 1, name: 'beach-9f02aa-1', why: 'late' }] })
  await render(files.slice(0, 3), [call(3, { live: false }), other])
  act(() => { button('Retry image 4')!.click() })
  expect(retried).toEqual(['Try the image "beach-9f02aa-1" again.'])
})

test("the word on Edit is there, and no rule of the app's stylesheet starts it out unseen", async () => {
  await render(files.slice(0, 1), [call(1, { live: false })])
  const word = [...button('Edit image 1')!.querySelectorAll('span')].find(s => s.textContent === 'Edit')!
  // jsdom doesn't lay out the app's stylesheet, so its own rules that hide from the start are matched by selector.
  const hiding: string[] = []
  postcss.parse(readFileSync('src/index.css', 'utf8')).walkDecls('opacity', d => {
    const rule = d.parent as postcss.Rule
    if (d.value === '0' && rule.parent?.type === 'root') hiding.push(rule.selector)
  })
  expect(hiding).not.toHaveLength(0)
  expect(hiding.filter(selector => word.matches(selector))).toEqual([])
})

test('each tile opens, edits and downloads its own picture, and the viewer says its shape and its model', async () => {
  await render(files.slice(0, 3), [call(3, { live: false })])
  expect([...tiles()[1]!.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))).toEqual([`Enlarge ${files[1]!.name}`, 'Edit image 2', `Download ${files[1]!.name}`])
  act(() => { button('Edit image 2')!.click() })
  expect(edited).toEqual([files[1]!.fileId])
  await act(async () => { button(`Enlarge ${files[1]!.name}`)!.click(); await vi.dynamicImportSettled() })
  const shown = fake.viewer.at(-1)!
  expect(shown.index).toBe(1)
  expect((shown.items as LargeMedia[]).map(m => [m.name, m.note])).toEqual(files.slice(0, 3).map(f => [f.name, '1:1 · Muse Image 2.0']))
})

test('ten pictures fold to the first ones and a strip of the rest, and Show all opens them', async () => {
  await render(files, [call(10, { live: false })])
  const list = host.querySelector('ol')!
  expect(list.hasAttribute('data-folded')).toBe(true)
  expect(host.querySelectorAll('.picture-strip > *')).toHaveLength(6)
  const more = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Show all 10'))!
  expect(more.getAttribute('aria-expanded')).toBe('false')
  act(() => { more.click() })
  expect(list.hasAttribute('data-folded')).toBe(false)
  expect(more.textContent).toContain('Show less')
  expect(more.getAttribute('aria-expanded')).toBe('true')
})

test("a tool's one picture is a card alone in the grid, with its Download on it and nothing beside it", async () => {
  // Drawn by the answer's own part, so a second card or Download for the same file would show here too.
  const photo: TurnFile = { turnId: 't_1', fileId: 'f_demoJacketShotPng00001', name: 'jacket.png', bytes: 2048, contentType: 'image/png' }
  await act(async () => { root.render(createElement(TooltipProvider, null, createElement(AnswerFiles, { files: [photo], places: [], live: false, phone: false, shownFileId: null, canWrite: true, onRetry: () => {} }))); await vi.dynamicImportSettled() })
  expect(states()).toEqual(['ready'])
  expect(host.querySelector('ol')!.hasAttribute('data-single')).toBe(true)
  expect([...tiles()[0]!.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))).toEqual(['Enlarge jacket.png', 'Edit image 1', 'Download jacket.png'])
  expect(host.querySelectorAll('button')).toHaveLength(3)
  expect(host.querySelector('[data-output-figure], [data-file-card]')).toBeNull()
})

test("a picture that can't be read goes, and the rest stay", async () => {
  await render(files.slice(0, 2), [call(2, { live: false })])
  act(() => { tiles()[0]!.querySelector('img')!.dispatchEvent(new Event('error')) })
  expect(tiles()).toHaveLength(1)
  expect(button(`Enlarge ${files[1]!.name}`)).not.toBeNull()
})

test("a made SVG opens in the viewer as one, from the address that shows it safely, so it's drawn at its own shape", async () => {
  const mark = { ...files[0]!, fileId: 'f_demoRefundsByProduct01', name: 'a-leaf-mark.svg', contentType: 'image/svg+xml' }
  await render([mark, files[1]!], [call(2)])
  await act(async () => { button('Enlarge a-leaf-mark.svg')!.click(); await vi.dynamicImportSettled() })
  const items = fake.viewer.at(-1)!.items as LargeMedia[]
  expect(items.map(m => m.kind)).toEqual(['svg', 'image'])
  expect(items[0]!.src).toBe(agent.filePreviewUrl(mark.fileId))
})

const chart: TurnFile = { turnId: 't_1', fileId: 'f_demoRefundsByProduct01', name: 'refunds-by-product.svg', bytes: 2020, contentType: 'image/svg+xml' }
const copy: TurnFile = { turnId: 't_1', fileId: 'f_demoJacketShotPng00001', name: 'jacket.png', bytes: 2048, contentType: 'image/png' }
const clip: TurnFile = { turnId: 't_1', fileId: 'f_demoJacketColoursMp401', name: 'clip.mp4', bytes: 2048, contentType: 'video/mp4' }
/** An answer as the chat draws it, which decides from whether the person can write in the task. */
const answer = async (shown: TurnFile[], canWrite: boolean) => {
  await act(async () => { root.render(createElement(TooltipProvider, null, createElement(AnswerFiles, { files: shown, places: placesOf(shown, []), live: false, phone: false, shownFileId: null, canWrite, onRetry: () => {} }))); await vi.dynamicImportSettled() })
}
const enlarge = async (name: string) => {
  await act(async () => { button(`Enlarge ${name}`)!.click(); await vi.dynamicImportSettled() })
  return fake.viewer.at(-1)!.items as LargeMedia[]
}

test('a saved picture has Edit in the grid and in the viewer, as a made one does, and a video has none', async () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  edited.length = 0
  await render([files[0]!, chart, copy, clip], [call(1, { live: false })])
  expect([...tiles().map(t => t.querySelector('button[aria-label^="Edit "]')?.getAttribute('aria-label'))]).toEqual(['Edit image 1', 'Edit image 2', 'Edit image 3'])
  act(() => { button('Edit image 2')!.click() })
  const items = await enlarge(chart.name)
  expect(items.map(m => [m.kind, m.edit !== undefined])).toEqual([['image', true], ['svg', true], ['image', true], ['video', false]])
  act(() => { items[2]!.edit!() })
  expect(edited).toEqual([chart.fileId, copy.fileId])
})

test('pressing Edit on a saved picture attaches it to the next message', async () => {
  vi.spyOn(agent, 'downloadFile').mockResolvedValue({ name: copy.name, blob: new Blob(['x'], { type: 'image/png' }) })
  useUi.setState({ atts: [] })
  await answer([copy], true)
  await act(async () => { button('Edit image 1')!.click() })
  expect(useUi.getState().atts.map(a => a.name)).toEqual([copy.name])
})

test("where the person can't write, no picture has Edit, in the grid or the viewer", async () => {
  await answer([files[0]!, chart], false)
  expect(host.querySelector('button[aria-label^="Edit "]')).toBeNull()
  expect((await enlarge(chart.name)).map(m => m.edit)).toEqual([undefined, undefined])
  expect(button(`Download ${chart.name}`)).not.toBeNull()
})

test('Edit is there without a pointer on the picture: nothing hides it until then', async () => {
  await render([files[0]!, copy], [call(1, { live: false })])
  const edit = button('Edit image 2')!
  expect(edit.className).not.toMatch(/(^|[\s:])(opacity-0|invisible|hidden)(\s|$)/)
  // jsdom lays out no stylesheet, so the grid's own rules that hide something are matched by selector, up the tree.
  const hiding: string[] = []
  postcss.parse(readFileSync('src/screens/chat/picture-grid.css', 'utf8')).walkDecls(/^(opacity|visibility|display)$/, d => {
    const rule = d.parent as postcss.Rule
    if (['0', 'hidden', 'none'].includes(d.value) && rule.parent?.type === 'root') hiding.push(rule.selector)
  })
  for (let el: Element | null = edit; el !== null && el !== host; el = el.parentElement) expect(hiding.filter(s => !s.includes('::') && el!.matches(s))).toEqual([])
})
