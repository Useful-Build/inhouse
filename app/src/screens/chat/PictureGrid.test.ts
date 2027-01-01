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
//  - with less motion asked for, a picture waits for a light that never opens;
//  - past ten, the strip keeps showing the same pictures, so nobody sees the new ones;
//  - the agent's choice changes the grid twice, or before its results can be drawn, or never when one can't be; a draft or a
//    picture nobody asked to move fades; an answer opened later moves; the drafts can't be reached or what's open closes;
//  - a result loaded during the wait is let go before the change, or asked for twice, so its tile comes up blank;
//  - whoever is on a picture by keyboard is thrown back to the top of the page when it moves; a drafts row already there fades again;
//  - a picture the agent's code saved, chosen as a result, is drawn smaller than the drafts it replaces;
//  - the viewer closes on a picture that's still there, or opens by itself when one is restored.
import { TooltipProvider } from '@/components/ui/tooltip'
import { act, createElement } from 'react'
import postcss from 'postcss'
// @ts-expect-error node types are not in the app tsconfig; this test only reads the stylesheet.
import { readFileSync } from 'node:fs'
// @ts-expect-error as above: only to have unused pictures collected on demand.
import { setFlagsFromString } from 'node:v8'
// @ts-expect-error as above.
import { runInNewContext } from 'node:vm'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { TurnFile } from '../../../shared/contract/runs'
import { SUPPORT_LINE } from '../../../shared/support-contact'
import type { LargeMedia } from './ImageWindow'
import { placesOf, type AnswerCall } from './made-images'

vi.hoisted(() => { window.matchMedia = (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia })
const fake = vi.hoisted(() => ({ viewer: [] as { items: readonly unknown[]; index: number; onShown?: (index: number) => void; onClose: () => void }[] }))
vi.mock('./ImageWindow', () => ({ default: (p: (typeof fake.viewer)[number]) => { fake.viewer.push(p); return createElement('div', { 'data-viewer': '' }) } }))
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
const copy2: TurnFile = { ...copy, fileId: 'f_demoWeeklyNumbersCsv01' }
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

describe('once the agent chose its results', () => {
  const pick = (f: TurnFile, n: number): TurnFile => ({ ...f, pick: n })
  /** Ten made, the results in this order (by place, from 1) and the rest drafts. */
  const chose = (order: number[], of = files): TurnFile[] => of.map((f, i) => pick(f, order.indexOf(i + 1) + 1))
  const calls = [call(10, { live: false })]
  const names = (list: string) => [...host.querySelectorAll(`ol[aria-label="${list}"] > li`)].map(t => t.querySelector('img')?.alt.match(/-(\d+)\.webp$/)?.[1] ?? t.getAttribute('data-picture'))
  const fading = () => [...host.querySelectorAll('.animate-step-in')].map(e => (e.hasAttribute('data-drafts') ? 'drafts' : e.querySelector('img')!.alt.match(/-(\d+)\.webp$/)![1]))
  const row = () => host.querySelector<HTMLButtonElement>('[data-drafts] > button')
  // jsdom never says :focus-visible. These tests are the keyboard's, where a browser says it of whatever has the focus.
  beforeEach(() => {
    const matches = Element.prototype.matches
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, s: string) { return s === ':focus-visible' ? this === document.activeElement : matches.call(this, s) })
  })
  const press = (b: HTMLElement | null | undefined) => act(async () => { b!.click(); await vi.dynamicImportSettled() })
  const showAll = () => [...host.querySelectorAll('button')].find(b => /^Show all/.test(b.textContent ?? ''))
  /** Every result not drawn yet can be now. */
  const draw = () => act(async () => { decoded.splice(0).forEach(d => d()) })
  const ORDER = [1, 7, 9, 4]
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) { return (this.isConnected && !this.closest('[data-folded] > :nth-child(n+7)') ? [new DOMRect()] : []) as unknown as DOMRectList })
  })

  test('the grid keeps what it shows until every result can be drawn, then changes once: in order, the rest in the drafts row', async () => {
    await render(files, calls)
    const before = host.innerHTML
    await render(chose(ORDER), calls)
    expect(host.innerHTML).toBe(before)
    await act(async () => { decoded.slice(1).forEach(d => d()) })
    expect(host.innerHTML, 'one result still to come').toBe(before)
    await draw()
    expect(names('Images')).toEqual(['1', '7', '9', '4'])
    expect(row()!.textContent).toContain('Show 6 drafts')
    expect(host.querySelector('ol[aria-label="Drafts"]')).toBeNull()
    // The first and the fourth were in their spots already.
    expect(fading()).toEqual(['7', '9', 'drafts'])
    for (const e of host.querySelectorAll('.animate-step-in')) expect(e.className).toContain('motion-reduce:animate-none')
  })

  test('a result that never loads holds the grid for 2 seconds at most, and what comes meanwhile waits for the one change', async () => {
    await render(files, calls)
    const before = host.innerHTML
    await render(chose(ORDER), calls)
    await render([...chose(ORDER), { ...files[0]!, image: undefined, fileId: 'f_demoJacketShotPng00001', name: 'late-11.webp' }], calls)
    await act(async () => { vi.advanceTimersByTime(1900) })
    expect(host.innerHTML).toBe(before)
    await act(async () => { vi.advanceTimersByTime(100) })
    expect(names('Images')).toEqual(['1', '7', '9', '4', '11'])
  })

  test('a second choice settles once more, moving only what changed; the same choice told again moves nothing', async () => {
    await render(files, calls)
    await render(chose(ORDER), calls)
    await draw()
    const settled = tiles()
    await render(chose(ORDER), calls)
    expect(tiles()).toEqual(settled)
    await render(chose([1, 7, 3, 4]), calls)
    expect(names('Images')).toEqual(['1', '7', '9', '4'])
    await draw()
    expect(names('Images')).toEqual(['1', '7', '3', '4'])
    expect([0, 1, 3].map(i => tiles()[i])).toEqual([0, 1, 3].map(i => settled[i]))
  })

  /** Every picture loaded out of sight from here on, held weakly, so what nothing else holds can go. */
  const loads = () => {
    const made: { src: () => string | undefined; ref: WeakRef<HTMLImageElement> }[] = []
    const Real = Image
    vi.stubGlobal('Image', class extends Real { constructor() { super(); const ref = new WeakRef<HTMLImageElement>(this); made.push({ ref, src: () => ref.deref()?.getAttribute('src') ?? undefined }) } })
    return made
  }
  const collect = async () => {
    setFlagsFromString('--expose-gc')
    // A picture read in this task is kept to its end, so the collection is in the next one.
    await new Promise<void>(next => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); next() }; c.port2.postMessage(null) })
    ;(runInNewContext('gc') as () => void)()
  }

  test('the results loaded during the wait are held until the grid has drawn them, and then let go', async () => {
    const made = loads()
    await render(files, calls)
    await render(chose(ORDER), calls)
    expect(made).toHaveLength(4)
    await act(async () => { decoded.splice(1).forEach(d => d()) })
    await collect()
    expect(made.map(m => m.ref.deref() !== undefined), 'one still to come, the others loaded').toEqual([true, true, true, true])
    await draw()
    expect(names('Images')).toEqual(['1', '7', '9', '4'])
    await collect()
    expect(made.map(m => m.ref.deref() !== undefined)).toEqual([false, false, false, false])
  })

  test('another choice during the wait loads only the results that are new to it', async () => {
    vi.spyOn(agent, 'taskFileUrl').mockImplementation(id => `/${id}`)
    const made = loads()
    await render(files, calls)
    await render(chose(ORDER), calls)
    await render(chose([1, 7, 3, 4]), calls)
    expect(made.map(m => m.src())).toEqual([1, 7, 9, 4, 3].map(n => `/${files[n - 1]!.fileId}`))
    await draw()
    expect(names('Images')).toEqual(['1', '7', '3', '4'])
  })

  test('the keyboard stays on the same control of the same picture when it moves, and goes to the first result when it left for the closed drafts', async () => {
    const at = () => document.activeElement?.getAttribute('aria-label')
    await render(files, calls)
    button('Edit image 7')!.focus()
    await render(chose(ORDER), calls)
    await draw()
    expect(at()).toBe('Edit image 2')
    expect(document.activeElement!.closest('li')!.dataset.pictureFile).toBe(files[6]!.fileId)
    await render(chose([1, 9, 4]), calls)
    await draw()
    expect(at()).toBe(`Enlarge ${files[0]!.name}`)
    // One that didn't move keeps its element, and what's elsewhere on the page is left alone.
    const first = document.activeElement
    await render(chose([1, 4, 9]), calls)
    await draw()
    expect(document.activeElement).toBe(first)
    row()!.focus()
    await render(chose([9, 4, 1]), calls)
    await draw()
    expect(document.activeElement).toBe(row())
  })

  test.each([[7, 'moved into the fold'], [1, 'pushed into it without moving']])('a picture that is folded away after the choice (%i, %s) gives the keyboard to the first result', async n => {
    // jsdom lays nothing out: what the fold's rule hides (picture-grid.css) has no boxes.
    await render(files, calls)
    button(`Edit image ${n}`)!.focus()
    const order = [2, 3, 4, 5, 6, 8, n, 9]
    await render(chose(order), calls)
    await draw()
    expect(names('Images')).toEqual(order.map(String))
    expect(document.activeElement).toBe(button(`Enlarge ${files[1]!.name}`))
  })

  test('a mouse press the settle would strand moves no focus, so no tooltip opens by itself', async () => {
    await render(files, calls)
    const pressed = button('Edit image 7')!
    pressed.focus()
    // What a browser answers for a button focused by the mouse.
    const matches = Element.prototype.matches
    vi.spyOn(pressed, 'matches').mockImplementation(s => s !== ':focus-visible' && matches.call(pressed, s))
    await render(chose([2, 3, 4, 5, 6, 8, 7, 9]), calls)
    await draw()
    expect(document.activeElement?.getAttribute('aria-label') ?? null).not.toBe(`Enlarge ${files[1]!.name}`)
  })

  test("an answer whose only draft can't be read draws no drafts row, and a place that failed stays after the results", async () => {
    await render(chose([1]).slice(0, 2), [call(3, { live: false, notMade: [{ n: 3, name: 'riviera-prints-3', why: 'late' }] })])
    await draw()
    await act(async () => { row()!.click() })
    const draft = [...host.querySelectorAll<HTMLImageElement>('ol[aria-label="Drafts"] img')]
    expect(draft).toHaveLength(1)
    await act(async () => { draft[0]!.dispatchEvent(new Event('error')) })
    expect(row()).toBeNull()
    expect(host.querySelector('[data-picture="failed"]')).not.toBeNull()
  })

  test('with the drafts open, the keyboard follows a picture in among them', async () => {
    await render(files, calls)
    await press(showAll())
    button('Edit image 2')!.focus()
    await render(chose(ORDER), calls)
    await draw()
    expect(document.activeElement).toBe(button('Edit draft 1') ?? 'no such button')
    expect(document.activeElement!.closest('ol')!.getAttribute('aria-label')).toBe('Drafts')
  })

  test('a drafts row that was there before a choice stays as it is', async () => {
    await render(chose(ORDER), calls)
    await render(chose([1, 7, 3, 4]), calls)
    await draw()
    expect(fading()).toEqual(['3'])
  })

  test('an answer opened later is settled at once, with nothing fading', async () => {
    await render(chose(ORDER), calls)
    expect(names('Images')).toEqual(['1', '7', '9', '4'])
    expect(row()).not.toBeNull()
    expect(fading()).toEqual([])
    expect(decoded).toEqual([])
  })

  test('the drafts row opens and closes, and a draft opens large, edits and downloads as any picture, paged among the drafts', async () => {
    const failed = [call(10, { live: false }), { ...call(1, { live: false, notMade: [{ n: 1, name: 'beach-1', why: 'late' as const }] }), call: 'demo_2' }]
    await render(chose(ORDER), failed)
    expect([row()!.getAttribute('aria-expanded'), row()!.textContent]).toEqual(['false', expect.stringContaining('Show 6 draftsPictures made along the way')])
    await press(row())
    expect([row()!.getAttribute('aria-expanded'), row()!.textContent]).toEqual(['true', expect.stringContaining('Hide 6 drafts')])
    expect(row()!.getAttribute('aria-controls')).toBe(host.querySelector('ol[aria-label="Drafts"]')!.id)
    expect(names('Drafts')).toEqual(['2', '3', '5', '6', '8', '10', 'failed'])
    edited.length = 0; retried.length = 0
    await press(button('Edit draft 2'))
    await press(button('Retry draft 7'))
    // It takes its row's height: its own square, two tiles wide, would leave a hole beside it.
    expect(button('Retry draft 7')!.closest('li')!.style.aspectRatio).toBe('')
    expect([edited, retried]).toEqual([[files[2]!.fileId], ['Try the image "beach-1" again.']])
    expect(button(`Download ${files[2]!.name}`)).not.toBeNull()
    await press(button(`Enlarge ${files[2]!.name}`))
    expect([fake.viewer.at(-1)!.index, fake.viewer.at(-1)!.items.length]).toEqual([1, 6])
    await press(button(`Enlarge ${files[6]!.name}`))
    expect([fake.viewer.at(-1)!.index, fake.viewer.at(-1)!.items.length]).toEqual([1, 4])
    await press(row())
    expect(host.querySelector('ol[aria-label="Drafts"]')).toBeNull()
  })

  test('one draft is a draft, and the row goes when none is left', async () => {
    const two = files.slice(0, 2)
    await render(chose([2], two), [call(2, { live: false })])
    expect(row()!.textContent).toContain('Show 1 draftPictures')
    await render([{ ...pick(two[0]!, 0), deleted: true }, pick(two[1]!, 1)], [call(2, { live: false })])
    expect(row()).toBeNull()
  })

  test('with Show all open, the drafts start open, so nothing in view goes away', async () => {
    await render(files, calls)
    await press(showAll())
    await render(chose(ORDER), calls)
    await draw()
    expect([...names('Images'), ...names('Drafts')].sort()).toEqual(files.map((_, i) => String(i + 1)).sort())
  })

  test('the picture open large stays open through the settle, among its own once it is a draft', async () => {
    await render(files, calls)
    await press(button(`Enlarge ${files[1]!.name}`))
    await render(chose(ORDER), calls)
    await draw()
    const { items, index } = fake.viewer.at(-1)!
    expect([(items[index] as LargeMedia).name, items.length]).toEqual([files[1]!.name, 6])
    expect(host.querySelector('[data-viewer]')).not.toBeNull()
  })

  test("a chosen picture the agent's code saved is drawn at its own shape, filling its tile; one of no known size stays whole in a square", async () => {
    await render([{ ...copy, pick: 1, pixels: { width: 1200, height: 1500 } }, { ...chart, pick: 2 }, copy2], [])
    expect(tiles().map(t => [t.style.aspectRatio, t.hasAttribute('data-whole')])).toEqual([['1200 / 1500', false], ['', true], ['', true]])
  })
})

test.each([[7, [7]], [10, [7, 8, 9, 10]], [11, [8, 9, 10, 11]], [14, [11, 12, 13, 14]]])('of %i pictures, the strip beside Show all has the newest', async (count, wide) => {
  const many: TurnFile[] = rivieraFiles(1, count).map(({ fileId, name, bytes, contentType, image }) => ({ turnId: 't_1', fileId, name, bytes, contentType, image }))
  vi.spyOn(agent, 'taskFileUrl').mockImplementation(id => `/${id}`)
  await render(many, [call(10, { live: false })])
  const strip = [...host.querySelectorAll('.picture-strip > * > img')].map(i => many.findIndex(f => `/${f.fileId}` === i.getAttribute('src')) + 1)
  // A wide answer hides the first two (picture-grid.css): they're among the six large ones, or older.
  expect(strip.slice(2)).toEqual(wide)
  expect(strip).toHaveLength(Math.min(6, count - 4))
})

describe('the viewer follows the picture on screen', () => {
  const three = files.slice(0, 3)
  const gone = (...ns: number[]) => three.map((f, i) => (ns.includes(i + 1) ? { ...f, deleted: true as const } : f))
  const viewer = () => (host.querySelector('[data-viewer]') === null ? null : (fake.viewer.at(-1)!.items[fake.viewer.at(-1)!.index] as LargeMedia).name)
  const calls = [call(3, { live: false })]
  const open = async (n: number) => { await render(three, calls); await act(async () => { button(`Enlarge ${files[n - 1]!.name}`)!.click(); await vi.dynamicImportSettled() }) }

  test('it stays on the one paged to when the one it was opened on is deleted, and closes when that one goes', async () => {
    await open(1)
    act(() => { fake.viewer.at(-1)!.onShown!(1) })
    await render(gone(1), calls)
    expect(viewer()).toBe(files[1]!.name)
    await render(gone(1, 2), calls)
    expect(viewer()).toBeNull()
  })

  test('once it closed on a deleted picture, a restore opens nothing', async () => {
    await open(2)
    await render(gone(2), calls)
    expect(viewer()).toBeNull()
    await render(three, calls)
    expect(button(`Enlarge ${files[1]!.name}`)).not.toBeNull()
    expect(viewer()).toBeNull()
  })
})
