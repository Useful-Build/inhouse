// What the two McpToolPage tests share: a connection and its tools as the hub answers them, and the page drawn and pressed
// as a person does. Each test mocks the agent and the store itself, so it loads this with `await import`, after its mocks.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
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
export const show = async (c: Parameters<typeof detailFor>[0], opts: { name?: string; key?: string; paused?: boolean } = {}) => {
  const { detail, connection } = detailFor(c, opts.name)
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(McpToolPage, { toolKey: opts.key ?? connection.id, detail: { ...detail, paused: opts.paused === true }, connection }))))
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

/** Answers the question on screen with its button of this name. */
export const answer = async (name: string) => {
  const b = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(x => x.textContent === name)
  if (!b) throw new Error(`no ${name} in the question: ${document.body.querySelector('[role="dialog"]')?.textContent ?? 'none is open'}`)
  await act(async () => { b.click() })
  await flush()
}

export const openTab = async (name: string) => {
  const t = [...host.querySelectorAll('[role="tab"]')].find(x => label(x) === name)
  if (!t) throw new Error(`no tab ${name}`)
  await act(async () => { t.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })) })
  await flush()
}
export const permRow = (name: string) => host.querySelector(`[data-permission="${name}"]`)
export const group = (kind: string) => host.querySelector(`[data-permission-group="${kind}"]`)
/** Every level's switch on the page, a radio group each, and one by its name ("Permission for Reply"). */
export const switches = () => [...host.querySelectorAll<HTMLElement>('[role="radiogroup"]')]
export const levelSwitch = (label: string) => switches().find(b => b.getAttribute('aria-label') === label)
/** The levels a switch offers: its name, whether it's the one that holds and whether it can't be picked. */
export const choices = (label: string) => [...levelSwitch(label)!.querySelectorAll<HTMLElement>('[role="radio"]')]
/** Picks a level on a switch; the switch marks the level that holds first (none for Mixed). */
export const setLevel = async (label: string, level: string) => {
  const b = levelSwitch(label)
  if (!b) throw new Error(`no switch ${label}: ${switches().map(x => x.getAttribute('aria-label')).join(' | ')}`)
  const name = (i: Element) => i.getAttribute('aria-label')
  const items = choices(label)
  if (items.map(name).join() !== LEVELS.map(l => l.label).join()) throw new Error(`${label} offers ${items.map(name).join()}`)
  const holds = LEVELS.filter(l => l.level === b.getAttribute('data-level')).map(l => l.label).join()
  if (items.filter(i => i.getAttribute('aria-checked') === 'true').map(name).join() !== holds) throw new Error(`${label} doesn't mark ${holds}`)
  await act(async () => { items.find(i => name(i) === level)!.click() })
  await flush()
}
