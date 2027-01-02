// @vitest-environment jsdom
// What a person does to files in the Library, over the app's real store and the demo's real agent. Ways it could break,
// written first:
//  - a place in the folder menu shows other files than its count, or its x leaves the filter on;
//  - one file deleted from its menu asks a question, or has no way back; several picked go without the question;
//  - a second delete counts a file of the first again after it came back, so the toast and its Undo name too many;
//  - a download after the sign-in ended saves the login page as the file, or fails with nothing said;
//  - a chart kept as a file is counted under Documents too, or its row calls it Markdown;
//  - a search or a type that matches nothing has no way back to the files;
//  - a search typed on a narrow window filters on, unseen, once the window is wide;
//  - an Escape meant for an open menu, or a refused download, drops what was picked.
import { act, createElement } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@/components/ui/tooltip', async () => {
  const { createElement: h, Fragment: F } = await import('react')
  const pass = ({ children }: { children?: ReactNode }) => h(F, null, children)
  return { TooltipProvider: pass, Tooltip: pass, TooltipTrigger: pass, TooltipContent: () => null }
})
const store = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } })
vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }))

const { agent, demo, AgentError } = await import('../agent')
const { useUi } = await import('../state/store')
const { Library } = await import('./Library')
await (await import('../agent/mock-data')).libraryReady

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot>
beforeEach(async () => {
  store.clear()
  demo!.reset()
  useUi.getState().patch({ libraryView: 'list', phone: false, toasts: [] })
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(createElement(Library)))
})
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; vi.restoreAllMocks(); location.hash = '' })

const nameOf = (b: Element) => b.getAttribute('aria-label') ?? b.textContent ?? ''
const button = (name: string, within: ParentNode = document) => [...within.querySelectorAll<HTMLElement>('button')].find(b => nameOf(b) === name)
const click = (el: HTMLElement | undefined) => { if (!el) throw new Error('nothing to click'); return act(async () => { el.click() }) }
const openMenu = (trigger: HTMLElement | undefined) => { if (!trigger) throw new Error('no such menu button'); return act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) }) }
const choice = (words: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitem"]')].find(i => i.textContent?.includes(words))
const folder = () => [...document.querySelectorAll<HTMLElement>('button')].find(b => nameOf(b).startsWith('Where files came from: '))
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-file-id]')]
const row = (id: string) => document.querySelector<HTMLElement>(`[data-file-id="${id}"]`)
const bar = () => document.querySelector('[role="toolbar"]')
const toast = () => useUi.getState().toasts.at(-1)
const undo = () => act(async () => { toast()!.undo!() })
/** Waits for the focus to reach the next file, as it does after a delete: a menu opened before that would lose the focus and close. */
const deleteFromMenu = async (name: string) => { await openMenu(button(`Actions for ${name}`)); await click(choice('Delete')); await act(() => new Promise<void>(done => { setTimeout(done) })) }
const pickPlace = async (name: string) => { await openMenu(folder()); await click(choice(name)) }

describe('the folder menu', () => {
  test('shows each place with its count, filters to it, and its x shows everything again', async () => {
    const all = agent.listFiles(), uploads = all.filter(f => f.place === 'uploads')
    await openMenu(folder())
    expect(choice('Everywhere')!.textContent).toContain(String(all.length))
    expect(choice('Everywhere')!.getAttribute('aria-checked')).toBe('true')
    const place = agent.read().library.places.find(p => p.id === 'uploads')!.name
    expect(choice(place)!.textContent).toContain(String(uploads.length))
    await click(choice(place))
    expect(nameOf(folder()!)).toBe(`Where files came from: ${place}`)
    expect(new Set(rows().map(r => r.getAttribute('data-file-id')))).toEqual(new Set(uploads.slice(0, 15).map(f => f.id)))
    await click(button('Show files from everywhere'))
    expect(nameOf(folder()!)).toBe('Where files came from: Everywhere')
    expect(document.activeElement).toBe(folder())
    expect(rows().length).toBeGreaterThan(uploads.length)
  })
})

describe('deleting', () => {
  test('one file from its menu goes with no question, the toast names it, and Undo brings it back', async () => {
    const f = agent.listFiles().find(x => row(x.id))!
    await deleteFromMenu(f.name)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(row(f.id)).toBeNull()
    expect(toast()!.text).toBe(`Deleted ${f.name}.`)
    await undo()
    expect(row(f.id)).not.toBeNull()
  })

  test('several picked files go only after the question, and one Undo brings them all back', async () => {
    const two = rows().slice(0, 2).map(r => r.getAttribute('data-file-id')!)
    await click(button('Select'))
    for (const id of two) await click(row(id)!)
    expect(bar()!.textContent).toContain('2 selected')
    await click(button('Delete', bar()!))
    const question = document.querySelector('[role="dialog"]')!
    expect(question.textContent).toContain('Delete 2 files?')
    expect(question.textContent).toContain('You can undo it right after.')
    expect(two.every(id => row(id))).toBe(true)
    await click(button('Cancel', question))
    expect(two.every(id => row(id))).toBe(true)
    await click(button('Delete', bar()!))
    await click(button('Delete', document.querySelector('[role="dialog"]')!))
    expect(two.some(id => row(id))).toBe(false)
    expect(bar()).toBeNull()
    expect(toast()!.text).toBe('Deleted 2 files.')
    await undo()
    expect(two.every(id => row(id))).toBe(true)
  })

  test('a second delete joins the first, and a file that came back meanwhile is not counted again', async () => {
    const [a, b] = rows().slice(0, 2).map(r => agent.listFiles().find(f => f.id === r.getAttribute('data-file-id'))!)
    await deleteFromMenu(a!.name)
    await deleteFromMenu(b!.name)
    expect(toast()!.text).toBe('Deleted 2 files.')
    // The first comes back by its Restore in Recently deleted, then goes again.
    await act(async () => { await agent.restoreFiles([a!.id]) })
    await deleteFromMenu(a!.name)
    expect(toast()!.text).toBe('Deleted 2 files.')
    const restore = vi.spyOn(agent, 'restoreFiles')
    await undo()
    expect([...restore.mock.calls[0]![0]].sort()).toEqual([a!.id, b!.id].sort())
    expect(row(a!.id) && row(b!.id)).not.toBeNull()
  })

  test('a restored file is named, and Undo puts it back among the deleted', async () => {
    const f = agent.listFiles().find(x => row(x.id))!
    await deleteFromMenu(f.name)
    await pickPlace('Recently deleted')
    await click(button(`Restore ${f.name}`))
    expect(toast()!.text).toBe(`Restored ${f.name}.`)
    expect(row(f.id)).toBeNull()
    await undo()
    expect(row(f.id)).not.toBeNull()
  })
})

describe('downloading after the sign-in ended', () => {
  const saved = () => vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const downloadFirst = async () => {
    const f = agent.listFiles().find(x => row(x.id))!
    await openMenu(button(`Actions for ${f.name}`))
    await click(choice('Download'))
    return f
  }
  beforeEach(() => { vi.spyOn(agent, 'fileDownloadUrl').mockImplementation(id => `/api/library/${id}/download`) })

  test('asks the client, which knows the sign-in ended, and saves nothing', async () => {
    const links = saved(), check = vi.spyOn(agent, 'checkLibraryFile').mockRejectedValue(new AgentError('unauthorized', 'Signed out'))
    const f = await downloadFirst()
    expect(check.mock.calls).toEqual([[f.id]])
    expect(links).not.toHaveBeenCalled()
  })
  test('a file that can\'t be had says so, and saves nothing', async () => {
    const links = saved()
    vi.spyOn(agent, 'checkLibraryFile').mockRejectedValue(new AgentError('offline', 'No connection'))
    const f = await downloadFirst()
    expect(toast()!.text).toBe(`Couldn't download ${f.name}. Try again.`)
    expect(links).not.toHaveBeenCalled()
  })
  test('a file that can be had is saved', async () => {
    const links = saved()
    await downloadFirst()
    expect(links).toHaveBeenCalledOnce()
  })
})

describe('a selection', () => {
  const pickTwo = async () => {
    const two = rows().slice(0, 2).map(r => r.getAttribute('data-file-id')!)
    await click(button('Select'))
    for (const id of two) await click(row(id)!)
  }
  const escape = () => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })

  test.each([['folder', 'Where files came from: '], ['sort', 'Sort: ']])('Escape in the open %s menu closes the menu alone; the next one ends the selection', async (_, label) => {
    await pickTwo()
    await openMenu([...document.querySelectorAll<HTMLElement>('button')].find(b => nameOf(b).startsWith(label)))
    expect(document.querySelector('[role="menu"]')!.contains(document.activeElement)).toBe(true)
    await escape()
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(bar()!.textContent).toContain('2 selected')
    await escape()
    expect(bar()).toBeNull()
  })

  test('a refused Download keeps the picks, and one that goes ends Select', async () => {
    const links = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.spyOn(agent, 'fileDownloadUrl').mockImplementation(id => `/api/library/${id}/download`)
    vi.spyOn(agent, 'checkLibraryFile').mockRejectedValueOnce(new AgentError('offline', 'No connection')).mockResolvedValue()
    await pickTwo()
    await click(button('Download', bar()!))
    expect(toast()!.text).toBe("Couldn't download 2 files. Try again.")
    expect(bar()!.textContent).toContain('2 selected')
    await click(button('Download', bar()!))
    expect(links).toHaveBeenCalledTimes(2)
    expect(bar()).toBeNull()
  })

  test.each([['computer', false], ['phone', true]])('on a %s, a second press on Download while the first is still asked about saves no file twice', async (_, phone) => {
    const links = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.spyOn(agent, 'fileDownloadUrl').mockImplementation(id => `/api/library/${id}/download`)
    const answers: (() => void)[] = []
    vi.spyOn(agent, 'checkLibraryFile').mockImplementation(() => new Promise<void>(done => { answers.push(done) }))
    const press = () => click([...bar()!.querySelectorAll('button')].find(b => b.textContent?.endsWith('Download')))
    await act(async () => { useUi.getState().patch({ phone }) })
    await pickTwo()
    await press()
    await press()
    await act(async () => { answers.forEach(done => done()) })
    expect(links).toHaveBeenCalledTimes(2)
    // The next selection can be downloaded.
    await pickTwo()
    await press()
    await act(async () => { answers.at(-1)!() })
    expect(links).toHaveBeenCalledTimes(4)
  })
})

describe('the search', () => {
  const searchBox = () => document.querySelector<HTMLInputElement>('input[aria-label="Search library"]')
  const type = (v: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(searchBox(), v)
    searchBox()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const phone = (on: boolean) => act(async () => { useUi.getState().patch({ phone: on }) })

  test('typed on a narrow window shows open once it is wide, and one cleared there does not', async () => {
    await phone(true)
    await type('refund')
    const found = rows().length
    await phone(false)
    expect(searchBox()!.value).toBe('refund')
    expect(rows()).toHaveLength(found)
    // Emptied by hand it stays open, as one opened here does.
    await type('')
    expect(searchBox()).not.toBeNull()
    await phone(true)
    await type('refund')
    await type('')
    await phone(false)
    expect(searchBox()).toBeNull()
  })

  test('/ goes back to a search that is open', async () => {
    await click(button('Search library'))
    await type('refund')
    await act(async () => { button('Select')!.focus() })
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(searchBox())
    expect(searchBox()!.value).toBe('refund')
  })

  test('opens from its icon or /, says what matched nothing, and Clear shows the files again', async () => {
    const before = rows().length
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true })) })
    expect(searchBox()).not.toBeNull()
    expect(document.activeElement).toBe(searchBox())
    await type('zzqx')
    expect(document.body.textContent).toContain('No files match')
    expect(document.body.textContent).toContain('Nothing here matches “zzqx”.')
    await click(button('Clear'))
    expect(rows()).toHaveLength(before)
    expect(button('Search library')).toBeDefined()
  })
})

test('a chart is under Charts alone, and its row says Chart', async () => {
  const count = (name: string) => Number(document.querySelector(`[role="radiogroup"][aria-label="File type"]`)!.textContent!.match(new RegExp(`${name} (\\d+)`))![1])
  const charts = agent.listFiles().filter(f => f.chart)
  expect(charts.map(f => f.name)).toEqual(expect.arrayContaining(['Revenue by day', 'Canvas Day Pack stock']))
  expect(count('Charts')).toBe(charts.length)
  expect(['Charts', 'Images', 'Documents', 'Code', 'Audio and video', 'Other'].map(count).reduce((a, b) => a + b)).toBe(count('All'))
  await click([...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(r => r.textContent?.startsWith('Charts')))
  expect(rows().map(r => r.textContent).every(t => t?.includes('Chart'))).toBe(true)
  expect(rows().map(r => r.textContent).some(t => t?.includes('MD'))).toBe(false)
  expect(rows()).toHaveLength(charts.length)
})
