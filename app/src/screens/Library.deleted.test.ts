// @vitest-environment jsdom
// The Library's "Recently deleted" place over the app's real store and the demo's real agent, with the deleted list
// stood in by many files. Ways it could break, written first:
//  - Select all over 100 deleted files leaves Restore (or Delete, in a place of live files) enabled for a request the
//    client always refuses, and the refusal clears the pick;
//  - a refused Restore ends Select mode, so the person loses what they picked;
//  - a click on a deleted file opens the viewer for bytes the server answers 404 for;
//  - Restore sends files that weren't picked.
import { act, createElement } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { LibraryFile } from '../agent/types'

vi.mock('@/components/ui/tooltip', async () => {
  const { createElement: h, Fragment: F } = await import('react')
  const pass = ({ children }: { children?: ReactNode }) => h(F, null, children)
  return { TooltipProvider: pass, Tooltip: pass, TooltipTrigger: pass, TooltipContent: () => null }
})

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } })
vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }))

const { agent, demo } = await import('../agent')
const { useUi } = await import('../state/store')
const { Library } = await import('./Library')
const { fmtWhen } = await import('../lib/format')
const { display, nowOf } = await import('../state/display')
await (await import('../agent/mock-data')).libraryReady

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
const mount = async () => {
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(Library)))
}
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.restoreAllMocks(); location.hash = '' })
beforeEach(() => { store.clear(); demo!.reset(); useUi.getState().patch({ libraryView: 'list', phone: false }) })

const deletedFiles = (n: number): LibraryFile[] => {
  const base = agent.listFiles()[0]!
  return Array.from({ length: n }, (_, i) => ({ ...base, id: `f_del${String(i).padStart(4, '0')}`, name: `deleted-${i}.csv`, at: { ...base.at, ms: base.at.ms - i * 1000 } }))
}
// A button's text starts with its icon's name, so the bar's buttons are found by how their text ends, the rest by their label.
const button = (name: RegExp | string) => [...document.querySelectorAll('button')].find(b => { const n = b.getAttribute('aria-label') ?? b.textContent ?? ''; return typeof name === 'string' ? n === name : name.test(n) })
const inBar = (name: string) => [...(bar()?.querySelectorAll('button') ?? [])].find(b => b.textContent?.endsWith(name)) as HTMLButtonElement | undefined
const bar = () => document.querySelector('[role="toolbar"]')
// Its words carry the count when rows are hidden.
const selectAll = () => [...(bar()?.querySelectorAll('button') ?? [])].find(b => /Select all( \d+)?$/.test(b.textContent ?? ''))
const click = (el: Element | undefined) => { if (!el) throw new Error('no such button'); return act(async () => { (el as HTMLElement).click() }) }
/** Picks Recently deleted in the header's folder menu, as a person does with the keyboard. */
async function toDeleted() {
  const trigger = button(/^Where files came from: /)!
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  await click([...document.querySelectorAll('[role="menuitemradio"]')].find(i => i.textContent?.includes('Recently deleted')))
}
/** Mounts the Library over `n` deleted files, in the Recently deleted place with Select on. */
async function inDeleted(n: number) {
  vi.spyOn(agent, 'listDeletedFiles').mockReturnValue(deletedFiles(n))
  await mount()
  await toDeleted()
  await click(button('Select'))
}

describe('Select in Recently deleted', () => {
  test('Select all says the count only when some files are not showing', async () => {
    await inDeleted(20)
    expect(inBar('Select all 20')).toBeDefined()
    await click(button(/^Show all 20$/))
    expect(inBar('Select all')).toBeDefined()
  })
  test('100 files picked can be restored in one request', async () => {
    const restore = vi.spyOn(agent, 'restoreFiles').mockResolvedValue()
    await inDeleted(100)
    await click(selectAll())
    expect(bar()?.textContent).toContain('100 selected')
    expect(bar()?.textContent).not.toContain('at most')
    expect(inBar('Restore')!.disabled).toBe(false)
    await click(inBar('Restore'))
    expect(restore).toHaveBeenCalledOnce()
    expect(restore.mock.calls[0]![0]).toHaveLength(100)
  })
  test('101 files picked say the limit and can\'t be restored until one is let go', async () => {
    const restore = vi.spyOn(agent, 'restoreFiles').mockResolvedValue()
    await inDeleted(101)
    await click(selectAll())
    expect(bar()?.textContent).toContain('101 selected, 100 at most')
    expect(inBar('Restore')!.disabled).toBe(true)
    await click(inBar('Restore'))
    expect(restore).not.toHaveBeenCalled()
    // One let go: back to the limit.
    await click(document.querySelector('[data-file-id="f_del0000"]')!)
    expect(bar()?.textContent).toContain('100 selected')
    expect(inBar('Restore')!.disabled).toBe(false)
    await click(inBar('Restore'))
    expect(restore.mock.calls[0]![0]).toHaveLength(100)
    expect(restore.mock.calls[0]![0]).not.toContain('f_del0000')
  })
  test('a refused Restore keeps the pick and Select mode; a taken one ends them', async () => {
    const restore = vi.spyOn(agent, 'restoreFiles').mockRejectedValueOnce(new Error('refused')).mockResolvedValue()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await inDeleted(3)
    await click(selectAll())
    await click(inBar('Restore'))
    expect(bar()?.textContent).toContain('3 selected')
    await click(inBar('Restore'))
    expect(restore).toHaveBeenCalledTimes(2)
    expect(bar()).toBeNull()
  })
  test('the bar offers Restore only: no Download, no Delete', async () => {
    await inDeleted(2)
    await click(selectAll())
    expect(inBar('Restore')).toBeDefined()
    expect(inBar('Download')).toBeUndefined()
    expect(inBar('Delete')).toBeUndefined()
  })
})

describe('Recently deleted outside Select', () => {
  test('a deleted file is no button and a click on it opens nothing; Restore on its row sends just that file', async () => {
    const restore = vi.spyOn(agent, 'restoreFiles').mockResolvedValue()
    vi.spyOn(agent, 'listDeletedFiles').mockReturnValue(deletedFiles(2))
    await mount()
    await toDeleted()
    const row = document.querySelector('[data-file-id="f_del0001"]')!
    expect(row.tagName).toBe('DIV')
    await click(row)
    expect(location.hash).not.toContain('f_del0001')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await click(button(/Restore deleted-1\.csv/))
    expect(restore).toHaveBeenCalledWith(['f_del0001'])
  })
})

describe('Select in a place of live files', () => {
  test('past 100 files Delete waits, as Restore does', async () => {
    const live = deletedFiles(101)
    vi.spyOn(agent, 'listFiles').mockReturnValue(live)
    await mount()
    await click(button('Select'))
    await click(selectAll())
    expect(bar()?.textContent).toContain('101 selected, 100 at most')
    expect(inBar('Delete')!.disabled).toBe(true)
  })
})

describe('the dates in Recently deleted', () => {
  test('a file is listed and dated by when it was deleted, not when it was made', async () => {
    const base = agent.listFiles()[0]!
    const day = 24 * 60 * 60 * 1000
    const at = (ms: number) => ({ ms, iso: new Date(ms).toISOString() })
    // Made first, deleted last.
    vi.spyOn(agent, 'listDeletedFiles').mockReturnValue([
      { ...base, id: 'f_new', name: 'made-later.csv', at: at(base.at.ms - day), deletedAt: at(base.at.ms - 3 * day) },
      { ...base, id: 'f_old', name: 'made-first.csv', at: at(base.at.ms - 40 * day), deletedAt: at(base.at.ms) },
    ])
    await mount()
    await toDeleted()
    const rows = [...document.querySelectorAll('[data-file]')]
    expect(rows.map(r => r.getAttribute('data-file-id'))).toEqual(['f_old', 'f_new'])
    const made = fmtWhen(at(base.at.ms - 40 * day), nowOf(), display())
    expect(rows[0]!.textContent).toContain(fmtWhen(at(base.at.ms), nowOf(), display()))
    expect(rows[0]!.textContent).not.toContain(made)
    expect(document.body.textContent).toContain('Deleted')
  })
})

test('before the files are read the row claims no type, and then shows every type', async () => {
  const types = () => [...document.querySelectorAll('[aria-label="File type"] [role="radio"]')].map(r => r.textContent.replace(/ ?\d+$/, ''))
  demo!.setDemo({ scenario: 'Loading' })
  await mount()
  expect(types()).toEqual(['All'])
  await act(async () => demo!.setDemo({ scenario: 'Normal' }))
  expect(types()).toEqual(['All', 'Charts', 'Images', 'Documents', 'Code', 'Audio and video', 'Other'])
})

