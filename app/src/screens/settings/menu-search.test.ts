// @vitest-environment jsdom
// The Settings search from the keyboard. Ways it could break: Down doesn't reach the first match, Enter opens nothing or
// the wrong page, Enter in an empty box leaves the page, or either key acts while an input method is composing.
// And what it finds: a setting isn't listed under its page, or picking it opens the page without showing which one it was. And the
// link to one group of a page: it opens at the page's top, or takes the person there again on their next visit.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useUi } from '../../state/store'
import { Settings } from '../Settings'

vi.hoisted(() => { Element.prototype.scrollIntoView = () => undefined; window.matchMedia = (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia })

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(async () => {
  useUi.setState({ setTab: 'you-general', phone: false })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(createElement(Settings)))
  box().focus()
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

const box = () => host.querySelector<HTMLInputElement>('input[type="search"]')!
const search = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box(), text)
  box().dispatchEvent(new Event('input', { bubbles: true }))
})
const press = (key: string, composing: KeyboardEventInit = {}) => act(async () => { box().dispatchEvent(new KeyboardEvent('keydown', { key, ...composing, bubbles: true, cancelable: true })) })

test('Down moves to the first match', async () => {
  await search('retention')
  await press('ArrowDown')
  expect(document.activeElement?.hasAttribute('data-nav-row')).toBe(true)
  expect(document.activeElement?.textContent).toContain('Data and privacy')
})

test('Enter opens the first match', async () => {
  await search('retention')
  await press('Enter')
  expect(useUi.getState().setTab).toBe('team-data')
})

test('image, images and picture each find the Make images switch', async () => {
  for (const word of ['image', 'images', 'picture']) {
    await search(word)
    const rows = [...host.querySelectorAll('[data-nav-row]')]
    const page = rows.findIndex(r => r.textContent!.includes('Models'))
    expect(rows[page + 1]?.hasAttribute('data-setting-hit'), word).toBe(true)
    expect(rows[page + 1]?.textContent, word).toBe('Make images')
  }
})

test('a setting the search found opens its page with that setting in view and lit', async () => {
  const seen: Element[] = []
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { seen.push(this) })
  await search('one background job')
  const hit = [...host.querySelectorAll<HTMLElement>('[data-setting-hit]')]
  expect(hit.map(h => h.textContent)).toEqual(['Limit for one background job'])
  await act(async () => hit[0]!.click())
  expect(useUi.getState().setTab).toBe('team-spend')
  const row = host.querySelector<HTMLElement>('[data-setting="Limit for one background job"]')!
  expect(seen).toEqual([row])
  expect(row.dataset.lit).toBe('')
})

test('a link to the Images group scrolls to it and focuses its title, once', async () => {
  const seen: Element[] = []
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { seen.push(this) })
  await act(async () => { useUi.getState().openSettings('team-modes'); useUi.getState().patch({ setGroup: 'Image Models' }) })
  const title = host.querySelector('[data-settings-group="Image Models"] h2')!
  expect(title.textContent).toBe('Image Models')
  expect(seen).toEqual([title])
  expect(document.activeElement).toBe(title)
  await act(async () => useUi.getState().openSettings('you-general'))
  await act(async () => useUi.getState().openSettings('team-modes'))
  expect(seen).toHaveLength(1)
})

test('Enter opens what is called what was typed, before a page that only mentions it; a line of the change history is no setting', async () => {
  // General comes first in the menu, and its time zone only mentions daily limits.
  await search('limit')
  const pages = [...host.querySelectorAll<HTMLElement>('[data-nav-row]:not([data-setting-hit])')].map(r => r.textContent)
  expect(pages[0]).toContain('General')
  expect(pages.join()).not.toContain('Change history')
  await press('Enter')
  expect(useUi.getState().setTab).toBe('team-spend')
})

test('Enter does nothing in an empty box, with no match or while composing', async () => {
  useUi.setState({ setTab: 'team-audit' })
  await press('Enter')
  await search('zzzz')
  await press('Enter')
  await search('general')
  await press('Enter', { isComposing: true })
  await press('ArrowDown', { isComposing: true })
  // Safari ends the composition first, and marks its Enter only by this code.
  await press('Enter', { keyCode: 229 })
  expect(useUi.getState().setTab).toBe('team-audit')
  expect(document.activeElement).toBe(box())
})

test('Memory left Settings: no row, no page and no search there opens it', async () => {
  const rows = () => [...host.querySelectorAll<HTMLElement>('[data-nav-row]')].map(r => r.textContent!)
  expect(rows().join()).not.toMatch(/memory/i)
  await search('team memory')
  expect(rows()).toEqual([])
  // What is said of the brand's data as a whole still says memory is part of it.
  await search('memory')
  expect(rows().every(r => /Data and privacy|Tasks and files/.test(r))).toBe(true)
  await act(async () => useUi.setState({ setTab: 'team-general' }))
  expect(host.querySelector('main, div')!.textContent).not.toMatch(/memory/i)
})
