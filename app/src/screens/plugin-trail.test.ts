// @vitest-environment jsdom
// The way back from a plugin's own page. Ways it could mislead: a page opened from the list goes back to some other page;
// one opened from another plugin loses it; going back and forth grows a way that never ends; a page that's gone is offered.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
const { useUi } = await import('../state/store')
const { demo } = await import('../agent')
const { PluginBack } = await import('./view-header')
const { closeConnect } = await import('./plugin-trail')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const Page = () => createElement(PluginBack, { to: useUi(s => s.page) === 'skill' ? 'skills' : 'apps' })
beforeEach(async () => {
  demo!.reset(); useUi.setState({ page: 'apps' })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(createElement(Page)))
})
afterEach(() => { act(() => root.unmount()); host.remove() })
const back = () => host.querySelector('button')!
const label = () => back().textContent!.replace('arrow_back', '')
const at = () => { const s = useUi.getState(); return s.page === 'app' ? s.appKey : s.page === 'skill' ? s.skillKey : s.page }
const press = () => act(async () => { back().click() })

test('opened from the list, it goes back to the list; opened from another plugin, to that one by name, then to the list', async () => {
  await act(async () => useUi.getState().openTool('shopify'))
  expect(label()).toBe('Connectors')
  await act(async () => useUi.getState().openSkill('reorder-check'))
  expect(label()).toBe('Shopify')
  await act(async () => useUi.getState().openTool('slack'))
  expect(label()).toBe('Reorder check')
  await press()
  expect([at(), label()]).toEqual(['reorder-check', 'Shopify'])
  await press()
  expect([at(), label()]).toEqual(['shopify', 'Connectors'])
  await press()
  expect(at()).toBe('apps')
})

test('leaving these pages ends the way, and one opened from a page that is gone goes back to its list', async () => {
  await act(async () => { useUi.getState().openTool('shopify'); useUi.getState().go('today'); useUi.getState().openSkill('reorder-check') })
  expect(label()).toBe('Skills')
  await act(async () => { useUi.getState().openTool('mcp:gone'); useUi.getState().openSkill('reorder-check') })
  await act(async () => { useUi.getState().go('apps'); useUi.getState().openTool('mcp:gone'); useUi.getState().openTool('shopify') })
  expect(label()).toBe('Connectors')
})

test("the connect dialog sits over the connector's page it was opened from, and closes back onto it; from anywhere else, the list", async () => {
  const ui = useUi.getState()
  await act(async () => { ui.openTool('shopify'); ui.openTool('mcp:larkdesk'); ui.go('connect', { connectKey: 'larkdesk' }) })
  // The way back is kept: the page under the dialog hasn't been left.
  expect([at(), label()]).toEqual(['connect', 'Shopify'])
  await act(async () => closeConnect())
  expect([at(), label()]).toEqual(['mcp:larkdesk', 'Shopify'])
  // From the list, or for another connector, it's the list, whichever page was open last.
  await act(async () => { ui.go('apps'); ui.go('connect', { connectKey: 'larkdesk' }); closeConnect() })
  expect(at()).toBe('apps')
  await act(async () => { ui.openTool('mcp:larkdesk'); ui.go('connect', { connectKey: '' }); closeConnect() })
  expect(at()).toBe('apps')
})
