// The store check's per-connection read budget. Ways it can fail, written first:
//  1. a person's chat, a team routine or the brand's own tools are budgeted, or a store check's connection isn't;
//  2. one connection's calls count against another's (a slug that starts another's), or a denied call counts;
//  3. a refused call reaches the hub, or reads as anything but our fixed words.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { CHECK_TOOL_CALLS_MAX, CHECK_TOOL_WINDOW_MS, budgetText, storeCheckBudget } from './read-budget.ts'
import { handleHub, resetKnownToolsForTests, type HubRouteDeps } from './hub.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const GRANT: RunGrant = {
  turnId: 't_budget', runId: 'r_budget', chatId: 'rc_budget', memberId: 'm_system', sessionId: '00000000-0000-4000-8000-00000000000a',
  model: 'claude-sonnet-5-5', sideModel: 'claude-haiku-5-5', expiresAtMs: 4_102_444_800_000,
}
let n = 0
const call = (tool: string, atMs = T0, decision = 'allow', hook = 'PreToolUse') => db.prepare(
  "INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, ?, 'rc_budget', 'm_system', ?, ?, ?, 1, 'x', ?)",
).bind(GRANT.turnId, n++, hook, `mcp__apps__${tool}`, decision, atMs).run()
const slot = (routineId: string) => db.prepare(
  `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, turn_id)
   VALUES (?, ?, 'manual', '2026-06-01', NULL, 'America/New_York', 1, 2, 'started', 'rc_budget', 'rs_budget', 'p', '{}', 1, 'm_system', 1, ?)`,
).bind(`now|${routineId}|budget0001`, routineId, GRANT.turnId).run()

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM tool_calls'), db.prepare('DELETE FROM routine_slots')])
})

describe('storeCheckBudget (failures 1 and 2)', () => {
  const budget = storeCheckBudget(db)
  it("counts a store check's allowed calls to one connection, up to the cap, and refuses the one past it", async () => {
    await slot('routine-morning-check')
    for (let i = 0; i < CHECK_TOOL_CALLS_MAX; i++) await call('payments_list_disputes')
    await call('paymentsx_list', T0, 'allow')
    await call('payments_list_disputes', T0, 'deny')
    await call('payments_list_disputes', T0, 'allow', 'PostToolUse')
    expect(await budget(GRANT, 'mcp:payments', T0)).toEqual({ ok: true })
    await call('payments_list_payouts')
    expect(await budget(GRANT, 'mcp:payments', T0)).toEqual({ ok: false, why: 'calls' })
    expect(await budget(GRANT, 'mcp:paymentsx', T0)).toEqual({ ok: true })
  })
  it('refuses a call past the window from the first, and lets one inside it run', async () => {
    await slot('routine-morning-check')
    await call('payments_list_disputes', T0)
    expect(await budget(GRANT, 'mcp:payments', T0 + CHECK_TOOL_WINDOW_MS)).toEqual({ ok: true })
    expect(await budget(GRANT, 'mcp:payments', T0 + CHECK_TOOL_WINDOW_MS + 1)).toEqual({ ok: false, why: 'time' })
  })
  it("leaves a person's turn and another routine's turn (no store check slot) alone", async () => {
    for (let i = 0; i <= CHECK_TOOL_CALLS_MAX; i++) await call('payments_list_disputes')
    expect(await budget(GRANT, 'mcp:payments', T0 + CHECK_TOOL_WINDOW_MS + 1)).toEqual({ ok: true })
    expect(await budget({ ...GRANT, memberId: 'm_alice' }, 'mcp:payments', T0)).toEqual({ ok: true })
  })
})

describe('the hub route (failure 3)', () => {
  beforeEach(() => resetKnownToolsForTests())
  const route = (verdict: { ok: true } | { ok: false; why: 'calls' | 'time' }, trust: string, source: string) => {
    const asked: string[] = []
    const budgeted: string[] = []
    const deps: HubRouteDeps = {
      hub: {
        listTools: async () => ({ ok: true, value: [{ name: 'payments_list', connector: source, description: 'x', inputSchema: {}, source, trust }] }) as never,
        callTool: async (_scope, name) => (asked.push(name), { ok: true, value: { data: trust === 'own' ? {} : { texts: [], dropped: 0 } } }),
      },
      now: () => T0, requestId: () => 'req-1', log: () => {}, readBudget: async (_g, accountId) => (budgeted.push(accountId), verdict),
    }
    return { deps, asked, budgeted }
  }
  const callTool = async (deps: HubRouteDeps) => (await (await handleHub(new Request('http://egress.internal/hub/', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'payments_list', arguments: {} } }),
  }), GRANT, deps)).json()) as { result: { content: { text: string }[]; isError?: boolean } }

  it('a call past the budget is refused in our words before the hub is asked', async () => {
    const r = route({ ok: false, why: 'calls' }, 'untrusted', 'mcp:payments')
    expect((await callTool(r.deps)).result).toEqual({ content: [{ type: 'text', text: budgetText('calls', 'the connected tool "payments"') }], isError: true })
    expect([r.asked, r.budgeted]).toEqual([[], ['mcp:payments']])
    expect(budgetText('time', 'X')).toBe("read_budget: this check has read X as much as one check may (4 minutes of reading), so this call didn't run and nothing outside Inhouse was changed. Don't read X again in this check: carry on with the other tools, and name X's areas you couldn't read in full as gaps.")
  })
  it("the brand's own tools are never budgeted; a call within the budget runs", async () => {
    const own = route({ ok: false, why: 'calls' }, 'own', 'shopify:store')
    await callTool(own.deps)
    expect([own.asked, own.budgeted]).toEqual([['payments_list'], []])
    const within = route({ ok: true }, 'untrusted', 'mcp:payments')
    expect((await callTool(within.deps)).result.isError).toBeUndefined()
    expect(within.asked).toEqual(['payments_list'])
  })
})
