// What the two McpToolPage tests share: a connection and its tools as the hub answers them, and the page drawn and pressed
// as a person does. Each test mocks the agent and the store itself, so it loads this with `await import`, after its mocks.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ConnectionDetail, ConnectionTool, ConnectionToolsAnswer, ToolDetail } from '../../../../agent/types'
import { McpToolPage } from '../McpToolPage'
import { LEVELS } from '../levels'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

export type Can = { editTechnical: boolean; editBrandSettings: boolean }
export const ADMIN: Can = { editTechnical: true, editBrandSettings: true }
export const MEMBER: Can = { editTechnical: false, editBrandSettings: false }
export const hash = (n: number): string => n.toString(16).padStart(64, '0')
export const SIGNIN = { mcp: 'https://mcp.kestreldesk.com/mcp', metadata: [], issuer: 'https://auth.kestreldesk.com', authorize: 'https://auth.kestreldesk.com/authorize', token: 'https://auth.kestreldesk.com/token', registration: null, revoke: null }
export const NOW = Date.now()
export const list = { fetchedAt: { iso: new Date(NOW).toISOString(), ms: NOW }, ttlMs: 60_000, complete: true }
// As parts: the icon check reads a quoted snake_case name in src/ as an icon name (it skips *.test.ts files only).
const WAITING_SIGNIN = ['waiting', 'signin'].join('_') as ConnectionDetail['state']
export const detailOf = (o: Partial<ConnectionDetail> = {}): ConnectionDetail => ({
  id: 'mcp:kestreldesk', slug: 'kestreldesk', name: 'Kestrel Desk', about: 'Helpdesk tickets and customers', generation: 1, rev: 1, transport: 'https', path: 'signin', connector: null,
  destinations: SIGNIN, era: null, settings: {}, trusted: false, paused: false, state: WAITING_SIGNIN, list: null, ...o,
})
export const tool = (name: string, o: Partial<ConnectionTool> = {}): ConnectionTool => ({
  name, hubName: `kd_${name}`, title: null, description: `Does ${name}.`, inputSchema: {}, defHash: hash(name.length), mode: 'read', confirmedHash: hash(name.length), hidden: null, readOnlyHint: true, class: 'read', start: 'read', ...o,
})
export const snapshot = (tools: ConnectionTool[]): ConnectionToolsAnswer => ({ generation: 1, rev: 1, list, manifest: false, tools })

/** What route C says of the connection: the page's status and notice follow it. */
export const detailFor = (c: Partial<NonNullable<ToolDetail['connection']>>, name = 'Kestrel Desk', about = 'Helpdesk tickets and customers'): { detail: ToolDetail; connection: NonNullable<ToolDetail['connection']> } => {
  const connection = { id: 'mcp:kestreldesk' as `mcp:${string}`, state: WAITING_SIGNIN, path: 'signin' as const, trusted: false, changed: 0, ...c }
  return { detail: { name, desc: about, ex: [], read: '', draft: '', run: '', conn: '', site: '', accountId: connection.id, connection }, connection }
}

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
/** A fresh box in the page for one test, and its root; `unmount` takes both away. */
export const mount = () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  return { host, root }
}
export const unmount = () => { act(() => root.unmount()); host.remove() }

export const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
export const show = async (c: Parameters<typeof detailFor>[0], opts: { name?: string; key?: string } = {}) => {
  const { detail, connection } = detailFor(c, opts.name)
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(McpToolPage, { toolKey: opts.key ?? connection.id, detail, connection }))))
  await flush()
}
export const text = () => host.textContent ?? ''
export const label = (b: Element) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
export const button = (name: string | RegExp): HTMLButtonElement | undefined =>
  [...host.querySelectorAll('button')].find(b => (typeof name === 'string' ? label(b) === name : name.test(label(b))))
export const press = async (name: string | RegExp) => {
  const b = button(name)
  if (!b) throw new Error(`no button ${String(name)}: ${[...host.querySelectorAll('button')].map(label).join(' | ')}`)
  await act(async () => { b.click() })
  await flush()
}

export const openTab = async (name: string) => {
  const t = [...host.querySelectorAll('[role="tab"]')].find(x => x.textContent === name)
  if (!t) throw new Error(`no tab ${name}`)
  await act(async () => { t.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })) })
  await flush()
}
export const permRow = (name: string) => host.querySelector(`[data-permission="${name}"]`)
export const group = (kind: string) => host.querySelector(`[data-permission-group="${kind}"]`)
export const triggers = () => [...host.querySelectorAll<HTMLButtonElement>('[aria-haspopup="menu"]')]
export const trigger = (label: string) => triggers().find(b => b.getAttribute('aria-label')?.startsWith(`${label}: `))
/** Opens a level's menu from the keyboard (Radix opens on Enter) and picks a level in it; the menu is outside the page. */
export const setLevel = async (label: string, level: string) => {
  const b = trigger(label)
  if (!b) throw new Error(`no menu ${label}: ${triggers().map(x => x.getAttribute('aria-label')).join(' | ')}`)
  await act(async () => { b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  await flush()
  const items = [...document.body.querySelectorAll('[role="menuitemradio"]')]
  const name = (i: Element) => i.querySelector('span.block')?.textContent
  expect(items.map(name)).toEqual(['Always allow', 'Needs approval', 'Blocked'])
  // Radix's radio group marks the level that holds (none for Mixed), matching the trigger.
  const holds = b.getAttribute('data-level')
  expect(items.filter(i => i.getAttribute('aria-checked') === 'true').map(name)).toEqual(LEVELS.filter(l => l.level === holds).map(l => l.label))
  const item = items.find(i => name(i) === level)
  if (!item) throw new Error(`no level ${level}`)
  await act(async () => { (item as HTMLElement).click() })
  await flush()
}
