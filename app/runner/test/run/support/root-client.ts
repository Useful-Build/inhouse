import { expect } from 'vitest'
// Starts a root runner with the test seams on an ephemeral port and talks to it like the Worker does.
import type { AddressInfo } from 'node:net'
import { AuditPost, PROTOCOL_HEADER, PROTOCOL_VERSION, PushBatch, RunAdmission, type BootMarks, type RunEvent, type RunStart } from '../../../../shared/protocol/index.ts'
import { createRoot, type Root } from '../../../src/server/app.ts'
import { realTimers, type PushFetch, type Timers } from '../../../src/server/pusher.ts'
import type { SpawnSession } from '../../../src/server/session-host.ts'
import { nextLook } from './cli-harness.ts'
import { cleanup, testSessionUsers, type TestUsers } from './test-seams.ts'

/**
 * The Worker's egress as the root sees it (`/events/` and `/audit/`), in process: every push is parsed with the shared
 * `PushBatch` schema, events are kept per run deduped by seq (a gap or a reorder is recorded as a violation), and
 * `pushes` records every batch as sent. Tests steer it with `onPush` and `onAudit`.
 */
export type TestEgress = {
  fetch: PushFetch
  /** Each run's events as the Worker holds them (deduped by seq, in seq order). */
  events: Map<string, RunEvent[]>
  /** Every push as sent: run, first and last seq, and whether another batch of that run was still in flight. */
  pushes: { runId: string; from: number; to: number; overlapped: boolean }[]
  audits: AuditPost[]
  /** The run token each push and audit post carried, in order. */
  tokens: { route: 'events' | 'audit'; token: string | undefined }[]
  /** Seq gaps, reorders and schema failures seen. Must stay empty. */
  violations: string[]
  /** null: answer normally (200, ack up to the last seq held, `stop: stopRuns.has(runId)`). */
  onPush: (batch: PushBatch) => Response | null | Promise<Response | null>
  onAudit: (post: AuditPost) => Response | null | Promise<Response | null>
  stopRuns: Set<string>
  /** Resolves with a run's events once its `released` is held. */
  released(runId: string): Promise<RunEvent[]>
  /** Each tool server route's list, as its `tools/list` answers it (the root's reads for a kept process). */
  toolLists: Record<ToolRoute, { name: string; description: string; inputSchema: object }[]>
  /** Every list read: its route and token. */
  listReads: { route: ToolRoute; token: string | undefined }[]
  /** null: answer with `toolLists`. */
  onList: (route: ToolRoute) => Response | null | Promise<Response | null>
}

export type ToolRoute = '/mcp/' | '/hub/' | '/actions/'
const TOOL_ROUTES: readonly string[] = ['/mcp/', '/hub/', '/actions/']
const tool = (name: string) => ({ name, description: `${name}, a test tool`, inputSchema: { type: 'object' } })

export function testEgress(): TestEgress {
  const waiters = new Map<string, (() => void)[]>()
  const inFlight = new Set<string>()
  const eg: TestEgress = {
    events: new Map(),
    pushes: [],
    audits: [],
    tokens: [],
    violations: [],
    onPush: () => null,
    onAudit: () => null,
    stopRuns: new Set(),
    toolLists: { '/mcp/': [tool('memory_search')], '/hub/': [tool('desk_search')], '/actions/': [tool('desk_write')] },
    listReads: [],
    onList: () => null,
    async fetch(url, init) {
      const path = new URL(url).pathname
      if (TOOL_ROUTES.includes(path)) {
        const route = path as ToolRoute
        const rpc = JSON.parse(init.body) as { id: number; method: string }
        if (rpc.method !== 'tools/list') return new Response('not a list', { status: 400 })
        eg.listReads.push({ route, token: init.headers['x-inhouse-run-token'] })
        // As a fetch does, an abort ends the wait at once.
        const custom = await Promise.race([eg.onList(route), new Promise<never>((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason as Error), { once: true }))])
        if (custom) return custom
        return Response.json({ jsonrpc: '2.0', id: rpc.id, result: { tools: eg.toolLists[route] } })
      }
      if (path === '/audit/' || path === '/events/') eg.tokens.push({ route: path === '/audit/' ? 'audit' : 'events', token: init.headers['x-inhouse-run-token'] })
      if (path === '/audit/') {
        const post = AuditPost.parse(JSON.parse(init.body))
        const custom = await eg.onAudit(post)
        if (custom) return custom
        eg.audits.push(post)
        return new Response(null, { status: 204 })
      }
      if (path !== '/events/') return new Response('no route', { status: 404 })
      const parsed = PushBatch.safeParse(JSON.parse(init.body))
      if (!parsed.success) {
        eg.violations.push(`a batch that does not parse: ${parsed.error.message.slice(0, 200)}`)
        return new Response('bad batch', { status: 400 })
      }
      const batch = parsed.data
      const runId = batch.turnId
      eg.pushes.push({ runId, from: batch.events[0]!.seq, to: batch.events.at(-1)!.seq, overlapped: inFlight.has(runId) })
      inFlight.add(runId)
      try {
        const custom = await eg.onPush(batch)
        if (custom) return custom
        const held = eg.events.get(runId) ?? []
        for (const e of batch.events) {
          const next = held.length
          if (e.seq < next) continue
          if (e.seq > next) {
            eg.violations.push(`${runId}: seq ${e.seq} after ${next - 1}`)
            return new Response('gap', { status: 409 })
          }
          held.push(e)
        }
        eg.events.set(runId, held)
        if (held.at(-1)?.type === 'released') for (const w of waiters.get(runId) ?? []) w()
        return Response.json({ ackSeq: held.length - 1, stop: eg.stopRuns.has(runId) })
      } finally {
        inFlight.delete(runId)
      }
    },
    released(runId) {
      return new Promise((resolve) => {
        const ready = () => resolve(eg.events.get(runId) ?? [])
        if (eg.events.get(runId)?.at(-1)?.type === 'released') return ready()
        waiters.set(runId, [...(waiters.get(runId) ?? []), ready])
      })
    },
  }
  return eg
}

/** What a test root answers `GET /boot` with. */
export const TEST_BOOT_MARKS: BootMarks = { ca_wait_ms: 40, node_start_ms: 300, listen_ms: 12 }

export type TestRoot = Root & { url: string; logs: Record<string, unknown>[]; users: TestUsers; egress: TestEgress; close(): Promise<void> }

export async function startTestRoot(
  spawnSession: SpawnSession,
  opts: { stopGraceMs?: number; runTimeoutMs?: number; spareReadyMs?: number; users?: TestUsers; egress?: TestEgress; pushHeartbeatMs?: number; timers?: Timers; auditBackground?: boolean; streamLive?: boolean; sessionKeep?: boolean; sessionPrestart?: boolean; keepMax?: number; keepIdleMs?: number; storeDelta?: boolean; boot?: () => BootMarks; diskLow?: () => boolean } = {},
): Promise<TestRoot> {
  const logs: Record<string, unknown>[] = []
  const users = opts.users ?? testSessionUsers()
  const egress = opts.egress ?? testEgress()
  const root = createRoot({
    users,
    spawnSession,
    proxyPort: 9,
    egressUrl: 'http://egress.internal',
    fetch: egress.fetch,
    auditBackground: opts.auditBackground,
    streamLive: opts.streamLive,
    sessionKeep: opts.sessionKeep,
    sessionPrestart: opts.sessionPrestart,
    keepMax: opts.keepMax,
    keepIdleMs: opts.keepIdleMs,
    storeDelta: opts.storeDelta,
    timers: opts.timers,
    diskLow: opts.diskLow,
    pushHeartbeatMs: opts.pushHeartbeatMs,
    stopGraceMs: opts.stopGraceMs ?? 2000,
    runTimeoutMs: opts.runTimeoutMs ?? 60_000,
    // Longer than any test may run. With the real 3 s, a slow machine's spare was ended before it said `ready`, and
    // the test waiting for it failed for that. The limit itself has its own test, which sets it.
    spareReadyMs: opts.spareReadyMs ?? 45_000,
    memory: () => ({ totalBytes: null, availableBytes: null, rssBytes: 1, heapUsedBytes: 1 }),
    apiPeerAllowed: async () => true,
    boot: opts.boot ?? (() => TEST_BOOT_MARKS),
    log: (e) => logs.push(e),
  })
  await new Promise<void>((r) => root.server.listen(0, '127.0.0.1', r))
  const { port } = root.server.address() as AddressInfo
  return {
    ...root,
    url: `http://127.0.0.1:${port}`,
    logs,
    users,
    egress,
    async close() {
      await root.stopAll()
      root.server.closeAllConnections()
      await new Promise<void>((r) => root.server.close(() => r()))
      cleanup(users)
    },
  }
}

let n = 0
/** The pid and turn the session's answer names (fixtures/keep-session.ts). */
export function answeredBy(events: RunEvent[]): { pid: number; turn: number } {
  const text = JSON.stringify(events.filter((e) => e.type === 'sdk'))
  const m = /pid (\d+) turn (\d+)/.exec(text)
  if (m === null) throw new Error(`no answer in ${text.slice(0, 500)}`)
  return { pid: Number(m[1]), turn: Number(m[2]) }
}

export const released = (root: TestRoot, runId: string) => root.egress.events.get(runId)!.at(-1) as Extract<RunEvent, { type: 'released' }>

/** The run's terminal events. */
export const ends = (events: RunEvent[]) => events.filter((e) => e.type === 'finished' || e.type === 'failed')

/** A whole stream: numbered from 0, `started` first, and exactly one terminal event, last. */
export function expectOneEnd(events: RunEvent[]) {
  expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i))
  expect(events[0]?.type).toBe('started')
  const terminal = ends(events)
  expect(terminal).toHaveLength(1)
  expect(events.at(-1)).toBe(terminal[0])
}

export function runStart(over: Partial<RunStart> = {}): RunStart {
  n++
  return {
    runId: `run-${n}`,
    chatId: `chat-${n}`,
    sessionId: '7b0f8f0e-2a8c-4f4e-9d36-0c1c7f6b2a11',
    resume: false,
    prompt: 'echo:m:1',
    model: 'claude-sonnet-5-6',
    sideModel: 'claude-haiku-5-5',
    systemPrompt: '',
    attachments: [],
    expect: null,
    effort: 'medium',
    maxTurns: 8,
    maxBudgetUsd: 1,
    runToken: 'tok_0123456789abcdef0123',
    webFetchDomains: [],
    fileCaps: { maxFileBytes: 1_000_000, maxFilesPerTurn: 10, maxRestoreBytes: 10_000_000, allowedTypes: ['application/pdf'] },
    ...over,
  }
}

export const protocolHeaders = { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) }

/** POSTs a run (202) and waits for its `released`; the run's events as the egress holds them, `released` left out. */
export async function postRun(root: TestRoot, start: RunStart, version = PROTOCOL_VERSION, headers: Record<string, string> = {}): Promise<RunEvent[]> {
  return openRun(root, start, version, headers).done
}

/**
 * POSTs a run and follows its events at the egress: `events` is the live list (held so far, `released` and heartbeats
 * included); `done` resolves once `released` is held, with every event before it (heartbeats left out too);
 * `released` with the `released` event itself.
 */
export function openRun(root: TestRoot, start: RunStart, version = PROTOCOL_VERSION, headers: Record<string, string> = {}) {
  const admitted = (async () => {
    const res = await fetch(`${root.url}/runs`, { method: 'POST', headers: { ...protocolHeaders, ...headers, [PROTOCOL_HEADER]: String(version) }, body: JSON.stringify(start) })
    const text = await res.text()
    if (res.status !== 202) throw new Error(`POST /runs ${res.status}: ${text}`)
    RunAdmission.parse(JSON.parse(text))
  })()
  const all = admitted.then(() => root.egress.released(start.runId))
  return {
    get events(): RunEvent[] {
      return root.egress.events.get(start.runId) ?? []
    },
    admitted,
    done: all.then((es) => es.filter((e) => e.type !== 'released' && e.type !== 'heartbeat')),
    released: all.then((es) => es.at(-1)!),
  }
}

export async function post(root: TestRoot, path: string): Promise<number> {
  const res = await fetch(`${root.url}${path}`, { method: 'POST', headers: protocolHeaders })
  await res.body?.cancel()
  return res.status
}

/**
 * The root's run timeout, fired when the test says rather than by a real timer: pass `timers` and `runTimeoutMs` to
 * startTestRoot, wait for the run to be where the test needs it, then `fire()`. A real short timer raced the session's
 * start: on a busy host it fired before the session had its run (or its n events), and the test then saw a different,
 * equally right, end. Other timers stay real.
 */
export function heldRunTimeout() {
  const runTimeoutMs = 987_654
  const armed = new Map<symbol, () => void>()
  const timers: Timers = {
    ...realTimers,
    setTimeout: (fn, ms) => {
      if (ms !== runTimeoutMs) return realTimers.setTimeout(fn, ms)
      const handle = Symbol('held run timeout')
      armed.set(handle, fn)
      return handle
    },
    clearTimeout: (h) => (typeof h === 'symbol' ? void armed.delete(h) : realTimers.clearTimeout(h)),
  }
  return {
    timers,
    runTimeoutMs,
    /** How many runs have a timeout armed now (a run's end clears its own). */
    armed: () => armed.size,
    /** Fires the one armed run timeout. */
    fire() {
      if (armed.size !== 1) throw new Error(`expected one armed run timeout, found ${armed.size}`)
      const [[handle, fn]] = [...armed]
      armed.delete(handle)
      fn()
    },
    /** Fires every armed run timeout, for a root with several runs held at once. */
    fireAll() {
      const due = [...armed]
      armed.clear()
      for (const [, fn] of due) fn()
    },
  }
}

/** Polls a condition (no fixed sleep): resolves as soon as it holds, fails after 10 s. */
export async function waitFor(cond: () => boolean, what = 'condition') {
  const deadline = Date.now() + 10_000
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`${what} not met`)
    await nextLook()
  }
}
