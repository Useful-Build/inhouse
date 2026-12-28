// @vitest-environment jsdom
// The tool page's tools read: shown at once from the stored list, checked again in the background when it is old, and
// a tool's input schema read when its row opens. Ways it could break, written first:
//  - the page waits on the server's own list before it shows a tool, or never asks again when the stored list is old;
//  - a slow second read lands over a save's newer one, so the page saves at an old revision;
//  - a failed second read empties the page;
//  - a row shows a schema read for another definition of the tool, or shows nothing with no way to try again.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ConnectionTool, ConnectionToolsAnswer, ToolDetail } from '../../../agent/types'

const fake = vi.hoisted(() => ({
  read: vi.fn(), tools: vi.fn(), tool: vi.fn(), confirmTools: vi.fn(),
  memo: (() => { const seen = new WeakMap<object, unknown>(); return <T>(key: object, make: () => T): T => { if (!seen.has(key)) seen.set(key, make()); return seen.get(key) as T } })(),
  settings: {} as Record<string, string>, details: {} as Record<string, unknown>,
  me: { name: 'Dana', role: 'admin', can: { editTechnical: true, editBrandSettings: true } },
  ui: null as { toolTab: 'permissions' | null } | null,
}))
vi.mock('../../../agent', () => ({
  agent: {
    subscribe: () => () => undefined, me: () => fake.me, retry: vi.fn(), setToolPaused: vi.fn(), disconnectTool: vi.fn(),
    getSnapshot: () => fake.memo(fake.settings, () => ({ settings: fake.settings })),
    read: () => fake.memo(fake.details, () => ({ tools: { details: fake.details } })),
    setSetting: vi.fn(),
    connections: { read: fake.read, tools: fake.tools, tool: fake.tool, confirmTools: fake.confirmTools, setTrusted: vi.fn(), startSignIn: vi.fn() },
  },
  demo: null,
  now: () => Date.now(),
}))
vi.mock('../connect/leave', () => ({ leaveFor: vi.fn() }))
vi.mock('../../plugin-trail', () => ({ useOpenedFrom: () => null }))
vi.mock('../../../state/store', () => {
  const state = { go: vi.fn(), newChat: vi.fn(), showToast: vi.fn(), clearToast: vi.fn(), phone: false, toolTab: 'permissions' as 'permissions' | null, patch: (p: { toolTab?: 'permissions' | null }) => { Object.assign(state, p) } }
  fake.ui = state
  return { useUi: Object.assign(<T>(sel: (s: typeof state) => T): T => sel(state), { getState: () => state }) }
})

const { McpToolPage } = await import('./McpToolPage')
const { laterThan } = await import('./view')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const ID = 'mcp:kestreldesk' as const
const hash = (n: number): string => n.toString(16).padStart(64, '0')
const NOW = Date.now()
const SCHEMA = { type: 'object', properties: { status: { enum: ['open'] } } }
/** A tool as a brief list carries it: no input schema. */
const brief = (name: string, o: Partial<ConnectionTool> = {}): ConnectionTool => ({
  name, hubName: `kd_${name}`, title: null, description: `Does ${name}.`, defHash: hash(1), mode: 'read', confirmedHash: hash(1), hidden: null, readOnlyHint: true, class: 'read', start: 'read', ...o,
})
const snap = (tools: ConnectionTool[], o: Partial<ConnectionToolsAnswer> = {}): ConnectionToolsAnswer => ({
  generation: 1, rev: 1, list: { fetchedAt: { iso: new Date(NOW).toISOString(), ms: NOW }, ttlMs: 60_000, complete: true }, manifest: false, tools, ...o,
})
const deferred = <T,>() => { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  for (const f of [fake.read, fake.tools, fake.tool, fake.confirmTools]) f.mockReset()
  // The page opens on Permissions (a link to that tab).
  fake.ui!.toolTab = 'permissions'
  fake.read.mockResolvedValue({ id: ID, slug: 'kestreldesk', name: 'Kestrel Desk', about: '', generation: 1, rev: 1, transport: 'https', path: 'none', connector: null, destinations: null, era: null, settings: {}, trusted: false, paused: false, state: 'live', list: null })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const flush = () => act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve() })
const show = async () => {
  const connection = { id: ID, state: 'live' as const, path: 'none' as const, trusted: false, changed: 0 }
  const detail: ToolDetail = { name: 'Kestrel Desk', desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', accountId: ID, connection }
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(McpToolPage, { toolKey: ID, detail, connection }))))
  await flush()
}
const rows = () => [...host.querySelectorAll('[data-permission]')].map(r => r.getAttribute('data-permission'))
const open = async (name: string) => {
  await act(async () => { host.querySelector<HTMLButtonElement>(`[data-permission="${name}"] button[aria-label^="Show details for"]`)!.click() })
  await flush()
}
const state = () => host.querySelector('[data-schema-state]')?.getAttribute('data-schema-state') ?? null

describe('the tools show from the stored list, then from a newer one', () => {
  test('a fresh stored list is the only read', async () => {
    fake.tools.mockResolvedValue(snap([brief('list_tickets')], { stale: false }))
    await show()
    expect(rows()).toEqual(['list_tickets'])
    expect(fake.tools.mock.calls).toEqual([[ID, { stored: true, brief: true }]])
  })

  test('an old stored list shows at once, and the newer one replaces it when it comes', async () => {
    const later = deferred<ConnectionToolsAnswer>()
    fake.tools.mockImplementation((_id: string, view: { stored?: true }) => (view.stored ? Promise.resolve(snap([brief('list_tickets')], { stale: true })) : later.promise))
    await show()
    expect(rows()).toEqual(['list_tickets'])
    expect(fake.tools.mock.calls).toEqual([[ID, { stored: true, brief: true }], [ID, { brief: true }]])
    later.resolve(snap([brief('list_tickets'), brief('get_customer')]))
    await flush()
    expect(rows().sort()).toEqual(['get_customer', 'list_tickets'])
  })

  test('a second read that fails keeps the stored list on the page', async () => {
    fake.tools.mockImplementation((_id: string, view: { stored?: true }) => (view.stored ? Promise.resolve(snap([brief('list_tickets')], { stale: true })) : Promise.reject(new Error('down'))))
    await show()
    expect(rows()).toEqual(['list_tickets'])
    expect(host.querySelector('[data-tools-failed]')).toBeNull()
  })

  test('a second read from before a change never replaces what the page read after it', async () => {
    const later = deferred<ConnectionToolsAnswer>()
    fake.tools.mockImplementation((_id: string, view: { stored?: true }) => (view.stored ? Promise.resolve(snap([brief('list_tickets')], { stale: true, rev: 2 })) : later.promise))
    await show()
    later.resolve(snap([brief('list_tickets'), brief('get_customer')], { rev: 1 }))
    await flush()
    expect(rows()).toEqual(['list_tickets'])
  })

  test('a read is newer only by generation, then revision', () => {
    expect(laterThan({ generation: 1, rev: 3 }, { generation: 1, rev: 2 })).toBe(true)
    expect(laterThan({ generation: 2, rev: 1 }, { generation: 1, rev: 9 })).toBe(true)
    expect(laterThan({ generation: 1, rev: 2 }, { generation: 1, rev: 2 })).toBe(false)
    expect(laterThan({ generation: 1, rev: 9 }, { generation: 2, rev: 1 })).toBe(false)
  })
})

describe("a row reads its tool's input schema when it opens", () => {
  const given = () => host.querySelector('[data-row-fact="What it can be given"]')?.textContent?.replace('What it can be given', '')
  const fullText = async () => { await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent === 'See the full text')!.click() }) }
  beforeEach(() => fake.tools.mockResolvedValue(snap([brief('list_tickets')], { stale: false })))

  test('loading, then the schema of the definition the row stands for', async () => {
    const whole = deferred<ConnectionTool | null>()
    fake.tool.mockReturnValue(whole.promise)
    await show()
    expect(fake.tool).not.toHaveBeenCalled()
    await open('list_tickets')
    expect(fake.tool.mock.calls).toEqual([[ID, 'list_tickets']])
    expect(state()).toBe('loading')
    whole.resolve({ ...brief('list_tickets'), inputSchema: SCHEMA })
    await flush()
    expect(given()).toBe(Object.keys(SCHEMA.properties).join(', '))
    await fullText()
    expect(host.querySelector('[data-model-schema]')?.textContent).toBe(JSON.stringify(SCHEMA, null, 2))
    expect(state()).toBeNull()
  })

  test("a tool that changed since, or is gone, shows no other definition's schema", async () => {
    fake.tool.mockResolvedValue({ ...brief('list_tickets', { defHash: hash(2) }), inputSchema: SCHEMA })
    await show()
    await open('list_tickets')
    expect(state()).toBe('changed')
    expect(host.querySelector('[data-model-schema]')).toBeNull()
  })

  test('a failed read says so, and Try again reads it', async () => {
    fake.tool.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ ...brief('list_tickets'), inputSchema: SCHEMA })
    await show()
    await open('list_tickets')
    expect(state()).toBe('failed')
    await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent === 'Try again')!.click() })
    await flush()
    await fullText()
    expect(host.querySelector('[data-model-schema]')?.textContent).toBe(JSON.stringify(SCHEMA, null, 2))
  })

  test('a tool that takes nothing shows no schema and no note', async () => {
    fake.tool.mockResolvedValue({ ...brief('list_tickets'), inputSchema: {} })
    await show()
    await open('list_tickets')
    expect([state(), given()]).toEqual([null, 'Nothing'])
    expect(host.querySelector('[data-model-schema]')).toBeNull()
  })
})
