// @vitest-environment jsdom
// The customer lookup's row on Shopify's Permissions tab. Ways it could break, written first: an Admin can't block it, or
// the block isn't saved as the brand's setting; it offers Ask first (a read has no card to approve); the row, its group
// and Overview's lines keep saying it's allowed once blocked; a Member gets a switch; another read grows a switch; an
// Admin can't block it while Shopify is paused or not connected yet.
import { act, createElement, Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CUSTOMER_DETAILS_SETTING } from '../../../../shared/contract/settings-table'

const { agent, demo } = await import('../../../agent')
const { useUi } = await import('../../../state/store')
const { ShopifyPermissions, useShopifyActions } = await import('./ShopifyPermissions')
const { TooltipProvider } = await import('@/components/ui/tooltip')
await import('../../../agent/mock-actions')

function Tab({ readTag = 'On' }: { readTag?: string }) {
  const { state, busy, pick, limit, onForm, question } = useShopifyActions(true)
  return state.status !== 'ready' ? null : createElement(Fragment, null, createElement(ShopifyPermissions, { list: state.list, busy, pick, limit, onForm, readTag }), question)
}

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }

const LOOKUP = 'Look up a customer'
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const draw = (readTag?: string) => act(async () => root.render(createElement(TooltipProvider, null, createElement(Tab, readTag === undefined ? {} : { readTag }))))
const ready = () => vi.waitFor(() => { if (host.querySelectorAll('[data-ability]').length === 0) throw new Error('not read yet') })
beforeEach(async () => {
  demo!.reset()
  useUi.setState({ toasts: [] })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await draw()
  await ready()
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

const choice = (name: string, level: string) => host.querySelector<HTMLElement>(`[role="radiogroup"][aria-label="Permission for ${name}"] [aria-label="${level}"]`)!
const checked = (name: string) => ['Always allow', 'Ask first', 'Block'].filter(l => choice(name, l).getAttribute('data-state') === 'on')
const readGroup = () => host.querySelector('[data-permission-group=read]')!.getAttribute('data-level')
const row = () => host.querySelector('[data-ability="customer_lookup"]')!

test('it is allowed until an Admin blocks it; the block is the brand setting, and the row and its group say so', async () => {
  expect(row().textContent).toContain(LOOKUP)
  expect([checked(LOOKUP), readGroup()]).toEqual([['Always allow'], 'allow'])
  const set = vi.spyOn(agent, 'setToggle')
  await act(async () => { choice(LOOKUP, 'Block').click() })
  expect(set.mock.calls).toEqual([[CUSTOMER_DETAILS_SETTING, false]])
  await vi.waitFor(() => { expect([checked(LOOKUP), readGroup()]).toEqual([['Block'], 'mixed']) })
  await act(async () => { choice(LOOKUP, 'Always allow').click() })
  expect(set.mock.calls.at(-1)).toEqual([CUSTOMER_DETAILS_SETTING, true])
  await vi.waitFor(() => { expect([checked(LOOKUP), readGroup()]).toEqual([['Always allow'], 'allow']) })
})

test('a read has no Ask first: it is held back and says why, and picking it saves nothing', async () => {
  const set = vi.spyOn(agent, 'setToggle')
  expect(choice(LOOKUP, 'Ask first').getAttribute('aria-disabled')).toBe('true')
  await act(async () => { choice(LOOKUP, 'Ask first').focus() })
  expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe('It only reads, so it has no Ask first')
  await act(async () => { choice(LOOKUP, 'Ask first').click() })
  expect(set).not.toHaveBeenCalled()
  expect(checked(LOOKUP)).toEqual(['Always allow'])
})

test('no other read can be blocked', async () => {
  const set = vi.spyOn(agent, 'setToggle')
  const { reads } = await agent.shopifyTools()
  const others = reads.filter(r => !r.customerDetails)
  expect(others.map(r => r.key)).toEqual(['orders_search', 'order_get', 'order_tracking_get', 'products_search', 'inventory_levels_get', 'product_get', 'collections_search', 'collection_get', 'discounts_search', 'refunds_search', 'returns_search', 'disputes_search', 'analytics_query'])
  for (const r of others) {
    expect(choice(r.title, 'Block').getAttribute('aria-disabled'), r.title).toBe('true')
    await act(async () => { choice(r.title, 'Block').click() })
    expect(checked(r.title), r.title).toEqual(['Always allow'])
  }
  expect(set).not.toHaveBeenCalled()
})

test('an Admin can block it while Shopify is paused; a Member reads the level and gets nothing to press', async () => {
  await draw('Paused')
  const set = vi.spyOn(agent, 'setToggle')
  await act(async () => { choice(LOOKUP, 'Block').click() })
  expect(set.mock.calls).toEqual([[CUSTOMER_DETAILS_SETTING, false]])
  const list = await agent.shopifyTools()
  const asMember = (readTag: string) => act(async () => root.render(createElement(TooltipProvider, null, createElement(ShopifyPermissions, { list: { ...list, can: { ...list.can, edit: false } }, busy: false, pick: () => {}, limit: async () => true, onForm: () => {}, readTag }))))
  await asMember('On')
  expect(host.querySelectorAll('[role=radiogroup]').length).toBe(0)
  expect(row().querySelector('[data-level]')!.getAttribute('data-level')).toBe('blocked')
  expect(row().textContent).toContain('Block')
  // Paused, a Member's row says that, like every other read's.
  await asMember('Paused')
  expect(row().querySelector('[data-ability-held]')).not.toBeNull()
})
