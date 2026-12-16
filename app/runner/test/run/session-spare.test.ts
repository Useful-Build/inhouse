// The session core on a spare (the root's `spare` message; src/session/spare.ts): the CLI starts ahead with `startup()`
// on the chat's launch, and the chat's first run takes its query. Ways it could fail, written first:
// - the spare's start-up resumes, loads the store or starts a query of its own (`query()`), or its run starts a second CLI;
// - a run on another launch than the spare's is served by it;
// - the first turn keeps the tool lists the spare's start-up got (no reconnect under the turn's token), or reads the
//   lists itself (the root reads them for the next turn, src/server/kept-tools.ts);
// - a spare whose servers connected at its start-up under its prestart token connects them again on its first turn
//   though the root's lists match, or doesn't connect again one that differs, or fails the turn over a tool the CLI holds
//   that the list no longer has (nothing went to the model yet, so a reconnect mends it);
// - a server that doesn't connect again on the first turn (the CLI's error for it, its status, or a call that throws)
//   lets the turn's message go in without its tools;
// - anything but the run while the spare waits is let by, or a start-up that failed leaves the process waiting;
// - a start-up that fails once the run came fails the run rather than start it as any first run starts;
// - the spare's `keep` is lost when its run comes without one;
// - an interrupt on the run that took the spare ends it with no terminal event, or with two;
// - a resumed spare says `query_started` for its idle start-up's load, or before its run's query starts, so a stop before
//   then reads as a query that ran (the Worker would mark the chat's session damaged).
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import type { QueryFn } from '../../src/session/core.ts'
import { KEEP_BUDGET_TURNS } from '../../src/session/keep.ts'
import type { StartupFn } from '../../src/session/spare.ts'
import { assistant, config, connectedMcp, harness, result, types, waitForTicks } from './support/session-harness.ts'
import { fakeEgress } from './support/fake-egress.ts'
import { testQueryGuards } from './support/test-seams.ts'

const said = (m: SDKUserMessage) => {
  const c = m.message.content
  return typeof c === 'string' ? c : (c as { text?: string }[]).map((b) => b.text ?? '').join('')
}

/** A first run's config and the spare launch it is on (the run config less the turn's own fields). */
function firstRun(over: Record<string, unknown> = {}) {
  const run = config({ prompt: 'hello', maxBudgetUsd: 2, ...over })
  const { runId: _r, prompt: _p, attachments: _a, resume: _re, expect: _e, titleFrom: _t, keepSession: _k, ...launch } = run
  return { run, launch }
}

/** A fake `startup()`: records its options; the warm query answers each message with one turn. */
function fakeStartup(opts: { fail?: 'at once' | 'later'; mcp?: (p: Parameters<QueryFn>[0]) => Partial<ReturnType<typeof connectedMcp>> } = {}) {
  const calls: Parameters<QueryFn>[0]['options'][] = []
  const texts: string[] = []
  const trace: string[] = []
  let interrupted: () => void = () => {}
  let failLater: (e: Error) => void = () => {}
  const startup: StartupFn = async ({ options }) => {
    calls.push(options)
    trace.push('startup')
    // A resume loads its transcript at start-up, before the CLI starts, as the SDK does.
    if (options.resume !== undefined) await options.sessionStore!.load({ projectKey: 'k', sessionId: options.resume })
    if (opts.fail === 'at once') throw new Error('the CLI did not start')
    if (opts.fail === 'later') await new Promise<never>((_, reject) => (failLater = reject))
    return {
      close: () => void trace.push('close'),
      query: (prompt) => {
        trace.push('warm query')
        const params = { prompt, options }
        async function* gen(): AsyncGenerator<SDKMessage> {
          for await (const m of prompt as AsyncIterable<SDKUserMessage>) {
            const text = said(m)
            texts.push(text)
            yield assistant
            if (text === 'hold') await new Promise<void>((r) => (interrupted = r))
            yield (text === 'hold' ? { ...(result as object), subtype: 'error_during_execution', is_error: true } : result) as SDKMessage
            if (typeof prompt === 'string') return
          }
        }
        return Object.assign(gen(), { interrupt: async () => void interrupted() }, connectedMcp(params), opts.mcp?.(params) ?? {}) as ReturnType<QueryFn>
      },
    }
  }
  return { startup, calls, texts, trace, failLater: (e: Error) => failLater(e) }
}

/** `query()` itself: a fresh CLI for the run. Counted; it answers as the warm one does. */
function freshQuery() {
  const calls: Parameters<QueryFn>[0][] = []
  const query: QueryFn = (params) => {
    calls.push(params)
    async function* gen(): AsyncGenerator<SDKMessage> {
      for await (const _ of params.prompt as AsyncIterable<SDKUserMessage>) {
        yield assistant
        yield result
      }
    }
    return Object.assign(gen(), { interrupt: async () => undefined }, connectedMcp(params)) as ReturnType<QueryFn>
  }
  return { query, calls }
}

const terminals = (h: ReturnType<typeof harness>) => h.events().filter((e: { type: string }) => e.type === 'finished' || e.type === 'failed')

describe('runSession: a spare (the root said `spare`)', () => {
  it('starts the CLI on its launch with no resume, and the first run takes that query: no second CLI', async () => {
    const s = fakeStartup()
    const fresh = freshQuery()
    const { run, launch } = firstRun()
    const h = harness(fresh.query, testQueryGuards, { startup: s.startup })
    h.deliver({ type: 'spare', launch })
    await waitForTicks(() => s.calls.length === 1)
    expect(s.calls[0]!.resume).toBeUndefined()
    expect(s.calls[0]!.sessionId).toBe(launch.sessionId)
    expect(s.calls[0]!.maxBudgetUsd).toBe(2)
    // Waiting: nothing sent but `ready`, no query yet.
    expect(h.sent.map((m) => m.type)).toEqual(['ready'])
    expect(s.trace).toEqual(['startup'])
    h.deliver({ type: 'run', config: run, previews: false, t0: 0 })
    await h.done
    expect(fresh.calls).toHaveLength(0)
    expect(s.trace).toEqual(['startup', 'warm query'])
    expect(s.texts).toEqual(['hello'])
    expect(types(terminals(h))).toEqual(['finished'])
    // The warm CLI's init is when the run took it.
    expect(h.timing()?.marks.sdk_init).toEqual(expect.any(Number))
  })

  it('a first run on another launch is refused: the spare never serves it', async () => {
    const s = fakeStartup()
    const fresh = freshQuery()
    const { launch } = firstRun()
    const h = harness(fresh.query, testQueryGuards, { startup: s.startup })
    h.deliver({ type: 'spare', launch })
    await waitForTicks(() => s.calls.length === 1)
    h.deliver({ type: 'run', config: firstRun({ model: 'claude-other' }).run, previews: false, t0: 0 })
    await h.done
    expect(terminals(h)).toEqual([expect.objectContaining({ type: 'failed', reason: 'protocol' })])
    expect(s.trace).toEqual(['startup'])
    expect(fresh.calls).toHaveLength(0)
  })

  it('the first turn connects each tool server again under its token before its message goes in, and reads no list itself', async () => {
    const trace: string[] = []
    const egress = fakeEgress()
    const lists: string[] = []
    const real = egress.fetch
    egress.fetch = async (url, init) => {
      const path = new URL(url).pathname
      if (path in egress.mcpTools) lists.push(path)
      return real(url, init)
    }
    let cli!: ReturnType<typeof connectedMcp>
    const sdkBefore: boolean[] = []
    const sets: unknown[] = []
    const s = fakeStartup({
      mcp: (params) => {
        cli = connectedMcp(params, egress)
        // Whether the run had said anything from the SDK by the connect: nothing may come before it.
        return {
          ...cli,
          reconnectMcpServer: async (name: string) => (trace.push(`reconnect ${name}`), cli.reconnectMcpServer(name)),
          setMcpServers: async (servers) => (trace.push(`set ${Object.keys(servers).join(',')}`), sets.push(servers), sdkBefore.push(h.events().some((e: { type: string }) => e.type === 'sdk')), cli.setMcpServers(servers)),
        }
      },
    })
    const { run, launch } = firstRun({ actions: true })
    const h = harness(freshQuery().query, testQueryGuards, { startup: s.startup, env: { INHOUSE_PROXY_URL: 'http://127.0.0.1:8081' }, egress })
    h.deliver({ type: 'spare', launch })
    await waitForTicks(() => s.calls.length === 1)
    h.deliver({ type: 'run', config: run, previews: false, t0: 0 })
    await h.done
    const servers = Object.keys(s.calls[0]!.mcpServers ?? {})
    expect(servers).toEqual(['inhouse', 'apps', 'actions'])
    // All in one call, the run's own server configs: the CLI connects them together (test/store/spare-startup.test.ts).
    expect(trace).toEqual([`set ${servers.join(',')}`])
    expect(sets).toEqual([s.calls[0]!.mcpServers])
    expect(sdkBefore).toEqual([false])
    expect(h.events().some((e: { type: string }) => e.type === 'sdk')).toBe(true)
    // The run's tools are the ones its servers give under its token, not the refused start-up's (none).
    for (const st of await cli.mcpServerStatus()) expect(st.tools!.map((t) => t.name)).toEqual(egress.mcpTools[{ inhouse: '/mcp/', apps: '/hub/', actions: '/actions/' }[st.name]!]!.map((t) => t.name))
    // The fake CLI lists without the egress: a list read here would be the session's own, and there is none.
    expect(lists.length).toBe(0)
    expect(types(terminals(h))).toEqual(['finished'])
    expect(h.logs).toContainEqual({ type: 'mcp_reconnected', servers: 'inhouse (spare), apps (spare), actions (spare)' })
    expect(h.timing().reconnects).toBe(3)
  })

  // The spare's servers connected at its start-up under its prestart token; the root sends the lists it read now (with
  // the turn's token) and whether each differs from the ones read then.
  const NOW = { inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['shopify_orders'], gained: false }, actions: { names: ['shopify_update'], gained: false } }
  it.each([
    ['every list as its start-up got it: nothing connects again, and the tools are ready before the message', NOW, []],
    ["one list that differs (this turn's tools switched off, say): only that server connects again", { ...NOW, apps: { names: ['shopify_orders'], gained: true } }, ['apps']],
    ['a tool the CLI holds that the list now lacks: connected again, never down (nothing went to the model yet)', { ...NOW, apps: { names: [], gained: true } }, ['apps']],
  ] as const)('a spare connected at its start-up, %s', async (_what, toolLists, again) => {
    const egress = fakeEgress()
    const trace: string[] = []
    const s = fakeStartup({
      mcp: (params) => {
        const cli = connectedMcp(params, egress)
        return {
          ...cli,
          reconnectMcpServer: async (name: string) => (trace.push(`reconnect ${name}`), cli.reconnectMcpServer(name)),
          setMcpServers: async (servers) => (trace.push('set'), cli.setMcpServers(servers)),
        }
      },
    })
    const { run, launch } = firstRun({ actions: true, prompt: 'hello' })
    const h = harness(freshQuery().query, testQueryGuards, { startup: s.startup, env: { INHOUSE_PROXY_URL: 'http://127.0.0.1:8081' }, egress })
    h.deliver({ type: 'spare', launch })
    await waitForTicks(() => s.calls.length === 1)
    h.deliver({ type: 'run', config: run, previews: false, t0: 0, toolLists })
    await h.done
    expect(trace).toEqual(again.map((n) => `reconnect ${n}`))
    expect(s.texts).toEqual(['hello'])
    expect(types(terminals(h))).toEqual(['finished'])
    expect(h.timing().marks.mcp_ready).toEqual(expect.any(Number))
    expect(h.timing().reconnects).toBe(again.length)
  })

  it.each([
    ['the CLI names it in its errors', { errors: { apps: 'Error POSTing to endpoint' } }, 'apps', 'apps (reconnect failed)', 'not connected'],
    ['its status is not connected, though the CLI named no error', { status: 'failed' }, 'apps', 'apps (failed)', null],
    ['the call throws', { throws: true }, null, 'inhouse (reconnect failed), apps (reconnect failed), actions (reconnect failed)', 'Error'],
  ] as const)("a server that doesn't connect again on the first turn (%s) is down: the message never goes in", async (_what, cliSays, failed, down, logged) => {
    const egress = fakeEgress()
    const s = fakeStartup({
      mcp: (params) => {
        const cli = connectedMcp(params, egress)
        return {
          mcpServerStatus: async () => (await cli.mcpServerStatus()).map((st) => ('status' in cliSays && st.name === 'apps' ? { ...st, status: cliSays.status } : st)),
          setMcpServers: async (servers) => {
            if ('throws' in cliSays) throw new Error('the CLI went away')
            const r = await cli.setMcpServers(servers)
            return 'errors' in cliSays ? { ...r, errors: cliSays.errors } : r
          },
        }
      },
    })
    const { run, launch } = firstRun({ actions: true })
    const h = harness(freshQuery().query, testQueryGuards, { startup: s.startup, env: { INHOUSE_PROXY_URL: 'http://127.0.0.1:8081' }, egress })
    h.deliver({ type: 'spare', launch })
    await waitForTicks(() => s.calls.length === 1)
    h.deliver({ type: 'run', config: run, previews: false, t0: 0 })
    await h.done
    expect(s.texts).toEqual([])
    expect(terminals(h)).toEqual([expect.objectContaining({ type: 'failed', reason: 'session_crashed', message: `the run's tools didn't connect: ${down}` })])
    if (logged !== null) for (const n of failed === null ? ['inhouse', 'apps', 'actions'] : [failed]) expect(h.logs).toContainEqual({ type: 'mcp_reconnect_failed', server: n, status: 'spare', error: logged })
    // The CLI's own words for a failed server may quote what it answered: never logged.
    expect(JSON.stringify(h.logs)).not.toContain('POSTing')
  })

  it.each([
    ['an interrupt', { type: 'interrupt' }],
    ['a second spare', { type: 'spare', launch: firstRun().launch }],
  ])('%s while the spare waits ends the process, with no run and no event', async (_what, m) => {
    const s = fakeStartup()
    const h = harness(freshQuery().query, testQueryGuards, { startup: s.startup })
    h.deliver({ type: 'spare', launch: firstRun().launch })
    await waitForTicks(() => s.calls.length === 1)
    h.deliver(m)
    await h.done
    expect(h.events()).toEqual([])
    expect(h.logs).toContainEqual({ type: 'kept_session_ended', why: 'a message from the root while idle' })
  })

  it('a start-up that fails while the spare waits ends the process', async () => {
    const s = fakeStartup({ fail: 'at once' })
    const h = harness(freshQuery().query, testQueryGuards, { startup: s.startup })
    h.deliver({ type: 'spare', launch: firstRun().launch })
    await h.done
    expect(h.events()).toEqual([])
    expect(h.logs).toContainEqual(expect.objectContaining({ type: 'spare_startup_failed', when: 'idle' }))
  })

  it('a start-up that fails once the run came: the run starts its own CLI, as any first run does', async () => {
    const s = fakeStartup({ fail: 'later' })
    const fresh = freshQuery()
    const { run, launch } = firstRun()
    const h = harness(fresh.query, testQueryGuards, { startup: s.startup })
    h.deliver({ type: 'spare', launch })
    await waitForTicks(() => s.calls.length === 1)
    // The run is read at once (the session is no longer waiting): the failure is the run's to handle.
    h.deliver({ type: 'run', config: run, previews: false, t0: 0 })
    s.failLater(new Error('the CLI did not start'))
    await h.done
    expect(fresh.calls).toHaveLength(1)
    expect(types(terminals(h))).toEqual(['finished'])
    expect(h.logs).toContainEqual(expect.objectContaining({ type: 'spare_startup_failed', when: 'run' }))
  })

  it("the spare's `keep` holds for its first run: the kept budget, and `idle` after a clean turn", async () => {
    const s = fakeStartup()
    const { run, launch } = firstRun({ keepSession: true })
    const h = harness(freshQuery().query, testQueryGuards, { startup: s.startup })
    h.deliver({ type: 'spare', launch, keep: true })
    await waitForTicks(() => s.calls.length === 1)
    expect(s.calls[0]!.maxBudgetUsd).toBe(2 * KEEP_BUDGET_TURNS)
    h.deliver({ type: 'run', config: run, previews: false, t0: 0 })
    await waitForTicks(() => h.sent.some((m) => m.type === 'idle'))
    expect(types(terminals(h))).toEqual(['finished'])
    h.close()
    await h.done
  })

  it('an interrupt on the run that took the spare ends it with exactly one terminal event', async () => {
    const s = fakeStartup()
    const { run, launch } = firstRun({ prompt: 'hold' })
    const h = harness(freshQuery().query, testQueryGuards, { startup: s.startup })
    h.deliver({ type: 'spare', launch })
    await waitForTicks(() => s.calls.length === 1)
    h.deliver({ type: 'run', config: run, previews: false, t0: 0 })
    await waitForTicks(() => s.texts.length === 1)
    h.deliver({ type: 'interrupt' })
    await h.done
    expect(terminals(h)).toHaveLength(1)
    expect(terminals(h)[0]).toEqual(expect.objectContaining({ type: 'finished', isError: true }))
  })

  describe("a resumed spare (its start-up loads the chat's transcript)", () => {
    const EXPECT = { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }
    /** The chat's transcript in the store, as the resumed spare's start-up loads it, and the resume run that may take it. */
    function resumed(h: ReturnType<typeof harness>) {
      const { run, launch } = firstRun({ resume: true, expect: EXPECT })
      h.egress.parts.set(JSON.stringify(['k', run.sessionId, null]), new Map([['p1', [{ type: 'user', uuid: 'u1' }, { type: 'assistant', uuid: 'u2' }]]]))
      return { run, launch }
    }

    it("says nothing for its start-up's load; its run says its query started once that query starts", async () => {
      const s = fakeStartup()
      const h = harness(freshQuery().query, testQueryGuards, { startup: s.startup })
      const { run, launch } = resumed(h)
      h.deliver({ type: 'spare', launch, expect: EXPECT })
      await waitForTicks(() => s.calls.length === 1)
      expect(s.calls[0]!.resume).toBe(run.sessionId)
      expect(h.sent.map((m) => m.type)).toEqual(['ready'])
      h.deliver({ type: 'run', config: run, previews: false, t0: 0 })
      await h.done
      expect(types(terminals(h))).toEqual(['finished'])
      expect(h.sent.filter((m) => m.type === 'query_started')).toHaveLength(1)
    })

    it('a stop that comes with its run ends it before any query: no query_started, so the chat keeps its session', async () => {
      const s = fakeStartup()
      const h = harness(freshQuery().query, testQueryGuards, { startup: s.startup })
      const { run, launch } = resumed(h)
      h.deliver({ type: 'spare', launch, expect: EXPECT })
      await waitForTicks(() => s.calls.length === 1)
      h.deliver({ type: 'run', config: run, previews: false, t0: 0 })
      h.deliver({ type: 'stop', endWithinMs: 5_000 })
      await h.done
      expect(h.events()).toEqual([{ type: 'failed', reason: 'stopped', message: 'stopped before the query started' }])
      expect(h.sent).not.toContainEqual({ type: 'query_started' })
      expect(s.trace).toEqual(['startup'])
    })
  })
})

