// @vitest-environment jsdom
// A tool that spends on the Permissions tab. Ways it could break, written first: its menu lets an Admin pick Always allow
// (the hub refuses it); nothing says why; a whole group's Always allow sends it too, or stops working for the others.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ConnectionTool } from '../../../agent/types'
import { bulkChanges, permissionGroups, SPENDS_GROUP_NOTE, SPENDS_NOTE } from './levels'
import type { Change } from './levels'
import { PermissionGroup } from './Permissions'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true
// jsdom lays nothing out, so a description is never cut and nothing is measured again.
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }

const tool = (name: string, o: Partial<ConnectionTool> = {}): ConnectionTool => ({
  name, hubName: `hf_${name}`, title: name, description: `Does ${name}.`, inputSchema: {}, defHash: 'a'.repeat(64), mode: 'ask', confirmedHash: 'a'.repeat(64), hidden: null, readOnlyHint: false, class: 'write', start: 'ask', ...o,
})
const PAID = tool('Generate image', { spends: true }), FREE = tool('Rename folder')
const rowsOf = (...tools: ConnectionTool[]) => permissionGroups(tools, 'live').write

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
const show = (tools: ConnectionTool[], onPick: (c: Change[]) => void = () => undefined, admin = true) =>
  act(async () => root.render(createElement(PermissionGroup, { kind: 'write', rows: rowsOf(...tools), admin, busy: false, onPick })))
/** Opens the menu whose trigger is `name` and gives its first choice, Always allow. */
async function allowIn(name: string): Promise<HTMLElement> {
  const trigger = host.querySelector<HTMLElement>(`[aria-label^="${name}"]`)!
  await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  return [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(i => i.textContent!.includes('Always allow'))!
}

test('its row says why it asks, to a Member too, and its menu holds Always allow back', async () => {
  await show([PAID, FREE], undefined, false)
  expect([...host.querySelectorAll('[data-spends]')].map(e => [e.closest('[data-permission]')!.getAttribute('data-permission'), e.textContent])).toEqual([['Generate image', SPENDS_NOTE]])
  const onPick = vi.fn()
  await show([PAID, FREE], onPick)
  const paid = await allowIn('Permission for Generate image')
  expect(paid.getAttribute('aria-disabled')).toBe('true')
  expect(paid.textContent).toContain(SPENDS_NOTE)
  await act(async () => { paid.click() })
  expect(onPick).not.toHaveBeenCalled()
})

test('a whole group\'s Always allow sets the others, and says the ones that spend keep asking', async () => {
  const onPick = vi.fn<(c: Change[]) => void>()
  await show([PAID, FREE], onPick)
  const all = await allowIn('Permission for every')
  expect(all.textContent).toContain(SPENDS_GROUP_NOTE)
  await act(async () => { all.click() })
  expect(onPick.mock.calls[0]![0].map(c => [c.row.name, c.level])).toEqual([['Rename folder', 'allow']])
  expect(bulkChanges(rowsOf(PAID, FREE), 'blocked').map(c => c.row.name)).toEqual(['Generate image', 'Rename folder'])
})

test('a group of nothing but tools that spend offers no Always allow', async () => {
  await show([PAID])
  expect((await allowIn('Permission for every')).getAttribute('aria-disabled')).toBe('true')
})

test('the words cover a tool that spends money as well as one that spends credits', () => {
  expect([SPENDS_NOTE, SPENDS_GROUP_NOTE]).toEqual(['Spends money or credits, so each use needs approval.', 'Tools that spend money or credits keep asking'])
})
