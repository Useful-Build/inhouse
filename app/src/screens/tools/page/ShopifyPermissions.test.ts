// @vitest-environment jsdom
// Shopify's Permissions tab. Ways it could break, written first: Needs approval promises a question before every use while
// an auto-approval already covers some; a change that always asks says one could cover it; a group's save that is refused
// part way goes on to the later changes, or doesn't say that the first ones were saved.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AgentError } from '../../../agent/types'
import { CONFLICT } from '../../../../shared/contract/error-codes'

const { agent } = await import('../../../agent')
const { useUi } = await import('../../../state/store')
const { ShopifyPermissions } = await import('./ShopifyPermissions')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(async () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(createElement(ShopifyPermissions, { readTag: 'On' })))
  await vi.waitFor(() => { if (host.querySelectorAll('[data-ability]').length === 0) throw new Error('not read yet') })
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

const press = (el: HTMLElement) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
const choices = () => [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
/** Opens a menu by its trigger's name and gives its three choices' text, Always allow first. */
async function lines(name: string): Promise<string[]> {
  await press(host.querySelector<HTMLElement>(`[aria-label^="Permission for ${name}:"]`)!)
  return choices().map(c => c.textContent ?? '')
}

test('a change an auto-approval can cover says so', async () => {
  const [allow, approve] = await lines('Add tags to orders')
  expect(allow).toContain('Turned on from an approval card')
  expect(approve).toContain("unless someone's auto-approval covers it")
})

test('a change that always asks never mentions auto-approval', async () => {
  const { writes } = await agent.shopifyTools()
  const refund = writes.find(w => w.guardrails.includes('money'))!
  const [allow, approve] = await lines(refund.title)
  expect(allow).toContain('must approve this every time')
  expect(approve).toContain('Asks every time')
  expect(approve).not.toContain('auto-approval')
})

test('a group save refused part way stops there and says how many were saved', async () => {
  const { writes } = await agent.shopifyTools()
  const on = writes.filter(w => w.enabled)
  const set = vi.spyOn(agent, 'setCeiling')
  for (const w of on.slice(0, 2)) set.mockResolvedValueOnce({ ...w, enabled: false })
  set.mockRejectedValueOnce(new AgentError(CONFLICT, 'conflict'))
  await lines('every write/delete tool')
  await act(async () => { choices().find(c => c.textContent!.includes('Blocked'))!.click() })
  await act(async () => { [...document.body.querySelectorAll('button')].find(b => b.textContent === 'Block')!.click() })
  expect(set.mock.calls.map(c => c[0])).toEqual(on.slice(0, 3).map(w => w.operation))
  expect(useUi.getState().toasts.map(t => t.text).join()).toContain(`2 of ${on.length} tools are blocked. Stopped at ${on[2]!.title}: Someone changed this first.`)
})
