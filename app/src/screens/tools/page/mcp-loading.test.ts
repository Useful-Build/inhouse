// @vitest-environment jsdom
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ConnectionDetail, ToolDetail } from '../../../agent/types'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const fake = vi.hoisted(() => ({
  me: { name: 'Ada', can: { editTechnical: true, manageTeam: false, viewUsage: false, manageBrand: false } },
  read: vi.fn(),
  tools: vi.fn(),
  snapshot: { settings: {} },
}))

vi.mock('../../../agent', () => ({
  demo: null,
  now: () => 1_700_000_000_000,
  agent: {
    subscribe: () => () => {},
    me: () => fake.me,
    getSnapshot: () => fake.snapshot,
    retry: vi.fn(() => Promise.resolve()),
    setSetting: vi.fn(() => Promise.resolve()),
    setToggle: vi.fn(() => Promise.resolve()),
    disconnectTool: vi.fn(() => Promise.resolve({ revoked: true })),
    connections: {
      read: (...a: unknown[]) => fake.read(...a),
      tools: (...a: unknown[]) => fake.tools(...a),
      startSignIn: vi.fn(),
      confirmTools: vi.fn(),
      setTrusted: vi.fn(),
      remove: vi.fn(),
    },
  },
}))

vi.mock('../../plugin-trail', () => ({ useOpenedFrom: () => null }))
vi.mock('../../../state/store', () => {
  const uiState = {
    go: vi.fn(), newChat: vi.fn(), showToast: vi.fn(), clearToast: vi.fn(),
    phone: false, toolTab: null, patch: vi.fn(),
  }
  const useUi = Object.assign((pick: (s: typeof uiState) => unknown) => pick(uiState), { getState: () => uiState })
  return { useUi, useCtx: () => ({ data: { tools: { details: {} } } }) }
})

import { TooltipProvider } from '@/components/ui/tooltip'
import { McpToolPage } from './McpToolPage'

const detail: ToolDetail = {
  name: 'Kestrel Desk',
  desc: 'Help desk',
  ex: [],
  read: '',
  draft: '',
  run: '',
  conn: '',
  site: '',
  connection: { id: 'mcp:kestreldesk', state: 'live', path: 'signin', trusted: false, changed: 0 },
}

const at = { iso: '2026-12-13T20:00:00.000Z', ms: 1_699_999_000_000 }
const conn: ConnectionDetail = {
  id: 'mcp:kestreldesk',
  slug: 'kestreldesk',
  name: 'Kestrel Desk',
  about: 'Help desk',
  state: 'live',
  path: 'signin',
  transport: 'https',
  connector: null,
  era: null,
  settings: {},
  paused: false,
  trusted: false,
  generation: 1,
  rev: 1,
  destinations: { mcp: 'https://mcp.kestreldesk.com/mcp', metadata: [], issuer: null, authorize: 'https://auth.kestreldesk.com/authorize', token: null, registration: null, revoke: null },
  list: { fetchedAt: at, ttlMs: 300_000, complete: true },
}

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  fake.read.mockReset()
  fake.tools.mockReset().mockResolvedValue({ generation: 1, rev: 1, list: conn.list, manifest: false, tools: [] })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('McpToolPage connection card loading placeholders', () => {
  test('reserves Sign-in and Address rows while the connection read is in flight, then fills them when it lands', async () => {
    let settle!: (c: ConnectionDetail) => void
    fake.read.mockReturnValueOnce(new Promise<ConnectionDetail>(r => { settle = r }))
    await act(async () => root.render(createElement(TooltipProvider, null, createElement(McpToolPage, { toolKey: 'mcp:kestreldesk', detail, connection: detail.connection! }))))
    expect(host.querySelectorAll('[data-conn-loading]').length).toBe(2)
    expect(host.textContent).toContain('Since')
    expect(host.textContent).toContain('Address')
    await act(async () => { settle(conn); await Promise.resolve() })
    expect(host.querySelectorAll('[data-conn-loading]').length).toBe(0)
    expect(host.textContent).toContain('mcp.kestreldesk.com')
  })
})
