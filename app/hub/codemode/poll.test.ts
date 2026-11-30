// A proactive poll through code mode (Stage 1 M5-P1b, N59, N60, N64), on the Node project: the hub's real registry (Shopify,
// Slack and code mode), the unattended gate as index.ts builds it, the real tools binding and ScriptApi, and the SignIn
// core's real counters over the in-memory store with a pinned clock. The Dynamic Worker is a stand-in that runs a function
// over the ScriptApi it is given (the workers project runs the real one). Ways it can go wrong, written first (N72's P1b
// plants among them):
//  1. a tool outside the check's `tools_json` runs inside a poll, or `shop.graphql` reaches Shopify;
//  2. code_run runs under a gate for something that isn't a poll (a run's scope, a gate with no allowlist), or the poll job
//     runs without a gate (as a chat's script), or a malformed poll job runs at all;
//  3. a poll and a chat's script (or two checks' polls) share a warm isolate;
//  4. a poll's answer doesn't say how many calls threw, so the server could call a poll complete when one failed;
//  5. Shopify paused or missing doesn't stop a poll before anything is counted.
// The counter itself (once per attempt, the UTC day, inside the 300) is poll-counter.property.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallerScope, SlackChannel, UnattendedOptions } from '../index/contract'
import { err, ok } from '../index/errors'
import { connectors } from '../connectors/index'
import { buildRegistry, callReadyTool, type ReadyGatewayDeps, type Readiness } from '../registry/registry'
import { restrictedDeps, unattendedGate, unattendedStatic } from '../registry/unattended'
import { harness, type Harness } from '../signin/testing/kit'
import type { ScriptApi } from './api'
import { POLL_JOB_PREFIX, pollJob, pollOf } from './poll'
import { codeScriptId } from './script'
import type { CodeMode, CodeModeOutcome } from './types'

const CHECK_A = 'wc_AAAAAAAAAAAAAAAAAAAAAA'
const CHECK_B = 'wc_BBBBBBBBBBBBBBBBBBBBBB'
const poll = (check = CHECK_A, attempt = 'poll-1'): CallerScope => ({ kind: 'server', job: pollJob(check), requestId: attempt })
const run: CallerScope = { kind: 'run', runId: 'run-p1b', principalId: 'p-1', requestId: 'req-1' }
const server: CallerScope = { kind: 'server', job: 'morning-check', requestId: 'req-s' }
const LISTED: SlackChannel = { id: 'C0PUBLIC01', name: 'stock', isMember: true, shared: false, archived: false, private: false }

type Script = (api: ScriptApi) => Promise<unknown>
type World = { h: Harness; deps: ReadyGatewayDeps; runs: { code: string; warm: { check: string } | undefined }[]; script: Script; shopify: number; mcp: string[]; readiness: Readiness }

function world(): World {
  const h = harness()
  const w = { h, runs: [], script: async () => ({ complete: true, items: [] }), shopify: 0, mcp: [], readiness: { ready: true, policies: [] } } as unknown as World
  const codemode: CodeMode = {
    bumpCounter: (k, l, t) => h.core.bumpCounter(k, l, t),
    bumpCounters: req => h.core.bumpCounters(req),
    async run(code, api, warm) {
      w.runs.push({ code, warm })
      const base = (): Omit<CodeModeOutcome, 'outcome' | 'result' | 'error'> => ({ calls: api.calls, bytes: api.bytes, ms: 1, carried: [] })
      api.begin()
      try {
        return { outcome: 'ok', result: await w.script(api), ...base() }
      } catch (e) {
        return { outcome: 'error', error: `Error: ${(e as Error).message}`, ...base() }
      } finally {
        api.close()
      }
    },
  }
  w.deps = {
    registry: buildRegistry(connectors),
    isConfigured: () => true,
    shopifyFor: () => ({ graphql: async () => { w.shopify++; return ok({ data: { productVariants: { nodes: [], pageInfo: { hasNextPage: false } } } }) } }),
    nowMs: () => h.clock.ms,
    isReady: async () => w.readiness,
    mcpFor: () => ({ call: async upstream => { w.mcp.push(upstream); return ok({ content: [{ type: 'text', text: 'messages' }] }) } }),
    codemode,
  }
  return w
}
const gated = (w: World, o: UnattendedOptions): ReadyGatewayDeps => restrictedDeps(w.deps, unattendedGate(o, async id => (id === LISTED.id ? ok({ ...LISTED }) : err('upstream_rejected'))))
const codeRun = (deps: ReadyGatewayDeps, scope: CallerScope) => callReadyTool(deps, scope, 'code_run', { code: 'return 1' })
const counters = (w: World) => [...w.h.store.map.keys()].filter(k => k.startsWith('cm:'))
const catching = async (p: Promise<unknown>): Promise<string> => p.then(() => 'reached', (e: Error) => e.message)

let lines: string[] = []
beforeEach(() => {
  lines = []
  vi.spyOn(console, 'log').mockImplementation((s: unknown) => void lines.push(String(s)))
})
afterEach(() => vi.restoreAllMocks())

describe('pollOf: what names a poll', () => {
  it('the prefix is the literal server/proactive/poll.ts sends (its test pins the same)', () => {
    expect(POLL_JOB_PREFIX).toBe('proactive:poll:')
  })

  it('a server scope whose job is the poll prefix and a check id; anything else is no poll, or malformed', () => {
    expect(pollOf(poll())).toEqual({ check: CHECK_A, attempt: 'poll-1' })
    expect(pollOf(server)).toBeNull()
    expect(pollOf(run)).toBeNull()
    // A run whose id looks like a poll job is a run.
    expect(pollOf({ ...run, runId: pollJob(CHECK_A) })).toBeNull()
    for (const job of [POLL_JOB_PREFIX, `${POLL_JOB_PREFIX}wc_short`, `${POLL_JOB_PREFIX}${CHECK_A}x`, `${POLL_JOB_PREFIX}${CHECK_A}:x`, `${POLL_JOB_PREFIX}xx_AAAAAAAAAAAAAAAAAAAAAA`]) {
      expect(pollOf({ kind: 'server', job, requestId: 'r' }), job).toBe('malformed')
    }
  })
})

describe('1. inside a poll only the allowlist runs', () => {
  it('a tool in tools_json runs; one outside it, and shop.graphql, are refused before anything is asked, and counted as failed', async () => {
    const w = world()
    w.script = async api => ({
      inList: await catching(api.call('shopify', 'inventory_levels_get', { sku: 'PS-11' })),
      outOfList: await catching(api.call('shopify', 'orders_search', {})),
      slackOut: await catching(api.call('slack', 'search_public', { keywords: ['late'] })),
      graphql: await catching(api.graphql('{ shop { name } }')),
    })
    const r = await codeRun(gated(w, { slackChannels: [LISTED.id], tools: ['inventory_levels_get'] }), poll())
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const data = (r.ok ? r.value.data : null) as { result: Record<string, string>; failedCalls: number; calls: number }
    // The control: the listed tool reached Shopify, once.
    expect(data.result.inList).toBe('reached')
    expect(data.result.outOfList).toMatch(/^unattended_refused/)
    expect(data.result.slackOut).toMatch(/^unattended_refused/)
    expect(data.result.graphql).toMatch(/^unattended_refused/)
    expect(w.shopify).toBe(1)
    expect(w.mcp).toEqual([])
    expect(data.failedCalls).toBe(3)
    expect(data.calls).toBe(4)
  })

  it('a listed Slack channel read runs only when the allowlist names the tool', async () => {
    const w = world()
    w.script = async api => catching(api.call('slack', 'read_channel', { channel_id: LISTED.id }))
    const named = await codeRun(gated(w, { slackChannels: [LISTED.id], tools: ['slack_read_channel'] }), poll(CHECK_A, 'a1'))
    expect(named).toMatchObject({ ok: true, value: { data: { result: 'reached', failedCalls: 0 } } })
    const unnamed = await codeRun(gated(w, { slackChannels: [LISTED.id], tools: ['products_search'] }), poll(CHECK_A, 'a2'))
    expect(unnamed).toMatchObject({ ok: true, value: { data: { result: expect.stringMatching(/^unattended_refused/), failedCalls: 1 } } })
    expect(w.mcp).toHaveLength(1)
  })

  it('an empty allowlist is refused before any count or load (a check that reads nothing vouches for nothing)', async () => {
    const w = world()
    expect(await codeRun(gated(w, { slackChannels: [], tools: [] }), poll())).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    expect(w.runs).toEqual([])
    expect(counters(w)).toEqual([])
    // The control: one tool in the list, and the same poll runs.
    expect((await codeRun(gated(w, { slackChannels: [], tools: ['inventory_levels_get'] }), poll())).ok).toBe(true)
  })

  it('a call the script never awaited counts as failed: the poll can\'t be complete off a read that never finished', async () => {
    const w = world()
    let release: () => void = () => {}
    const held = new Promise<void>(r => { release = r })
    // Shopify answers only after the script has returned.
    w.deps.shopifyFor = () => ({ graphql: async () => { w.shopify++; await held; return ok({ data: { productVariants: { nodes: [], pageInfo: { hasNextPage: false } } } }) } })
    w.script = async api => {
      void api.call('shopify', 'inventory_levels_get', { sku: 'PS-11' }).catch(() => {})
      return { complete: true, items: [] }
    }
    const r = await codeRun(gated(w, { slackChannels: [], tools: ['inventory_levels_get'] }), poll())
    release()
    expect(r).toMatchObject({ ok: true, value: { data: { result: { complete: true, items: [] } } } })
    expect((r.ok ? (r.value.data as { failedCalls: number }) : { failedCalls: 0 }).failedCalls).toBeGreaterThanOrEqual(1)
    // The control: the same call awaited is no failure.
    w.deps.shopifyFor = () => ({ graphql: async () => ok({ data: { productVariants: { nodes: [], pageInfo: { hasNextPage: false } } } }) })
    w.script = async api => {
      await api.call('shopify', 'inventory_levels_get', { sku: 'PS-11' })
      return { complete: true, items: [] }
    }
    expect(await codeRun(gated(w, { slackChannels: [], tools: ['inventory_levels_get'] }), poll(CHECK_A, 'p2'))).toMatchObject({ ok: true, value: { data: { failedCalls: 0 } } })
  })
})

describe('2. code_run under a gate runs only as a poll', () => {
  it('a run scope, a non-poll server scope, a gate without an allowlist, the poll job without a gate and a malformed job: refused before any count or load', async () => {
    const w = world()
    const withList = gated(w, { slackChannels: [], tools: ['products_search'] })
    const noList = gated(w, { slackChannels: [] })
    const cases: [string, ReadyGatewayDeps, CallerScope][] = [
      ['run scope with an allowlist', withList, run],
      ['another server job with an allowlist', withList, server],
      ['a poll with no allowlist', noList, poll()],
      ['a run with no allowlist', noList, run],
      ['the poll job without a gate', w.deps, poll()],
      ['a malformed poll job, gated', withList, { kind: 'server', job: `${POLL_JOB_PREFIX}nope`, requestId: 'r' }],
      ['a malformed poll job, ungated', w.deps, { kind: 'server', job: `${POLL_JOB_PREFIX}nope`, requestId: 'r' }],
    ]
    for (const [label, deps, scope] of cases) {
      expect(await codeRun(deps, scope), label).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    }
    expect(w.runs).toEqual([])
    expect(counters(w)).toEqual([])
    // The control: the same world runs a poll, and a chat's script with no gate.
    expect((await codeRun(withList, poll())).ok).toBe(true)
    expect((await codeRun(w.deps, run)).ok).toBe(true)
    expect(w.runs).toHaveLength(2)
  })

  it('the gate itself passes code_run on only with an allowlist (code_run then checks the scope)', () => {
    const w = world()
    const t = w.deps.registry.tools.get('code_run')!
    const gate = (tools?: string[]) => unattendedGate(tools === undefined ? { slackChannels: [] } : { slackChannels: [], tools }, async () => err('internal'))
    expect(unattendedStatic(gate(), t, { code: 'return 1' })).toMatchObject({ refused: { code: 'unattended_refused' } })
    expect(unattendedStatic(gate([]), t, { code: 'return 1' })).toEqual({ channel: null })
    // code_describe stays outside, allowlist or not.
    expect(unattendedStatic(gate(['code_describe']), w.deps.registry.tools.get('code_describe')!, {})).toMatchObject({ refused: { code: 'unattended_refused' } })
  })

  it('a poll is never listed, even when its allowlist names code_run', async () => {
    const w = world()
    const { listReadyTools } = await import('../registry/registry')
    const listed = await listReadyTools(gated(w, { slackChannels: [], tools: ['code_run', 'products_search'] }))
    expect(listed.map(t => t.name)).toEqual(['products_search'])
  })

  it('never proposes', async () => {
    const w = world()
    const r = await callReadyTool(gated(w, { slackChannels: [], tools: ['inventory_levels_get'] }), poll(), 'code_run', { code: 'return 1' }, { propose: true })
    expect(r).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    expect(w.runs).toEqual([])
  })
})

describe('3. warm state', () => {
  it('a poll runs keyed by its check; a chat\'s script with the same code is keyed by the code alone', async () => {
    const w = world()
    const d = gated(w, { slackChannels: [], tools: ['inventory_levels_get'] })
    await codeRun(d, poll(CHECK_A, 'a'))
    await codeRun(d, poll(CHECK_B, 'b'))
    await codeRun(w.deps, run)
    expect(w.runs.map(r => r.warm)).toEqual([{ check: CHECK_A }, { check: CHECK_B }, undefined])
  })

  it('the loader ids: a chat\'s, check A\'s and check B\'s are all different for one code, and each is a function of what keys it', async () => {
    const code = 'return { complete: true, items: [] }'
    const chat = await codeScriptId(code)
    const a = await codeScriptId(code, { check: CHECK_A })
    const b = await codeScriptId(code, { check: CHECK_B })
    expect(new Set([chat, a, b]).size).toBe(3)
    expect(chat).toMatch(/^cr1-[0-9a-f]{64}$/)
    expect(a).toMatch(/^cp1-[0-9a-f]{64}$/)
    expect(await codeScriptId(code, { check: CHECK_A })).toBe(a)
    expect(await codeScriptId(`${code} `, { check: CHECK_A })).not.toBe(a)
  })
})

describe('4. the answer', () => {
  it('a poll\'s answer carries failedCalls; a chat\'s answer is unchanged', async () => {
    const w = world()
    w.script = async () => ({ complete: true, items: [{ sku: 'PS-11', days: 5 }] })
    expect(await codeRun(gated(w, { slackChannels: [], tools: ['inventory_levels_get'] }), poll())).toEqual({ ok: true, value: { data: { result: { complete: true, items: [{ sku: 'PS-11', days: 5 }] }, failedCalls: 0, calls: 0, ms: 1 } } })
    expect(await codeRun(w.deps, run)).toEqual({ ok: true, value: { data: { result: { complete: true, items: [{ sku: 'PS-11', days: 5 }] }, calls: 0, ms: 1 } } })
  })

  it('a script error is the script\'s error, still with failedCalls', async () => {
    const w = world()
    w.script = async api => {
      await api.call('shopify', 'orders_search', {})
      return 1
    }
    const r = await codeRun(gated(w, { slackChannels: [], tools: ['inventory_levels_get'] }), poll())
    expect(r).toMatchObject({ ok: true, value: { data: { error: expect.stringMatching(/unattended_refused/), failedCalls: 1 } } })
  })
})

describe('5. Shopify paused or missing', () => {
  it('stops a poll before anything is counted or loaded, with its code', async () => {
    const w = world()
    const d = gated(w, { slackChannels: [], tools: ['inventory_levels_get'] })
    w.readiness = { ready: false, code: 'paused' }
    expect(await codeRun(d, poll())).toMatchObject({ ok: false, error: { code: 'paused' } })
    w.readiness = { ready: true, policies: [] }
    w.deps.isConfigured = () => false
    expect(await codeRun(gated(w, { slackChannels: [], tools: ['inventory_levels_get'] }), poll())).toMatchObject({ ok: false, error: { code: 'not_configured' } })
    expect(w.runs).toEqual([])
    expect(counters(w)).toEqual([])
  })
})

describe('the log', () => {
  it('a refused unattended code_run logs our fields only', async () => {
    const w = world()
    await codeRun(gated(w, { slackChannels: [], tools: ['inventory_levels_get'] }), run)
    const cm = lines.map(l => JSON.parse(l) as Record<string, unknown>).filter(l => l.event === 'hub_codemode')
    expect(cm).toEqual([{ event: 'hub_codemode', tool: 'code_run', calls: 0, bytes: 0, ms: 0, outcome: 'unattended_refused' }])
  })
})
