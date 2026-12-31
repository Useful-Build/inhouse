// @vitest-environment jsdom
// Shopify's Permissions tab. Ways it could break, written first: a change can't be set to Always allow, or one that always asks
// can (alone or with its group), or doesn't say why not; it's saved without the question; Ask first promises a question before every use while
// an auto-approval already covers some; a change that always asks says one could cover it; a group's save that is refused
// part way goes on to the later changes, or doesn't say that the first ones were saved; limits being typed are swept away by
// someone else's change, or a refused save closes the form; an Admin can't block a change while Shopify is paused.
import { act, createElement, Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AgentError } from '../../../agent/types'
import type { CeilingRow, CeilingValues } from '../../../agent/types'
import { CONFLICT } from '../../../../shared/contract/error-codes'

const { agent, demo } = await import('../../../agent')
const { useUi } = await import('../../../state/store')
const { ShopifyPermissions, useShopifyActions } = await import('./ShopifyPermissions')
const { DiscountLimits } = await import('./DiscountLimits')
const { TooltipProvider } = await import('@/components/ui/tooltip')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await import('../../../agent/mock-actions')

/** The tab as the page fills it. `readTag`: how Shopify stands. */
function Tab({ readTag = 'On' }: { readTag?: string }) {
  const { state, busy, pick, limit, onForm, question } = useShopifyActions(true)
  return state.status !== 'ready' ? null : createElement(Fragment, null, createElement(ShopifyPermissions, { list: state.list, busy, pick, limit, onForm, readTag }), question)
}

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const draw = (readTag?: string) => act(async () => root.render(createElement(TooltipProvider, null, createElement(Tab, readTag === undefined ? {} : { readTag }))))
beforeEach(async () => {
  demo!.reset()
  demo!.setDemo({ scenario: 'Normal', viewAs: 'admin' })
  useUi.setState({ toasts: [] })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await draw()
  await vi.waitFor(() => { if (host.querySelectorAll('[data-ability]').length === 0) throw new Error('not read yet') })
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

const pressed = (words: string | RegExp) => act(async () => { [...document.body.querySelectorAll('button')].find(b => (typeof words === 'string' ? b.textContent === words : words.test(b.textContent ?? '')))!.click() })
const choice = (name: string, level: string) => host.querySelector<HTMLElement>(`[role="radiogroup"][aria-label="Permission for ${name}"] [aria-label="${level}"]`)!
/** What a choice's tooltip says (focus opens it). */
async function tip(name: string, level: string): Promise<string> {
  await act(async () => { choice(name, level).focus() })
  return document.body.querySelector('[role="tooltip"]')?.textContent ?? ''
}

test('a change an auto-approval can cover says so', async () => {
  expect(await tip('Add tags to orders', 'Ask first')).toContain("unless someone's auto-approval covers it")
})

test("a change set to Always allow asks once, says its daily limit and is saved as that level; Undo puts it back to Ask first", async () => {
  expect(choice('Add tags to orders', 'Always allow').getAttribute('aria-disabled')).toBeNull()
  const set = vi.spyOn(agent, 'setCeiling')
  await act(async () => { choice('Add tags to orders', 'Always allow').click() })
  expect(set).not.toHaveBeenCalled()
  const question = document.body.querySelector('[role="dialog"], [role="alertdialog"]')!
  expect(question.textContent).toContain('Always allow "Add tags to orders"?')
  expect(question.textContent).toContain('After 200 orders in a day, it asks again.')
  await pressed('Always allow')
  expect(set.mock.calls.map(c => [c[0], c[1].enabled, c[1].always])).toEqual([['shopify.order.tag_add', true, true]])
  await vi.waitFor(() => { expect(choice('Add tags to orders', 'Always allow').getAttribute('aria-checked')).toBe('true') })
  const [toast] = useUi.getState().toasts
  expect(toast!.text).toBe('Add tags to orders is always allowed.')
  await act(async () => { toast!.undo!() })
  await vi.waitFor(() => { expect(choice('Add tags to orders', 'Ask first').getAttribute('aria-checked')).toBe('true') })
})

test('a change that always asks never mentions auto-approval', async () => {
  await pressed(/^Show all/)
  for (const [title, why] of [
    ['Refund orders', 'It moves money and it reaches a customer, so it always asks'], ['Remove stock', "It can't be undone, so it always asks"],
    ['Hold orders', 'It affects a customer, so it always asks'],
  ] as const) {
    expect(choice(title, 'Always allow').getAttribute('aria-disabled'), title).toBe('true')
    expect(await tip(title, 'Always allow')).toBe(why)
    expect(await tip(title, 'Ask first')).toBe('Asks every time')
  }
})

test("the group's Always allow sets every change that can take it, leaves the rest and says they keep asking", async () => {
  expect(await tip('all changes', 'Always allow')).toBe("Always allow. Actions that move money, reach a customer or can't be undone keep asking")
  await act(async () => { choice('all changes', 'Always allow').click() })
  expect(document.body.textContent).toContain('Always allow 6 actions?')
  await pressed('Always allow')
  await vi.waitFor(() => { expect(useUi.getState().toasts.map(t => t.text)).toEqual(['6 actions are always allowed.']) })
  const { writes } = await agent.shopifyTools()
  expect(writes.filter(w => w.always).map(w => w.operation).sort()).toEqual([
    'shopify.draft_order.create', 'shopify.inventory.restock', 'shopify.order.tag_add', 'shopify.order.tag_remove', 'shopify.product.allow_overselling', 'shopify.product.stop_overselling',
  ])
  expect(writes.every(w => w.enabled)).toBe(true)
  expect(host.querySelector('[data-permission-group=write]')!.getAttribute('data-level')).toBe('mixed')
})

test('a group save refused part way stops there and says how many were saved', async () => {
  const { writes } = await agent.shopifyTools()
  const on = writes.filter(w => w.enabled)
  const set = vi.spyOn(agent, 'setCeiling')
  for (const w of on.slice(0, 2)) set.mockResolvedValueOnce({ ...w, enabled: false })
  set.mockRejectedValueOnce(new AgentError(CONFLICT, 'conflict'))
  await act(async () => { choice('all changes', 'Block').click() })
  await pressed('Block')
  expect(set.mock.calls.map(c => c[0])).toEqual(on.slice(0, 3).map(w => w.operation))
  expect(useUi.getState().toasts.map(t => t.text).join()).toContain(`2 of ${on.length} actions are blocked. Stopped at ${on[2]!.title}: Someone changed this first.`)
})

test('a read shows Always allow and nothing else can be picked, with why; the limits and Edit limits are behind a change\'s arrow', async () => {
  const set = vi.spyOn(agent, 'setCeiling')
  expect(choice('all reads', 'Always allow').getAttribute('aria-checked')).toBe('true')
  expect(await tip('all reads', 'Block')).toBe('Shopify reads are always allowed')
  await act(async () => { choice('all reads', 'Block').click() })
  expect(set).not.toHaveBeenCalled()
  expect(host.querySelector('[data-limits]')).toBeNull()
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Show limits for Add tags to orders"]')!.click() })
  expect([...host.querySelectorAll('[data-limits] [data-row-fact]')].map(f => [...f.children].map(x => x.textContent))).toEqual([
    ['Without asking, once you allow it', 'Up to 200 orders a day'], ['In one action', 'Up to 100 orders'], ['In one batch', 'More than 5 always asks, up to 500'],
  ])
  // The form opens in the same place, with the limits in force.
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Edit limits: Add tags to orders"]')!.click() })
  expect([...host.querySelectorAll<HTMLInputElement>('[data-limits-form] input')].map(i => i.value)).toEqual(['200', '100', '5', '500'])
})

const labelled = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)
/** Opens a change's limits for editing. */
async function edit(title: string) {
  await act(async () => { labelled(`Show limits for ${title}`)!.click() })
  await act(async () => { labelled(`Edit limits: ${title}`)!.click() })
}
const field = (key: string) => host.querySelector<HTMLInputElement>(`[data-limits-form] input[id$="-${key}"]`)
const type = (key: string, text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(key), text)
  field(key)!.dispatchEvent(new Event('input', { bubbles: true }))
})
const values = (w: CeilingRow): CeilingValues => ({ enabled: w.enabled, perDayMax: w.perDayMax, unitsMax: w.unitsMax, bulkThreshold: w.bulkThreshold, batchMax: w.batchMax })
const tags = async () => (await agent.shopifyTools()).writes.find(w => w.title === 'Add tags to orders')!

test('new limits are saved for the whole row at the revision it was read at; the form closes once they are, and stays with what was typed when refused', async () => {
  const before = await tags()
  const set = vi.spyOn(agent, 'setCeiling')
  await edit('Add tags to orders')
  await type('unitsMax', 'lots')
  await pressed('Save limits')
  expect(host.querySelector('[data-limits-form] [role=alert]')!.textContent).toContain('enter a whole number')
  expect(set).not.toHaveBeenCalled()
  await type('unitsMax', '90')
  expect(host.querySelector('[data-limits-form] [role=note]')!.textContent).toContain('Lowering a limit ends the auto-approvals under it.')
  set.mockRejectedValueOnce(new AgentError('unavailable', 'Try again in a moment.'))
  await pressed('Save limits')
  expect([field('unitsMax')?.value, useUi.getState().toasts.map(t => t.text)]).toEqual(['90', ['Try again in a moment.']])
  await pressed('Save limits')
  expect(set.mock.calls).toEqual([1, 2].map(() => [before.operation, { ...values(before), unitsMax: 90, ifRev: before.rev }]))
  await vi.waitFor(() => { expect(field('unitsMax')).toBeNull() })
  expect(host.querySelector('[data-limits]')!.textContent).toContain('Up to 90 orders')
  expect(document.activeElement).toBe(labelled('Edit limits: Add tags to orders'))
})

test("limits being typed outlive another Admin's change; the list is read again once the form closes", async () => {
  // The demo has no other Admin: a change is told as the server tells it, to whoever listens for one.
  const told = new Set<() => void>()
  vi.spyOn(agent, 'onChanged').mockImplementation((_lists, l) => { told.add(l); return () => { told.delete(l) } })
  act(() => root.unmount()); root = createRoot(host)
  await draw()
  await vi.waitFor(() => { expect(labelled('Show limits for Add tags to orders')).not.toBeNull() })
  const read = vi.spyOn(agent, 'shopifyTools')
  await edit('Add tags to orders')
  await type('unitsMax', '70')
  const now = await tags()
  read.mockClear()
  await act(async () => { await agent.setCeiling(now.operation, { ...values(now), perDayMax: 150, ifRev: now.rev }); told.forEach(l => l()) })
  expect([field('unitsMax')?.value, read.mock.calls.length]).toEqual(['70', 0])
  await pressed('Cancel')
  await vi.waitFor(() => { expect(host.querySelector('[data-limits]')!.textContent).toContain('Up to 150 orders a day') })
  expect(read).toHaveBeenCalledTimes(1)
})

test('with Shopify paused an Admin still sets what changes may do once it is back, and a read says it is paused; a Member only reads that', async () => {
  const badges = (kind: string) => host.querySelectorAll(`[data-permission-group=${kind}] [data-ability-held]`).length
  await draw('Paused')
  const { reads, writes, ...list } = await agent.shopifyTools()
  // Every read but the customer lookup: an Admin keeps its switch, as for a change, to block it before Shopify is back.
  expect([badges('read'), badges('write')]).toEqual([reads.length - 1, 0])
  const set = vi.spyOn(agent, 'setCeiling')
  await act(async () => { choice('Add tags to orders', 'Block').click() })
  await pressed('Block')
  expect(set.mock.calls.map(c => [c[0], c[1].enabled])).toEqual([['shopify.order.tag_add', false]])
  // The same list, as a Member gets it.
  const member = { reads, writes: writes.slice(0, 2), ...list, can: { ...list.can, edit: false } }
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(ShopifyPermissions, { list: member, busy: false, pick: () => {}, limit: async () => true, onForm: () => {}, readTag: 'Paused' }))))
  expect([badges('read'), badges('write'), host.querySelectorAll('[role=radiogroup]').length]).toEqual([reads.length, 2, 0])
})

test('the largest price drop is half until an Admin picks another, and a Member only reads it', async () => {
  await pressed(/^Show all/)
  const row = () => host.querySelector('[data-ability="shopify.product.change_prices"]')!
  const open = () => act(async () => { row().querySelector<HTMLElement>('[aria-label="Show limits for Change prices"]')!.click() })
  await open()
  const drop = () => row().querySelector('[data-price-drop]')!
  expect(drop().getAttribute('data-price-drop')).toBe('50%')
  expect(host.querySelectorAll('[data-price-drop]')).toHaveLength(1)
  await act(async () => { await agent.setSetting('t:price_drop', '75%') })
  expect(drop().getAttribute('data-price-drop')).toBe('75%')
  expect(drop().querySelector('[role="combobox"]')?.getAttribute('aria-label')).toBe('Largest price drop: 75%')
  await act(async () => { demo!.setDemo({ scenario: 'Normal', viewAs: 'member' }) })
  await vi.waitFor(() => { if (!host.querySelector('[data-ability]')) throw new Error('not read yet') })
  if (!host.querySelector('[data-ability="shopify.product.change_prices"]')) await pressed(/^Show all/)
  if (!row().querySelector('[data-price-drop]')) await open()
  expect(drop().querySelector('[role="combobox"]')).toBeNull()
  expect(drop().textContent).toContain('75%')
})

test('a discount code\'s limits: an Admin sets the uses and the days on its own row, and a Member only reads them', async () => {
  await pressed(/^Show all/)
  const row = () => host.querySelector<HTMLElement>('[data-ability="shopify.discount.create"]')!
  const shown = () => [...row().querySelectorAll('[data-discount-limit]')].map(l => l.textContent)
  await act(async () => { row().querySelector<HTMLElement>('[aria-label^="Show limits for"]')!.click() })
  expect(host.querySelectorAll('[data-discount-limit]')).toHaveLength(2)
  expect(shown()[0]).toContain('1,000')
  expect(shown()[1]).toContain('90 days')
  expect(row().querySelectorAll('[data-discount-limit] [role="combobox"]')).toHaveLength(2)
  await act(async () => { await agent.setSetting('t:discount_days', '30 days') })
  expect(shown()[1]).toContain('30 days')
  await act(async () => root.render(createElement(DiscountLimits, { mayChange: false })))
  expect(host.querySelectorAll('[role="combobox"]')).toHaveLength(0)
  expect(host.textContent).toContain('30 days')
})
