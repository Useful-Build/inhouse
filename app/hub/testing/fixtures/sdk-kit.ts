// What the SDK wrapper's tests share (connectors/mcp/sdk.*.test.ts; tests only, never imported by hub code).
import { afterEach, beforeEach, expect, vi } from 'vitest'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import type { McpTarget } from '../../connectors/mcp/sdk'

const CONSOLE = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const

/** No console output from the hub or the SDK in any test of the calling file, nothing of a server's answer least of all. */
export function expectSilentConsole(): void {
  let spies: ReturnType<typeof vi.spyOn>[]
  beforeEach(() => {
    spies = CONSOLE.map(m => vi.spyOn(console, m).mockImplementation(() => {}))
  })
  afterEach(() => {
    for (const [i, s] of spies.entries()) expect(s, `console.${CONSOLE[i]}`).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })
}

export const target = (endpoint: string, extra: Partial<McpTarget> = {}): McpTarget => ({ endpoint, generation: 1, credential: null, ...extra })
export const def = (name: string, inputSchema: Record<string, unknown> = { type: 'object' }) => ({ name, inputSchema: inputSchema as { type: 'object' } })
export const WRITE = def('notes_write', { type: 'object', properties: { folder: { type: 'string', 'x-mcp-header': 'Folder' }, text: { type: 'string' } }, required: ['folder', 'text'] })

/** The JSON-RPC methods (and other HTTP methods) that reached a fixture endpoint, in order. */
export const wireOf = (fx: McpFixtures, url: string) => {
  const u = new URL(url)
  return fx.log.for(u.host, u.pathname).map(e => (e.method === 'POST' ? (e.rpc ?? 'POST') : e.method))
}

/**
 * Every timer delay set while `fn` runs: each request's deadline is one (oauth/http.ts `mcpFetch`), so a test holds
 * the time an operation may take as the deadlines it was given, never as a clock reading.
 */
export async function withDeadlines<T>(fn: () => Promise<T>): Promise<{ out: T; delays: number[] }> {
  const spy = vi.spyOn(globalThis, 'setTimeout')
  const out = await fn()
  const delays = spy.mock.calls.map(c => c[1]).filter((ms): ms is number => typeof ms === 'number')
  spy.mockRestore()
  return { out, delays }
}
