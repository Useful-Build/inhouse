// @vitest-environment jsdom
// A connected tool's mark. Ways it could break: a fetched icon drawn over a bundled logo, initials drawn when an icon is
// there, a broken image drawn when the icon fails, or nothing drawn while it loads.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { ToolMark } from './ToolMark'
import { iconOf } from './icon-src'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const render = (props: Parameters<typeof ToolMark>[0]) => act(async () => root.render(createElement(ToolMark, props)))
const img = () => host.querySelector('img')
const fire = (type: 'load' | 'error') => act(async () => { img()!.dispatchEvent(new Event(type)) })

test('the bundled logo wins over a fetched icon', async () => {
  await render({ name: 'Help desk', logo: 'notion', icon: '/tool-icons/x.png' })
  expect(img()?.getAttribute('src')).toBe('/logos/notion.svg')
})

test('a fetched icon shows once it loads; the initials hold its place until then', async () => {
  await render({ name: 'Help desk', icon: '/tool-icons/x.png' })
  expect(img()?.getAttribute('src')).toBe('/tool-icons/x.png')
  expect(img()?.getAttribute('alt')).toBe('')
  expect(img()?.className).toContain('invisible')
  expect(host.textContent).toBe('HD')
  await fire('load')
  expect(img()?.className).not.toContain('invisible')
  expect(host.textContent).toBe('')
})

test('an icon that fails to load is never drawn: the initials stay', async () => {
  await render({ name: 'Help desk', icon: '/tool-icons/x.png' })
  await fire('error')
  expect(img()).toBeNull()
  expect(host.textContent).toBe('HD')
})

test('no logo and no icon: the initials', async () => {
  await render({ name: 'Help desk' })
  expect(img()).toBeNull()
  expect(host.textContent).toBe('HD')
})

test('a connection\'s icon address is built from its id and hash; none without a hash', () => {
  expect(iconOf({ id: 'mcp:desk', icon: '0123456789abcdef' })).toBe('/tool-icons/0123456789abcdef.png')
  expect(iconOf({ id: 'mcp:desk' })).toBeUndefined()
  expect(iconOf(undefined)).toBeUndefined()
})
