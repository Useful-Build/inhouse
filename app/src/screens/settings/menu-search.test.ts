// @vitest-environment jsdom
// The Settings search from the keyboard. Ways it could break: Down doesn't reach the first match, Enter opens nothing or
// the wrong page, Enter in an empty box leaves the page, or either key acts while an input method is composing.
// And the link to one group of a page: it opens at the page's top, or takes the person there again on their next visit.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useUi } from '../../state/store'
import { Settings } from '../Settings'

vi.hoisted(() => { window.matchMedia = (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia })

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
afterEach(() => { act(() => root.unmount()); host.remove() })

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
    const row = [...host.querySelectorAll('[data-nav-row]')].find(r => r.textContent!.includes('Inhouse agent'))
    expect(row?.textContent, word).toContain('Make images')
  }
})

test('a link to the Images group scrolls to it and focuses its title, once', async () => {
  const seen: Element[] = []
  Element.prototype.scrollIntoView = function () { seen.push(this) }
  await act(async () => { useUi.getState().openSettings('team-agent'); useUi.getState().patch({ setGroup: 'Images' }) })
  const title = host.querySelector('[data-settings-group="Images"] h2')!
  expect(title.textContent).toBe('Images')
  expect(seen).toEqual([title])
  expect(document.activeElement).toBe(title)
  await act(async () => useUi.getState().openSettings('you-general'))
  await act(async () => useUi.getState().openSettings('team-agent'))
  expect(seen).toHaveLength(1)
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
  // Pages about the brand's data as a whole still say memory is part of it.
  await search('memory')
  expect(rows().every(r => /Data and privacy|Audit log/.test(r))).toBe(true)
  await act(async () => useUi.setState({ setTab: 'team-agent' }))
  expect(host.querySelector('main, div')!.textContent).not.toMatch(/memory/i)
})
