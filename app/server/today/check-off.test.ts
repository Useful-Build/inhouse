// The store check with tools switched off (the routine sheet's "Reads" list), over the migrated test D1: the real
// `routineEnd` and the real Today store, with the hub's lists faked. Ways it can fail, written first:
//  1. a switched-off tool still yields a card (its own kind or a cross-tool one), or keeps an earlier run's card;
//  2. it is named as a gap, as a tool the run checked, or as a skipped tool (stored, on Today or in the report),
//     whatever its connection's state, whatever the turn's calls and whatever the model claims;
//  3. the run reads the brand's setting at its end, so a switch flipped mid-run changes what an already made slot does;
//  4. Today's receipt or the run's report doesn't say the tool was off, or the day's picks stop asking about it;
//  5. a brand whose only check tool is switched off is told that tool couldn't be read.
import { env } from 'cloudflare:workers'
import { fc, test } from '@fast-check/vitest'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ToolInfo } from '../../hub/index/contract.ts'
import { CATALOG } from '../../shared/catalog.ts'
import { CHECK_OFF_SETTING, CHECK_OFF_TOOLS } from '../../shared/contract/settings-table.ts'
import type { CheckOffTool } from '../../shared/contract/settings-table.ts'
import { TodayAnswerSchema } from '../../shared/contract/today.ts'
import { CHECK_TOOL_NAMES, KIND_KEYS, PROBLEM_KINDS, READ_UNITS, gapOf, unitOf, unitParts } from '../../shared/contract/today-kinds.ts'
import type { CheckTool, ProblemKey } from '../../shared/contract/today-kinds.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import { routineEnd } from '../routines/end.ts'
import { endTaskId } from '../routines/keys.ts'
import { FakeScheduler } from '../routines/test-kit.ts'
import { quietStock } from '../stock/testing/support.ts'
import { STORE_READS, STORE_TOOLS } from './test-kit.ts'
import { checkToolsOffNow } from './check.ts'
import { todayStore } from './store.ts'
import { gapsOfSummary, toolsOfSummary } from './words.ts'

const db = env.DB
const ROUTINE = 'routine-morning-check'
const DAY = '2026-06-01'
const at = (iso: string) => Date.parse(iso)
const NOW = at('2026-06-01T15:00:00Z') // 11:00 on June 1 in New York (the default zone)

/** The address that earns each tool its logo, from the catalog: how the hub's list tells the check which tool a connection is. */
const ENDPOINT = Object.fromEntries(CHECK_OFF_TOOLS.map(t => [t, CATALOG.find(e => e.key === t)?.endpoint])) as Record<CheckOffTool, string | undefined>
const hubTool = (name: string, connector: string): ToolInfo => ({ name, connector, description: 'x', inputSchema: {} })
const toolOf = (t: CheckOffTool) => hubTool(`${t}_list_things`, `mcp:${t}`)
type Hub = { listTools: () => Promise<unknown> }
const hubWith = (tools: ToolInfo[]): Hub => ({ listTools: async () => ({ ok: true as const, value: tools }) })

type State = 'live' | 'paused' | 'login' | 'down'
/** A brand-wide connection of `tool` as the hub lists it, in a state the check reads or can't. */
const connection = (tool: CheckOffTool, state: State = 'live') => ({
  accountId: `mcp:${tool}`, slug: tool, generation: 1, policyRev: 1, transport: 'https', path: 'signin', connector: null, trusted: false,
  paused: state === 'paused', state: state === 'login' ? 'sign_in_again' : state === 'down' ? 'unavailable' : 'live', list: null,
  tools: [{ name: 'list_things', hubName: `${tool}_list_things`, defHash: 'a'.repeat(64), mode: 'read', hidden: null }], owner: null, destinations: { mcp: ENDPOINT[tool] },
})
type Connections = { listConnections: () => Promise<unknown>; listAccounts: () => Promise<unknown> }
const listing = (entries: unknown[]): Connections => ({ listConnections: async () => ({ ok: true, value: entries }), listAccounts: async () => ({ ok: true, value: [] }) })

const item = (key: ProblemKey) => ({
  key, sev: PROBLEM_KINDS[key].sevs[0], area: PROBLEM_KINDS[key].area, title: `Title of ${key}`, sub: 'sub', cost: null, costNote: '', next: 'Do the next thing',
  found: [['Count', '4']], sources: [{ n: '#1042', text: 'x' }], since: null,
})
const result = (keys: readonly ProblemKey[], over: Record<string, unknown> = {}) => ({ coverage: 'complete', gaps: [], items: keys.map(item), leads: [], ...over })

let n = 0
/** A Run now of the check made with `off` switched off, and the hub calls its turn made (each an allowed call, in order). */
async function addSlot(claimed: number, calls: readonly string[], off: readonly string[]) {
  const id = ++n
  const key = `now|${ROUTINE}|off${String(id).padStart(10, '0')}`
  const turnId = `t_off_${id}`
  const chatId = `rc_off${id}`
  // One open Run now per routine: an earlier one of this test becomes a scheduled run.
  await db.prepare("UPDATE routine_slots SET kind = 'scheduled', local_time = '06:00' WHERE routine_id = ? AND kind = 'manual'").bind(ROUTINE).run()
  await db.prepare(
    `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, turn_id)
     VALUES (?, ?, 'manual', ?, NULL, 'America/New_York', ?, ?, 'started', ?, ?, 'p', ?, 1, 'm_system', ?, ?)`,
  ).bind(key, ROUTINE, DAY, claimed, claimed + 600_000, chatId, `rs_off${id}`, JSON.stringify(off.length > 0 ? { toolsOff: off } : {}), claimed, turnId).run()
  for (const [i, tool] of calls.entries()) {
    await db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, ?, ?, 'm_system', 'PreToolUse', ?, 'allow', 1, 'x', ?)")
      .bind(turnId, i, chatId, `mcp__apps__${tool}`, claimed + i).run()
  }
  await quietStock(claimed)
  return { key, turnId, runId: `r_off_${id}` }
}

const scheduler = new FakeScheduler()
const deliver = (s: { key: string; turnId: string; runId: string }, structured: unknown, nowMs: number, hub: Hub, connections: Connections, end: Pick<TurnEndPayload, 'outcome' | 'failure'> = { outcome: 'done', failure: null }) => {
  const payload: TurnEndPayload = { turnId: s.turnId, runId: s.runId, chatId: 'c', ...end, structuredOutput: structured }
  const task: DueTask = { id: endTaskId(s.key), kind: 'routine-end', gen: 1, dueAtMs: nowMs, payload, attempts: 0 }
  return routineEnd(task, { nowMs, env: { DB: db, HUB: hub, HUB_CONNECT: connections } as unknown as Env, scheduler, agent: { changed: () => {} } })
}
const read = async () => TodayAnswerSchema.parse(await todayStore({ db }).read(NOW))
const slotRow = (key: string) => db.prepare('SELECT failure, result_text, skipped_tools_json, report_text FROM routine_slots WHERE slot_key = ?').bind(key)
  .first<{ failure: string | null; result_text: string | null; skipped_tools_json: string | null; report_text: string | null }>()
const storedKeys = async (key: string) => (await db.prepare('SELECT key FROM today_items WHERE slot_key = ?').bind(key).all<{ key: ProblemKey }>()).results.map(r => r.key)
const setOff = (value: string | null) => db.prepare("INSERT OR REPLACE INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, 0, 'm_admin', 'r')").bind(CHECK_OFF_SETTING, JSON.stringify(value)).run()

const clear = () => db.batch([
  ...['today_picks', 'today_aside', 'today_items', 'tool_calls', 'routine_slots', 'notice_reads', 'notices', 'today_summaries', 'today_figure_days'].map(t => db.prepare(`DELETE FROM ${t}`)),
  db.prepare("DELETE FROM settings WHERE owner = 'brand' AND key = ?").bind(CHECK_OFF_SETTING),
])
beforeEach(async () => {
  scheduler.scheduled.length = 0
  await clear()
})

const needs = (key: ProblemKey, off: ReadonlySet<string>) => PROBLEM_KINDS[key].tools.some(t => off.has(t))

it('every tool the check can leave out is one a connection can be told apart as', () => {
  expect(Object.entries(ENDPOINT).filter(([, e]) => e === undefined)).toEqual([])
})

describe('the brand\'s setting, as the check reads it for a new slot', () => {
  it('is none until an Admin switches a tool off, then the tools named, and none again after a reset', async () => {
    expect(await checkToolsOffNow(db)).toEqual([])
    await setOff('klaviyo\nstripe')
    expect(await checkToolsOffNow(db)).toEqual(['stripe', 'klaviyo'])
    await setOff(null)
    expect(await checkToolsOffNow(db)).toEqual([])
  })
})

describe('a run made with Stripe switched off (failures 1 to 4)', () => {
  const HUB = hubWith([...STORE_TOOLS, toolOf('stripe'), toolOf('klaviyo')])
  const BOTH = listing([connection('stripe'), connection('klaviyo')])

  it('reads the rest in full: no Stripe card, gap, check or skipped tool, and the earlier Stripe card leaves', async () => {
    const first = await addSlot(at('2026-06-01T11:30:00Z'), [...STORE_READS, 'stripe_list_things', 'klaviyo_list_things'], [])
    await deliver(first, result(['late-orders', 'dispute-deadline', 'flow-stopped']), at('2026-06-01T11:33:00Z'), HUB, BOTH)
    expect((await read()).items.map(p => p.title)).toEqual(['Title of late-orders', 'Title of dispute-deadline', 'Title of flow-stopped'])
    expect((await read()).offTools).toEqual([])

    // The turn couldn't call Stripe; the model still hands back a Stripe card and a cross-tool one that needs it, and names a Stripe gap.
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS, 'klaviyo_list_things'], ['stripe'])
    await deliver(s, result(['late-orders', 'dispute-deadline', 'payout-failed'], { coverage: 'incomplete', gaps: ['stripe:disputes'] }), at('2026-06-01T12:03:00Z'), HUB, BOTH)
    const row = (await slotRow(s.key))!
    expect(row).toMatchObject({ failure: null, result_text: 'found 1 thing; checked Shopify, Klaviyo (fixed: 2 unread)', skipped_tools_json: '[]' })
    expect(await storedKeys(s.key)).toEqual(['late-orders'])
    const today = await read()
    expect(today.items.map(p => p.title)).toEqual(['Title of late-orders'])
    expect(today.skippedTools).toEqual([])
    expect(today.receipt!.some(r => PROBLEM_KINDS[r.key].tools.includes('stripe'))).toBe(false)
    expect(today.offTools).toEqual([{ tool: 'stripe', name: 'Stripe' }])
    expect(row.report_text).toContain('I checked Shopify and Klaviyo and found 1 thing for Today.')
    expect(row.report_text).toContain('Stripe is switched off for this check.')
    expect(row.report_text).not.toContain("I couldn't read")
    // The day's picks still ask about Stripe: a person's own task reads it as before.
    expect(today.picks?.sets.flat().some(c => c.tool === 'stripe')).toBe(true)
  })

  it('a paused or signed-out Stripe is not skipped either, and a clear run stays clear', async () => {
    for (const state of ['paused', 'login', 'down'] as const) {
      await clear()
      const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS], ['stripe'])
      await deliver(s, result([]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([connection('stripe', state)]))
      expect(await slotRow(s.key), state).toMatchObject({ failure: null, result_text: 'found 0 things', skipped_tools_json: '[]' })
      const today = await read()
      expect([today.skippedTool, today.skippedTools, today.offTools], state).toEqual([null, [], [{ tool: 'stripe', name: 'Stripe' }]])
    }
  })

  it('goes by the slot, not by the setting at its end (failure 3)', async () => {
    // Made with Stripe off; an Admin switches it back on while it runs.
    const off = await addSlot(at('2026-06-01T11:00:00Z'), [...STORE_READS], ['stripe'])
    await deliver(off, result([]), at('2026-06-01T11:03:00Z'), hubWith([...STORE_TOOLS, toolOf('stripe')]), listing([connection('stripe')]))
    expect((await slotRow(off.key))!.skipped_tools_json).toBe('[]')
    // Made with Stripe on; an Admin switches it off while it runs. The run was to read Stripe and didn't: that is a skipped tool.
    await setOff('stripe')
    const on = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS], [])
    await deliver(on, result([]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS, toolOf('stripe')]), listing([connection('stripe')]))
    expect(JSON.parse((await slotRow(on.key))!.skipped_tools_json!)).toEqual([{ tool: 'stripe', reason: 'not_read' }])
    expect((await read()).offTools).toEqual([])
  })

  it("a running and a stopped check say what they left out themselves, beside the last finished run's", async () => {
    const STRIPE = [{ tool: 'stripe', name: 'Stripe' }]
    const full = await addSlot(at('2026-06-01T11:00:00Z'), [...STORE_READS], [])
    await deliver(full, result([]), at('2026-06-01T11:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
    const next = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS], ['stripe'])
    const running = await read()
    expect([running.offTools, running.progress?.offTools, running.stoppedMeta]).toEqual([[], STRIPE, null])
    await deliver(next, null, at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([]), { outcome: 'failed', failure: 'session_crashed' })
    const stopped = await read()
    expect([stopped.offTools, stopped.progress, stopped.stoppedMeta?.offTools]).toEqual([[], null, STRIPE])
  })

  it('with no store and Stripe the only tool, there is nothing to check, and Stripe is not called unread (failure 5)', async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [], ['stripe'])
    await deliver(s, result(['dispute-deadline']), at('2026-06-01T12:03:00Z'), hubWith([toolOf('stripe')]), listing([connection('stripe')]))
    expect(await slotRow(s.key)).toMatchObject({ failure: 'not_connected', result_text: "Shopify isn't connected", skipped_tools_json: null })
    expect(await storedKeys(s.key)).toEqual([])
  })
})

describe('a brand whose store is disconnected', () => {
  it("with nothing readable left, the report still says which tool is switched off, beside the one it couldn't read", async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [], ['stripe'])
    await deliver(s, result([]), at('2026-06-01T12:03:00Z'), hubWith([toolOf('stripe')]), listing([connection('klaviyo', 'paused'), connection('stripe')]))
    const row = (await slotRow(s.key))!
    expect(row).toMatchObject({ failure: 'incomplete', skipped_tools_json: JSON.stringify([{ tool: 'klaviyo', reason: 'paused' }]) })
    expect(row.report_text).toContain('- Klaviyo: paused in Tools')
    expect(row.report_text).toContain('Stripe is switched off for this check.')
  })
})

describe('any brand, any run (failures 1 and 2)', () => {
  const states = fc.record(Object.fromEntries(CHECK_OFF_TOOLS.map(t => [t, fc.constantFrom<State | 'none'>('none', 'live', 'live', 'paused', 'login', 'down')])) as Record<CheckOffTool, fc.Arbitrary<State | 'none'>>)
  const gaps = fc.subarray([...READ_UNITS.map(gapOf)], { maxLength: 6 })
  test.prop([
    fc.boolean(), states, fc.subarray([...CHECK_OFF_TOOLS], { minLength: 1 }), fc.subarray(['shopify', ...CHECK_OFF_TOOLS] as CheckTool[]), fc.subarray([...KIND_KEYS], { maxLength: 15 }),
    fc.constantFrom('complete', 'incomplete'), gaps,
  ], { numRuns: runs('default') })('a switched-off tool is never a card, a gap, a checked tool or a skipped tool', async (shopify, state, off, called, keys, coverage, named) => {
    await clear()
    const connected = CHECK_OFF_TOOLS.filter(t => state[t] !== 'none')
    const hub = hubWith([...(shopify ? [...STORE_TOOLS] : []), ...connected.map(toolOf)])
    const connections = listing(connected.map(t => connection(t, state[t] as State)))
    const callsOf = (tools: readonly CheckTool[]) => tools.flatMap(t => (t === 'shopify' ? STORE_READS : [`${t}_list_things`]))
    // An earlier run of the day, made with nothing off, that read every tool and stored a card of every kind it could.
    const first = await addSlot(at('2026-06-01T10:30:00Z'), callsOf(['shopify', ...CHECK_OFF_TOOLS]), [])
    await deliver(first, result([...KIND_KEYS].slice(0, 15)), at('2026-06-01T10:33:00Z'), hub, connections)
    // The run under test: even with allowed calls to a switched-off tool on its record (the hub would have refused them).
    const s = await addSlot(at('2026-06-01T12:00:00Z'), callsOf(called), off)
    await deliver(s, result(keys, { coverage: coverage === 'incomplete' && named.length === 0 ? 'complete' : coverage, gaps: coverage === 'incomplete' ? named : [] }), at('2026-06-01T12:03:00Z'), hub, connections)

    const offSet = new Set<string>(off)
    const row = (await slotRow(s.key))!
    expect((await storedKeys(s.key)).filter(k => needs(k, offSet))).toEqual([])
    const skipped = row.skipped_tools_json === null ? [] : (JSON.parse(row.skipped_tools_json) as { tool: string }[])
    expect(skipped.filter(t => offSet.has(t.tool))).toEqual([])
    const unreadTools = gapsOfSummary(row.result_text).areas.map(unitOf).flatMap(u => (u === null ? [] : [unitParts(u).tool]))
    expect(unreadTools.filter(t => offSet.has(t))).toEqual([])
    expect(toolsOfSummary(row.result_text).filter(t => offSet.has(t))).toEqual([])
    // The report names it only as switched off: never in what it checked or couldn't read.
    for (const block of (row.report_text ?? '').split('\n\n').filter(b => !b.endsWith('switched off for this check.'))) {
      for (const t of off) expect(block, block).not.toContain(CHECK_TOOL_NAMES[t])
    }
    // A run with nothing left to read saves nothing, and Today keeps showing the earlier run, made with nothing off.
    if (row.failure === 'not_connected') return
    const today = await read()
    expect(today.items.filter(p => KIND_KEYS.some(k => needs(k, offSet) && p.title === `Title of ${k}`))).toEqual([])
    expect((today.skippedTools ?? []).filter(t => offSet.has(t.tool))).toEqual([])
    expect((today.receipt ?? []).filter(r => needs(r.key, offSet))).toEqual([])
    expect(today.offTools).toEqual(CHECK_OFF_TOOLS.filter(t => offSet.has(t)).map(tool => ({ tool, name: CHECK_TOOL_NAMES[tool] })))
  })
})
