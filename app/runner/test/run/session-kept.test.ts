// The session core on a kept process (the root said `keep`; src/session/keep.ts): one streaming query over the chat's
// messages, each its own turn. The harness is the session tests' own (support/session-harness.ts).
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { monotonicMs } from '../../src/protocol/local.ts'
import type { QueryFn } from '../../src/session/core.ts'
import { KEEP_BUDGET_TURNS } from '../../src/session/keep.ts'
import { countGuard } from '../../../shared/testing/count-guard.ts'
import { fakeEgress, listedTool, type FakeEgress } from './support/fake-egress.ts'
import { assistant, config, connectedMcp, deferredResult, harness, result, toolUse, types, waitForTicks } from './support/session-harness.ts'
import { gate, testQueryGuards } from './support/test-seams.ts'

describe('runSession: a kept process (the root said `keep`)', () => {
  // A kept process takes the chat's next messages on one streaming query. Ways it could fail, written first:
  // - a later message starts a second query, or the first message's turn never ends because the input stays open;
  // - the query's budget is the per-turn ceiling (the SDK counts it across the query, so a later turn is cut early),
  //   or `maxTurns` is multiplied with it (the SDK resets that per message);
  // - a later turn reports the query's running cost as its own, or keeps the last turn's per-turn limits (its files
  //   count, its tool calls);
  // - a turn that failed, was interrupted, stopped or paused for a question still says `idle`;
  // - anything from the query or the root while idle but the next run is let by, or what the query says after the next
  //   run came and before its message went in is read as that run's;
  // - a later turn keeps the last one's tool list when it gained a tool (or the CLI lacks one), reconnects a server whose
  //   list gained none, reads the lists itself (the root does), lets a message go in while the CLI holds a tool the root
  //   no longer read, or after a reconnect that threw; or it keeps the last one's files (one deleted from the chat, one
  //   never saved), tool calls, live words or timing.
  const said = (m: SDKUserMessage) => {
    const c = m.message.content
    return typeof c === 'string' ? c : (c as { type: string; text?: string }[]).map((b) => b.text ?? '').join('')
  }
  const turnEnd = (numTurns: number, total: number, over: Record<string, unknown> = {}) => ({ ...(result as object), num_turns: numTurns, total_cost_usd: total, ...over }) as unknown as SDKMessage
  type Answer = (i: number, text: string, p: Parameters<QueryFn>[0]) => AsyncGenerator<SDKMessage>
  /** One query over the run's messages: `answer` writes each message's turn. */
  function keptQuery(answer: Answer, mcp?: (p: Parameters<QueryFn>[0]) => Partial<ReturnType<typeof connectedMcp>>) {
    const calls: Parameters<QueryFn>[0][] = []
    const texts: string[] = []
    let interrupts = 0
    const query: QueryFn = (params) => {
      calls.push(params)
      async function* gen() {
        if (typeof params.prompt === 'string') return yield* answer(0, params.prompt, params)
        let i = 0
        for await (const m of params.prompt) {
          texts.push(said(m))
          yield* answer(i++, said(m), params)
        }
      }
      return Object.assign(gen(), { interrupt: async () => void interrupts++ }, connectedMcp(params), mcp?.(params) ?? {})
    }
    return { query, calls, texts, interrupts: () => interrupts }
  }
  const idles = (h: ReturnType<typeof harness>) => h.sent.filter((m) => m.type === 'idle').length
  const run = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ type: 'run', config: config({ prompt: 'one', maxBudgetUsd: 2, maxTurns: 8, ...over }), keep: true, ...extra })
  const terminals = (h: ReturnType<typeof harness>) => h.events().filter((e: { type: string }) => e.type === 'finished' || e.type === 'failed')

  it('two messages, one query: each its own turn and cost; the budget covers KEEP_BUDGET_TURNS ceilings, maxTurns stays per turn', async () => {
    const q = keptQuery(async function* (i) {
      yield assistant
      yield turnEnd(1, [0.3, 0.5][i]!)
    })
    const h = harness(q.query)
    h.deliver(run())
    await waitForTicks(() => idles(h) === 1)
    expect(types(h.events())).toEqual(['sdk', 'sdk', 'checkpoint', 'finished'])
    h.deliver(run({ prompt: 'two', runId: 'r2' }, { keep: undefined }))
    await waitForTicks(() => idles(h) === 2)
    expect(q.calls, countGuard('for a kept turn (a chat\'s second message)', 'session starts (one query per kept process; a start loads the whole session)', 'runner/test/run/session-kept.test.ts')).toHaveLength(1)
    expect(q.texts).toEqual(['one', 'two'])
    expect(q.calls[0]!.options.maxBudgetUsd).toBe(2 * KEEP_BUDGET_TURNS)
    // The SDK resets its turn count per message (agent-loop "Turns and budget"): the per-turn limit, unchanged.
    expect(q.calls[0]!.options.maxTurns).toBe(8)
    expect(terminals(h).map((e: { costUsd?: number }) => e.costUsd)).toEqual([0.3, expect.closeTo(0.2, 9)])
    expect(types(h.events())).toEqual(['sdk', 'sdk', 'checkpoint', 'finished', 'sdk', 'sdk', 'checkpoint', 'finished'])
    // The root closes the channel (it ends a kept process by killing it; this is the same end seen from inside).
    h.close()
    await h.done
    expect(h.logs).toContainEqual({ type: 'kept_session_ended', why: 'the channel to the root closed' })
  })

  it('without `keep` the query is today’s: the prompt’s own stream, the per-turn budget, no idle', async () => {
    const q = keptQuery(async function* () {
      yield turnEnd(1, 0.1)
    })
    const h = harness(q.query)
    h.deliver(run({}, { keep: undefined }))
    await h.done
    expect(q.calls[0]!.options.maxBudgetUsd).toBe(2)
    expect(idles(h)).toBe(0)
  })

  it('per-turn limits start afresh each turn: a file each, with one file allowed per turn', async () => {
    const egress = fakeEgress()
    const q = keptQuery(async function* (i, _t, { options }) {
      writeFileSync(join(options.cwd!, 'outputs', `turn-${i}.txt`), `turn ${i}`)
      yield turnEnd(1, 0.1 * (i + 1))
    })
    const h = harness(q.query, testQueryGuards, { egress })
    const caps = { maxFileBytes: 1000, maxFilesPerTurn: 1, maxRestoreBytes: 1000, allowedTypes: ['text/plain'] }
    h.deliver(run({ fileCaps: caps }))
    await waitForTicks(() => idles(h) === 1)
    h.deliver(run({ prompt: 'two', runId: 'r2', fileCaps: caps }, { keep: undefined }))
    await waitForTicks(() => idles(h) === 2)
    expect(h.events().filter((e: { type: string }) => e.type === 'file_saved').map((e: { path: string }) => e.path)).toEqual(['outputs/turn-0.txt', 'outputs/turn-1.txt'])
    expect(h.events().some((e: { type: string }) => e.type === 'file_refused')).toBe(false)
    h.close()
    await h.done
  })

  it.each([
    ['an error result', turnEnd(1, 0.1, { subtype: 'error_max_turns', is_error: true })],
    ['a pause for a question (a deferred call)', deferredResult('t1')],
  ])('not kept after %s: no idle, the input ends and the process with it', async (_what, end) => {
    const q = keptQuery(async function* () {
      if ((end as { deferred_tool_use?: unknown }).deferred_tool_use !== undefined) yield toolUse('t1')
      yield end
    })
    const h = harness(q.query)
    h.deliver(run())
    await h.done
    expect(idles(h)).toBe(0)
    expect(terminals(h)).toHaveLength(1)
  })

  it.each(['interrupt', 'stop'])('not kept after an %s', async (what) => {
    const { promise: answered, open } = gate()
    const q = keptQuery(async function* () {
      yield assistant
      await answered
      yield turnEnd(1, 0.1, what === 'interrupt' ? { subtype: 'error_during_execution', is_error: true } : {})
    })
    const h = harness(q.query)
    h.deliver(run())
    await waitForTicks(() => h.events().some((e: { type: string }) => e.type === 'sdk'))
    h.deliver(what === 'interrupt' ? { type: 'interrupt' } : { type: 'stop', endWithinMs: 5000 })
    open()
    await h.done
    expect(idles(h)).toBe(0)
  })

  it('a query that says anything while idle ends the process; so does any root message but the next run', async () => {
    const { promise: later, open } = gate()
    const q = keptQuery(async function* () {
      yield turnEnd(1, 0.1)
      await later
      yield { type: 'system', subtype: 'task_notification' } as unknown as SDKMessage
    })
    const h = harness(q.query)
    h.deliver(run())
    await waitForTicks(() => idles(h) === 1)
    open()
    await h.done
    expect(h.logs).toContainEqual({ type: 'kept_session_ended', why: 'the query sent system while idle' })

    const q2 = keptQuery(async function* () {
      yield turnEnd(1, 0.1)
    })
    const h2 = harness(q2.query)
    h2.deliver(run())
    await waitForTicks(() => idles(h2) === 1)
    h2.deliver({ type: 'interrupt' })
    await h2.done
    expect(h2.logs).toContainEqual({ type: 'kept_session_ended', why: 'a message from the root while idle' })
    expect(q2.texts).toEqual(['one'])
  })

  const proxied = { env: { INHOUSE_PROXY_URL: 'http://127.0.0.1:8081' } }

  /** A kept query over the egress's tool servers, with a CLI that holds each server's list from its last connect. */
  function keptOverServers(egress: FakeEgress, over: (cli: ReturnType<typeof connectedMcp>, p: Parameters<QueryFn>[0]) => Partial<ReturnType<typeof connectedMcp>> = () => ({})) {
    const trace: string[] = []
    let cli!: ReturnType<typeof connectedMcp>
    const q = keptQuery(
      async function* (i, text) {
        trace.push(`message ${text}`)
        yield turnEnd(1, 0.1 * (i + 1))
      },
      (params) => {
        cli = connectedMcp(params, egress)
        const reconnect = cli.reconnectMcpServer
        cli.reconnectMcpServer = async (name: string) => (trace.push(`reconnect ${name}`), reconnect(name))
        return { ...cli, ...over(cli, params) }
      },
    )
    // The session reads no list itself: the root does (src/server/kept-tools.ts).
    const reads = { n: 0 }
    const real = egress.fetch
    egress.fetch = async (url, init) => {
      if (new URL(url).pathname in egress.mcpTools) reads.n++
      return real(url, init)
    }
    const h = harness(q.query, testQueryGuards, { ...proxied, egress })
    const servers = () => Object.keys(q.calls[0]!.options.mcpServers ?? {})
    return { q, h, trace, reads, servers, cli: () => cli }
  }
  const timings = (h: ReturnType<typeof harness>) => h.sent.filter((m) => m.type === 'event' && (m.event.type === 'finished' || m.event.type === 'failed')).map((m) => m.event.timing)
  const route = { inhouse: '/mcp/', apps: '/hub/', actions: '/actions/' } as const
  /** The root's word on a kept turn's lists, as it reads them from the egress now (`gained`: the servers that did). */
  const listsNow = (egress: FakeEgress, servers: readonly (keyof typeof route)[], gained: readonly string[] = []) =>
    Object.fromEntries(servers.map((n) => [n, { names: egress.mcpTools[route[n]]!.map((t) => t.name), gained: gained.includes(n) }]))
  const ALL = ['inhouse', 'apps', 'actions'] as const

  it('a kept turn whose lists gained nothing reconnects none and reads none: the message goes straight in', async () => {
    const egress = fakeEgress()
    const k = keptOverServers(egress)
    k.h.deliver(run({ actions: true }))
    await waitForTicks(() => idles(k.h) === 1)
    expect(k.servers()).toEqual([...ALL])
    k.h.deliver(run({ prompt: 'two', runId: 'r2', actions: true }, { keep: undefined, toolLists: listsNow(egress, ALL) }))
    await waitForTicks(() => idles(k.h) === 2)
    const file = 'runner/test/run/session-kept.test.ts'
    expect(k.cli().reconnects, countGuard('before a kept turn\'s message goes in', 'tool server reconnects (each is 3 requests in a row to the Worker, one server after another)', file)).toEqual([])
    expect(k.reads.n, countGuard('before a kept turn\'s message goes in', 'tool list reads by the session (the root reads them)', file)).toBe(0)
    expect(k.trace).toEqual(['message one', 'message two'])
    expect(timings(k.h).map((t) => t.reconnects)).toEqual([undefined, 0])
    k.h.close()
    await k.h.done
  })

  it.each([
    ['its list gained a tool (the root says so)', (e: FakeEgress): void => void e.mcpTools['/hub/']!.push(listedTool('desk_search')), ['apps'], () => ({}), 'gained'],
    ['the CLI lacks a tool the root read (connected between the CLI\'s list and the root\'s first read)', (e: FakeEgress): void => void e.mcpTools['/hub/']!.push(listedTool('desk_search')), [], () => ({}), 'names'],
    ['the CLI says nothing of its tools', () => {}, [], (cli: ReturnType<typeof connectedMcp>) => ({ mcpServerStatus: async () => (await cli.mcpServerStatus()).map((s) => (s.name === 'apps' ? { name: s.name, status: s.status } : s)) }), 'names'],
  ] as const)('a kept turn where %s: only that server reconnects, and the CLI holds the list read now before the message', async (_what, change, gained, over, why) => {
    const egress = fakeEgress()
    const k = keptOverServers(egress, over)
    k.h.deliver(run({ actions: true }))
    await waitForTicks(() => idles(k.h) === 1)
    change(egress)
    k.h.deliver(run({ prompt: 'two', runId: 'r2', actions: true }, { keep: undefined, toolLists: listsNow(egress, ALL, gained) }))
    await waitForTicks(() => idles(k.h) === 2)
    expect(k.trace).toEqual(['message one', 'reconnect apps', 'message two'])
    expect(k.h.logs).toContainEqual({ type: 'mcp_reconnected', servers: `apps (${why})` })
    expect(timings(k.h).at(-1).reconnects).toBe(1)
    k.h.close()
    await k.h.done
    expect(k.cli().reconnects).toEqual(['apps'])
  })

  it('a kept turn where the CLI holds a tool the root no longer read: no reconnect (the model would keep it), the turn fails before its message, not kept', async () => {
    const egress = fakeEgress()
    const k = keptOverServers(egress)
    k.h.deliver(run())
    await waitForTicks(() => idles(k.h) === 1)
    egress.mcpTools['/hub/'] = []
    k.h.deliver(run({ prompt: 'two', runId: 'r2' }, { keep: undefined, toolLists: listsNow(egress, ['inhouse', 'apps']) }))
    await k.h.done
    expect(terminals(k.h).at(-1)).toMatchObject({ type: 'failed', reason: 'session_crashed', message: "the run's tools didn't connect: apps (a tool removed)" })
    expect(k.trace).toEqual(['message one'])
    expect(idles(k.h)).toBe(1)
  })

  it('a kept run without the root\'s lists fails loud before its message', async () => {
    const egress = fakeEgress()
    const k = keptOverServers(egress)
    k.h.deliver(run())
    await waitForTicks(() => idles(k.h) === 1)
    k.h.deliver(run({ prompt: 'two', runId: 'r2' }, { keep: undefined }))
    await k.h.done
    expect(terminals(k.h).at(-1)).toMatchObject({ type: 'failed', reason: 'sdk_error', message: 'a kept run came without its tool lists' })
    expect(k.trace).toEqual(['message one'])
  })

  it('a server the CLI no longer holds connected reconnects; one whose reconnect throws fails the turn, though the CLI still says connected', async () => {
    const egress = fakeEgress()
    let down: 'once' | 'throws' | null = null
    const k = keptOverServers(egress, (cli) => ({
      mcpServerStatus: async () => (await cli.mcpServerStatus()).map((s) => (s.name === 'apps' && down === 'once' ? { ...s, status: 'failed' as const } : s)),
      reconnectMcpServer: async (name: string) => {
        await cli.reconnectMcpServer(name)
        if (name === 'apps' && down === 'once') down = null
        // The CLI keeps saying `connected` with its old list: only the throw says the list is unknown.
        if (name === 'apps' && down === 'throws') throw new Error(`MCP server "${name}" did not reconnect`)
      },
    }))
    k.h.deliver(run())
    await waitForTicks(() => idles(k.h) === 1)
    down = 'once'
    k.h.deliver(run({ prompt: 'two', runId: 'r2' }, { keep: undefined, toolLists: listsNow(egress, ['inhouse', 'apps']) }))
    await waitForTicks(() => idles(k.h) === 2)
    expect(k.trace).toEqual(['message one', 'reconnect apps', 'message two'])
    expect(k.h.logs).toContainEqual({ type: 'mcp_reconnected', servers: 'apps (failed)' })
    down = 'throws'
    egress.mcpTools['/hub/']!.push(listedTool('desk_search'))
    k.h.deliver(run({ prompt: 'three', runId: 'r3' }, { keep: undefined, toolLists: listsNow(egress, ['inhouse', 'apps'], ['apps']) }))
    await k.h.done
    expect(terminals(k.h).at(-1)).toMatchObject({ type: 'failed', reason: 'session_crashed', message: "the run's tools didn't connect: apps (reconnect failed)" })
    expect(k.q.texts).toEqual(['one', 'two'])
    expect(idles(k.h)).toBe(2)
    expect(k.h.logs).toContainEqual(expect.objectContaining({ type: 'mcp_reconnect_failed', server: 'apps', status: 'gained' }))
    expect(timings(k.h).at(-1).reconnects).toBe(0)
  })

  it('a stop while a kept turn reconnects a server: that run ends stopped, its message never goes in', async () => {
    const egress = fakeEgress()
    const { promise: held, open } = gate()
    let reconnecting = false
    const k = keptOverServers(egress, (cli) => ({
      reconnectMcpServer: async (name: string) => {
        reconnecting = true
        await held
        await cli.reconnectMcpServer(name)
      },
    }))
    k.h.deliver(run())
    await waitForTicks(() => idles(k.h) === 1)
    egress.mcpTools['/hub/']!.push(listedTool('desk_search'))
    k.h.deliver(run({ prompt: 'two', runId: 'r2' }, { keep: undefined, toolLists: listsNow(egress, ['inhouse', 'apps'], ['apps']) }))
    await waitForTicks(() => reconnecting)
    k.h.deliver({ type: 'stop', endWithinMs: 2000 })
    open()
    await k.h.done
    expect(terminals(k.h).at(-1)).toMatchObject({ type: 'failed', reason: 'stopped' })
    expect(k.q.texts).toEqual(['one'])
  })

  it('what the query says after the next run came and before its message went in fails that run and ends the process', async () => {
    const { promise: reconnecting, open: reconnect } = gate()
    const { promise: later, open: speak } = gate()
    let reconnects = 0
    const q = keptQuery(
      async function* () {
        yield turnEnd(1, 0.1)
        await later
        yield { type: 'system', subtype: 'task_notification' } as unknown as SDKMessage
      },
      () => ({ reconnectMcpServer: async () => void (++reconnects === 1 && (await reconnecting)) }),
    )
    const h = harness(q.query, testQueryGuards, proxied)
    h.deliver(run())
    await waitForTicks(() => idles(h) === 1)
    const before = h.events().length
    h.deliver(run({ prompt: 'two', runId: 'r2' }, { keep: undefined, toolLists: { inhouse: { names: [], gained: true }, apps: { names: [], gained: false } } }))
    await waitForTicks(() => reconnects > 0)
    speak()
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
    reconnect()
    await h.done
    const second = h.events().slice(before)
    expect(second.some((e: { type: string }) => e.type === 'sdk')).toBe(false)
    expect(second.at(-1)).toMatchObject({ type: 'failed', reason: 'sdk_error', message: 'the query sent system between turns' })
    expect(q.texts).toEqual(['one'])
    expect(idles(h)).toBe(1)
  })

  it('a later turn starts its own tool calls, live words and timing', async () => {
    const ev = (event: Record<string, unknown>) => ({ type: 'stream_event', parent_tool_use_id: null, uuid: 'x', session_id: 's', event }) as unknown as SDKMessage
    const q = keptQuery(async function* (i) {
      yield ev({ type: 'message_start' })
      yield ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `turn ${i}` } })
      // Turn 1 makes a call that gets no result in the turn; turn 2's lone call is deferred only if the count began again.
      if (i === 0) {
        yield toolUse('t1')
        yield turnEnd(1, 0.1)
      } else {
        yield toolUse('t2')
        yield deferredResult('t2')
      }
    })
    const h = harness(q.query)
    // Run 1 counts from the clock's zero, run 2 from a time ahead of now (its marks clamp to 0): a turn on the first
    // run's timing would show marks past `started`.
    const started = monotonicMs()
    h.deliver(run({}, { live: true, t0: 0 }))
    await waitForTicks(() => idles(h) === 1)
    const framesBefore = h.sent.filter((m) => m.type === 'live').length
    h.deliver(run({ prompt: 'two', runId: 'r2' }, { keep: undefined, live: true, t0: monotonicMs() + 1_000_000 }))
    await h.done
    expect(h.events().filter((e: { type: string }) => e.type === 'deferred')).toEqual([{ type: 'deferred', toolUseId: 't2', toolName: 'mcp__inhouse__question_ask', input: { q: 'which?' } }])
    const frames = h.sent.filter((m) => m.type === 'live').map((m) => m.frame)
    expect(frames.slice(framesBefore)).toEqual(frames.slice(0, framesBefore).map((f: { text?: string }) => (f.text === undefined ? f : { ...f, text: 'turn 1' })))
    // Each terminal's marks count from its own run's t0.
    const marks = h.sent.filter((m) => m.type === 'event' && (m.event.type === 'finished' || m.event.type === 'failed')).map((m) => Object.values(m.event.timing.marks as Record<string, number>))
    expect(marks).toHaveLength(2)
    expect(Math.min(...marks[0]!)).toBeGreaterThanOrEqual(Math.floor(started))
    expect(marks[1]!.every((m) => m === 0)).toBe(true)
  })

  it('a later turn sees only the chat\'s files: one deleted from the chat and one never saved are gone, scratch files stay', async () => {
    const egress = fakeEgress()
    const seen: unknown[] = []
    const q = keptQuery(async function* (i, _t, { options }) {
      const out = join(options.cwd!, 'outputs')
      if (i === 0) {
        writeFileSync(join(out, 'a.txt'), 'A')
        writeFileSync(join(out, 'b.txt'), 'B')
        writeFileSync(join(options.cwd!, 'scratch.txt'), 'S')
      } else seen.push(readdirSync(out).sort(), existsSync(join(options.cwd!, 'scratch.txt')))
      yield turnEnd(1, 0.1 * (i + 1))
    })
    const h = harness(q.query, testQueryGuards, { egress })
    // One file per turn: b.txt is refused, never saved.
    const caps = { maxFileBytes: 1000, maxFilesPerTurn: 1, maxRestoreBytes: 1000, allowedTypes: ['text/plain'] }
    h.deliver(run({ fileCaps: caps }))
    await waitForTicks(() => idles(h) === 1)
    expect(h.events().filter((e: { type: string }) => e.type === 'file_saved').map((e: { path: string }) => e.path)).toEqual(['outputs/a.txt'])
    expect([...egress.files.keys()]).toEqual(['outputs/a.txt'])
    // The person deletes a.txt from the chat before the next message.
    egress.files.delete('outputs/a.txt')
    h.deliver(run({ prompt: 'two', runId: 'r2', fileCaps: caps }, { keep: undefined }))
    await waitForTicks(() => idles(h) === 2)
    expect(seen).toEqual([[], true])
    expect(h.logs).toContainEqual({ type: 'files_swept', removed: 2 })
    h.close()
    await h.done
  })

  it('an interrupt that comes after the result, while the turn still saves, is not kept either', async () => {
    const egress = fakeEgress()
    const { promise: held, open } = gate()
    let appending = false
    egress.onAppend = async () => {
      appending = true
      await held
    }
    const q = keptQuery(async function* (_i, _t, { options }) {
      // The turn's last append is still in flight at its result: the checkpoint waits for it.
      void options.sessionStore!.append({ projectKey: 'k', sessionId: String(options.sessionId) }, [{ type: 'user', uuid: 'u1' }])
      yield turnEnd(1, 0.1)
    })
    const h = harness(q.query, testQueryGuards, { egress })
    h.deliver(run())
    await waitForTicks(() => appending && h.events().some((e: { type: string }) => e.type === 'sdk'))
    h.deliver({ type: 'interrupt' })
    open()
    await h.done
    expect(terminals(h)).toEqual([expect.objectContaining({ type: 'finished' })])
    expect(idles(h)).toBe(0)
  })
})
