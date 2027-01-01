// @vitest-environment jsdom
// What an answer shows of the files it saved once some are deleted from the Library (AnswerFiles.tsx). Ways it could fail, written first:
//  - a deleted picture is drawn, leaves a broken image, a file row or a Download, or takes another's place with it;
//  - the line miscounts, says "1 images", calls a video or a sheet an image, or shows when nothing is deleted;
//  - an answer whose every file is deleted shows nothing at all, so nobody knows it had any;
//  - a restore puts the picture somewhere else, or an answer with nothing deleted is drawn another way than before;
//  - a picture that's there but can't be read loses its file row;
//  - a choice that is the first thing to draw shows its results before they can be, or makes an answer opened later wait;
//  - pictures made for a page show above it as results, or can't be reached from the task at all.
import { TooltipProvider } from '@/components/ui/tooltip'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { TurnFile } from '../../../shared/contract/runs'
import { placesOf, type AnswerCall } from './made-images'

const { AnswerFiles } = await import('./AnswerFiles')
const { rivieraFiles } = await import('../../agent/demo-files')
const { agent } = await import('../../agent')
// The part's own lazy chunk, in before the first test draws it.
await (await import('./media-chunk')).mediaChunk.load()
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const files: TurnFile[] = rivieraFiles(1, 10).map(({ fileId, name, bytes, contentType, image }) => ({ turnId: 't_1', fileId, name, bytes, contentType, image }))
const call = (count: number, over: Partial<AnswerCall> = {}): AnswerCall => ({ call: 'demo_1', count, width: 1, height: 1, notMade: [], live: true, ...over })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  // jsdom has none: a video waits for its card to come near the screen.
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

/** An answer's own part, as the task draws it. */
const answer = async (saved: TurnFile[], calls: AnswerCall[] = [], live = false) => {
  await act(async () => { root.render(createElement(TooltipProvider, null, createElement(AnswerFiles, { files: saved, places: placesOf(saved, calls), live, phone: false, shownFileId: null, canWrite: true, onRetry: () => {} }))); await vi.dynamicImportSettled() })
}
const line = () => host.querySelector('[data-files-deleted]')?.textContent ?? null
const sheet: TurnFile = { turnId: 't_1', fileId: 'f_demoWeeklyNumbersCsv01', name: 'week.csv', bytes: 9, contentType: 'text/csv' }
const clip: TurnFile = { turnId: 't_1', fileId: 'f_demoJacketColoursMp401', name: 'clip.mp4', bytes: 9, contentType: 'video/mp4' }
const chart: TurnFile = { turnId: 't_1', fileId: 'f_demoRefundsByProduct01', name: 'chart.svg', bytes: 9, contentType: 'image/svg+xml' }
const gone = (f: TurnFile): TurnFile => ({ ...f, deleted: true })

test('a deleted picture leaves the answer with no picture, row or Download of its own, and one line counts it; a restore puts it back in its place', async () => {
  const calls = [call(4, { live: false })]
  const four = files.slice(0, 4)
  await answer(four, calls)
  const whole = host.innerHTML
  expect(line()).toBeNull()
  await answer([four[0]!, gone(four[1]!), four[2]!, gone(four[3]!)], calls)
  expect([...host.querySelectorAll('[data-output-image]')].map(i => i.getAttribute('src'))).toEqual([four[0]!, four[2]!].map(f => agent.taskFileUrl(f.fileId)))
  expect(host.querySelector('[data-file-card]')).toBeNull()
  for (const f of [four[1]!, four[3]!]) expect(host.innerHTML).not.toContain(f.name)
  expect(line()).toBe('2 images deleted')
  await answer(four, calls)
  expect(host.innerHTML).toBe(whole)
})

test('an answer whose every file is deleted has the line alone', async () => {
  await answer([gone(files[0]!)], [call(1, { live: false })])
  expect(host.textContent).toBe('1 image deleted')
  expect(host.querySelector('img, button, ol')).toBeNull()
})

test.each([
  [[gone(files[0]!), gone(files[1]!), gone(files[2]!)], '3 images deleted'],
  [[gone(sheet)], '1 file deleted'],
  [[gone(sheet), gone(clip)], '2 files deleted'],
  [[gone(sheet), gone(chart)], '1 image and 1 file deleted'],
  [[gone(files[0]!), gone(clip), gone(chart), gone(sheet), files[1]!], '2 images and 2 files deleted'],
] as const)('the line counts pictures and other files apart (%#: %s)', async (saved, words) => {
  await answer([...saved])
  expect(line()).toBe(words)
})

test("a picture that exists but can't be read keeps its file row, beside the line for a deleted one", async () => {
  await answer([files[0]!, gone(files[1]!)], [call(2, { live: false })])
  await act(async () => { host.querySelector('img')!.dispatchEvent(new Event('error')) })
  expect([...host.querySelectorAll('[data-file-card]')]).toHaveLength(1)
  expect(host.querySelector('[data-file-card]')!.textContent).toContain(files[0]!.name)
  expect(line()).toBe('1 image deleted')
})

test('the pictures made for a page are drafts in a row under its card, and pictures the agent chose stay above the cards', async () => {
  vi.spyOn(agent, 'taskFileUrl').mockImplementation(id => `/${id}`)
  const order = () => [...host.querySelectorAll('[data-file-card], [data-drafts], ol[aria-label="Images"]')].map(e => (e.hasAttribute('data-file-card') ? 'card' : e.hasAttribute('data-drafts') ? 'drafts' : 'images'))
  const material = files.slice(0, 2).map(f => ({ ...f, pick: 0 }))
  await answer([...material, sheet])
  expect(order()).toEqual(['card', 'drafts'])
  expect(host.querySelector('[data-drafts]')!.textContent).toContain('Show 2 drafts')
  act(() => root.unmount())
  root = createRoot(host)
  await answer([...material, { ...files[2]!, pick: 1 }, sheet])
  expect(order()).toEqual(['images', 'drafts', 'card'])
})

describe('a choice with nothing drawn before it', () => {
  const own = [{ ...chart, turnId: 't_1', pick: 1 }, { ...files[0]!, image: undefined, pick: 2 }]
  const shown = () => [...host.querySelectorAll('ol[aria-label="Images"] img')].map(i => i.getAttribute('alt'))
  let decoded: (() => void)[]
  beforeEach(() => { decoded = []; HTMLImageElement.prototype.decode = () => new Promise(r => { decoded.push(r) }) })

  test('the results wait until they can all be drawn, and come in together', async () => {
    await answer([], [], true)
    await answer(own, [], true)
    expect([shown(), decoded.length]).toEqual([[], 2])
    await act(async () => { decoded[0]!() })
    expect(shown()).toEqual([])
    await act(async () => { decoded[1]!() })
    expect(shown()).toEqual(own.map(f => f.name))
    expect(host.querySelectorAll('ol[aria-label="Images"] > .animate-step-in')).toHaveLength(2)
  })

  test.each([true, false])('an answer opened with its choice made shows it at once (still coming: %s)', async live => {
    await answer(own, [], live)
    expect([shown(), decoded.length]).toEqual([own.map(f => f.name), 0])
    expect(host.querySelector('.animate-step-in')).toBeNull()
  })
})
