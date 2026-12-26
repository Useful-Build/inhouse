// The session core's test harness (src/session/core.ts): a fake channel to the root, a fake egress, a work folder per
// session, and the fake SDK messages the session tests share (session.test.ts, session-kept.test.ts).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { afterAll } from 'vitest'
import type { Preview } from '../../../src/files/convert.ts'
import type { LineResult } from '../../../src/protocol/ndjson.ts'
import { runSession, type QueryFn } from '../../../src/session/core.ts'
import type { QueryGuards } from '../../../src/session/seam.ts'
import type { StartupFn } from '../../../src/session/spare.ts'
import { PROXY_URL, fakeEgress, type FakeEgress } from './fake-egress.ts'
import { runStart } from './root-client.ts'
import { testQueryGuards } from './test-seams.ts'

export const result = { type: 'result', subtype: 'success', is_error: false, num_turns: 2, total_cost_usd: 0.01, usage: { input_tokens: 5 } } as unknown as SDKMessage
export const assistant = { type: 'assistant', message: { content: [] } } as unknown as SDKMessage

const cwds: string[] = []
afterAll(() => {
  for (const d of cwds) rmSync(d, { recursive: true, force: true })
})
export function workDir() {
  const d = mkdtempSync(join(tmpdir(), 'runner-session-'))
  cwds.push(d)
  return d
}

export function harness(query: QueryFn, guards: QueryGuards = testQueryGuards, opts: { egress?: FakeEgress; auditTimeoutMs?: number; cwd?: string; env?: Record<string, string>; preview?: Preview; startup?: StartupFn } = {}) {
  const sent: any[] = []
  let handler: (line: LineResult) => void = () => {}
  let onClose: () => void = () => {}
  const egress = opts.egress ?? fakeEgress()
  const cwd = opts.cwd ?? workDir()
  const logs: Record<string, unknown>[] = []
  const done = runSession({
    channel: { send: (m) => void sent.push(m), onMessage: (h) => (handler = h), onClose: (h) => (onClose = h) },
    query,
    guards,
    cwd,
    env: { PATH: '/bin', NODE_CHANNEL_FD: '3', NODE_CHANNEL_SERIALIZATION_MODE: 'json', ...opts.env },
    io: { fetch: egress.fetch, proxyUrl: PROXY_URL },
    log: (e) => logs.push(e),
    auditTimeoutMs: opts.auditTimeoutMs,
    ...(opts.preview ? { preview: opts.preview } : {}),
    ...(opts.startup ? { startup: opts.startup } : {}),
  })
  // The terminal event's timing (its marks are clock readings) is left out here; `timing()` reads it, and its own tests
  // check it.
  const events = () => sent.filter((m) => m.type === 'event').map(({ event: { timing: _, ...e } }) => e)
  const timing = () => sent.find((m) => m.type === 'event' && (m.event.type === 'finished' || m.event.type === 'failed'))?.event.timing
  return { sent, events, timing, done, cwd, egress, logs, close: () => onClose(), deliver: (m: unknown) => handler({ ok: true, value: m }), deliverLine: (l: LineResult) => handler(l) }
}


export const config = (over = {}) => {
  const { runToken: _, ...c } = runStart(over)
  return c
}


/**
 * The SDK's MCP control calls for a query whose servers (if any) are all connected. With `egress`, as the CLI holds
 * them: each server's tool names as its last connect listed them from `egress.mcpTools` (at the query's start, then at
 * each reconnect or `setMcpServers`), and `reconnects` counts the reconnects.
 */
export function connectedMcp(params: Parameters<QueryFn>[0], egress?: FakeEgress): Omit<ReturnType<QueryFn>, 'interrupt' | typeof Symbol.asyncIterator> & { reconnects: string[] } {
  const names = Object.keys(params.options.mcpServers ?? {})
  const route: Record<string, string> = { inhouse: '/mcp/', apps: '/hub/', actions: '/actions/' }
  const listed = (n: string) => egress?.mcpTools[route[n]!]?.map((t) => ({ name: t.name }))
  const held = new Map(names.map((n) => [n, listed(n)]))
  const reconnects: string[] = []
  return {
    reconnects,
    initializationResult: async () => ({}) as Awaited<ReturnType<ReturnType<QueryFn>['initializationResult']>>,
    mcpServerStatus: async () => names.map((name) => ({ name, status: 'connected' as const, ...(egress ? { tools: held.get(name) } : {}) })),
    reconnectMcpServer: async (name: string) => {
      reconnects.push(name)
      held.set(name, listed(name))
    },
    setMcpServers: async (servers) => {
      for (const name of Object.keys(servers)) held.set(name, listed(name))
      return { added: Object.keys(servers), removed: [], errors: {} }
    },
  }
}

export const toolUse = (...ids: string[]) => ({ type: 'assistant', parent_tool_use_id: null, message: { content: ids.map((id) => ({ type: 'tool_use', id, name: 'mcp__inhouse__question_ask', input: {} })) } }) as unknown as SDKMessage
export const toolResult = (id: string) => ({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }) as unknown as SDKMessage
export const deferredResult = (id: string) => ({ ...(result as object), stop_reason: 'tool_deferred', deferred_tool_use: { id, name: 'mcp__inhouse__question_ask', input: { q: 'which?' } } }) as unknown as SDKMessage
export const types = (events: any[]) => events.map((e) => e.type)

/** The text a user message carries. */
export const said = (m: SDKUserMessage) => {
  const c = m.message.content
  return typeof c === 'string' ? c : (c as { text?: string }[]).map((b) => b.text ?? '').join('')
}

/** The harness's terminal events. */
export const terminals = (h: ReturnType<typeof harness>) => h.events().filter((e: { type: string }) => e.type === 'finished' || e.type === 'failed')
