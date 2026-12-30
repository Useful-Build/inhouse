// @vitest-environment jsdom
// Which tab a connector's page opens on. Ways it could break: a link that asks for Permissions does nothing while the page is
// already open, takes the person back there after they moved on, or is still asking when the next tool's page opens.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { useUi } from '../../../state/store'
import { useToolTab } from './tool-tab'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let setTab: ReturnType<typeof useToolTab>[1]
function Page() {
  const [tab, set] = useToolTab()
  setTab = set
  return createElement('p', null, tab)
}
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const open = () => { root = createRoot(host); act(() => root.render(createElement(Page))) }
const ask = () => act(() => useUi.getState().go('app', { appKey: 'shopify', toolTab: 'permissions' }))
const tab = () => host.textContent
beforeEach(() => { useUi.setState({ toolTab: null }); host = document.createElement('div') })
afterEach(() => { act(() => root.unmount()) })

test('a page opened by a link that asks for Permissions starts there; the next one starts on its first tab', () => {
  ask()
  open()
  expect([tab(), useUi.getState().toolTab]).toEqual(['permissions', null])
  act(() => root.unmount())
  open()
  expect(tab()).toBe('overview')
})

test('a link followed while the page is open moves it, each time, and leaves the person free to move on', () => {
  open()
  for (let times = 0; times < 2; times++) {
    ask()
    expect([tab(), useUi.getState().toolTab]).toEqual(['permissions', null])
    act(() => setTab('overview'))
    expect(tab()).toBe('overview')
  }
})
