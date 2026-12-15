// A code_run call's admission and its one stored set (invocations.ts `script_runs`), on the engine's
// real SQLite. Ways it can fail, written down first:
//  1. a helper's code_run, an unrecorded one, one with other code, a paused brand or a fenced turn is admitted to propose;
//  2. a second write replaces the first set (a replay that adds proposals), or a set is kept for a call that wasn't
//     admitted (an unused invocation, a helper's, another tool's);
//  3. a stored set outlives its invocation: it must go when tool_invocations' rows go (it may hold data a script read);
//  4. a code_run the egress ran as a plain read (the brand can't propose) still counts as a write, so a turn a rollout cut
//     can't run again; or, marked plain, it can still be admitted later.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { auditInputSha256 } from '../../../shared/protocol/index.ts'
import type { AuditEntry } from '../../../shared/protocol/index.ts'
import { d1Chat, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { ASKER, fresh, world } from '../../outbox/test-support.ts'
import { ACTIONS_TOOL_PREFIX, admitAction, CODE_RUN_TOOL, INVOCATION_KEEP_MS, keepScriptRun, markScriptPlain, pruneInvocations, readScriptRun, recordInvocation, turnCalledWrite, type AdmitTurn } from './invocations.ts'

const db = env.DB
const CODE = { code: 'return 1' }
const SET = { data: { result: 1, calls: 0, ms: 1 }, proposals: [{ tool: 'shopify_order_tag_add', args: { orderIds: ['gid://shopify/Order/1'], tags: ['vip'] } }] }

const entry = async (o: Partial<AuditEntry> & { args?: unknown } = {}): Promise<AuditEntry> => {
  const { args = CODE, ...rest } = o
  return { hook: 'PreToolUse', toolName: CODE_RUN_TOOL, toolUseId: fresh('toolu'), decision: 'allow', input: args, agentId: null, inputSha256: await auditInputSha256(args), ...rest }
}

async function liveTurn(h: Harness): Promise<string> {
  const chat = `c_sr_${fresh('c')}`
  await d1Chat(chat, ASKER)
  const a = await h.submit(chat, `key-${fresh('k').replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 60), { member: ASKER })
  if ('refused' in a) throw new Error(`submit refused: ${JSON.stringify(a)}`)
  await settle()
  return a.turnId
}
const facts = (h: Harness, turnId: string, o: { paused?: boolean; fenced?: boolean } = {}) => {
  const t = h.turn(turnId) as unknown as AdmitTurn
  return { turn: { ...t, fenced: o.fenced ? 1 : t.fenced }, paused: o.paused === true, removed: () => false }
}
const count = (h: Harness, table: string) => h.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).one().n

beforeEach(async () => {
  await world(db)
})

describe('admission of a code_run call (failure 1)', () => {
  it('the main agent\'s recorded code_run is admitted once, then answers as a replay; the same code by a helper never', () => inAgent(async h => {
    const turnId = await liveTurn(h)
    const mine = await entry()
    expect(recordInvocation(h.sql, turnId, mine, h.clock.now)).toBe(true)
    const a = admitAction(h.sql, facts(h, turnId), CODE_RUN_TOOL, mine.inputSha256!)
    expect(a).toMatchObject({ toolUseId: mine.toolUseId, turnId, replay: false })
    expect(admitAction(h.sql, facts(h, turnId), CODE_RUN_TOOL, mine.inputSha256!)).toMatchObject({ toolUseId: mine.toolUseId, replay: true })
    const t2 = await liveTurn(h)
    const helper = await entry({ agentId: 'agent_researcher_1' })
    recordInvocation(h.sql, t2, helper, h.clock.now)
    expect(admitAction(h.sql, facts(h, t2), CODE_RUN_TOOL, helper.inputSha256!)).toEqual({ refused: 'no_match' })
    // Other code than the call's, or as another tool: never.
    expect(admitAction(h.sql, facts(h, t2), CODE_RUN_TOOL, await auditInputSha256({ code: 'return 2' }))).toEqual({ refused: 'no_match' })
    expect(admitAction(h.sql, facts(h, t2), `${ACTIONS_TOOL_PREFIX}code_run`, helper.inputSha256!)).toEqual({ refused: 'no_match' })
  }))

  it('a paused brand or a fenced turn admits nothing; the same call otherwise is admitted (the control)', () => inAgent(async h => {
    const turnId = await liveTurn(h)
    const mine = await entry()
    recordInvocation(h.sql, turnId, mine, h.clock.now)
    expect(admitAction(h.sql, facts(h, turnId, { paused: true }), CODE_RUN_TOOL, mine.inputSha256!)).toEqual({ refused: 'paused' })
    expect(admitAction(h.sql, facts(h, turnId, { fenced: true }), CODE_RUN_TOOL, mine.inputSha256!)).toEqual({ refused: 'turn_not_live' })
    expect(admitAction(h.sql, facts(h, turnId), CODE_RUN_TOOL, mine.inputSha256!)).toMatchObject({ toolUseId: mine.toolUseId })
  }))
})

describe('one admitted call, one stored set (failure 2)', () => {
  it('the first write wins: a second set for the same call is not kept and the first is answered', () => inAgent(async h => {
    const turnId = await liveTurn(h)
    const mine = await entry()
    recordInvocation(h.sql, turnId, mine, h.clock.now)
    admitAction(h.sql, facts(h, turnId), CODE_RUN_TOOL, mine.inputSha256!)
    expect(readScriptRun(h.sql, turnId, mine.toolUseId!)).toBeNull()
    expect(keepScriptRun(h.sql, turnId, mine.toolUseId!, SET, h.clock.now)).toEqual(SET)
    const more = { data: { result: 2 }, proposals: [...SET.proposals, ...SET.proposals] }
    expect(keepScriptRun(h.sql, turnId, mine.toolUseId!, more, h.clock.now)).toEqual(SET)
    expect(readScriptRun(h.sql, turnId, mine.toolUseId!)).toEqual(SET)
  }))

  it('nothing is kept for a call admission never let propose: unused, a helper\'s, another tool\'s', () => inAgent(async h => {
    const turnId = await liveTurn(h)
    const unused = await entry()
    const helper = await entry({ agentId: 'agent_x' })
    const other = await entry({ toolName: `${ACTIONS_TOOL_PREFIX}shopify_order_tag_add` })
    for (const e of [unused, helper, other]) recordInvocation(h.sql, turnId, e, h.clock.now)
    admitAction(h.sql, facts(h, turnId), `${ACTIONS_TOOL_PREFIX}shopify_order_tag_add`, other.inputSha256!)
    for (const e of [unused, helper, other]) expect(keepScriptRun(h.sql, turnId, e.toolUseId!, SET, h.clock.now), e.toolName).toBeNull()
    expect(count(h, 'script_runs')).toBe(0)
  }))
})

describe('a stored set goes with its invocations (failure 3)', () => {
  it('pruned at INVOCATION_KEEP_MS with tool_invocations, and kept before it (the control)', () => inAgent(async h => {
    const turnId = await liveTurn(h)
    const mine = await entry()
    recordInvocation(h.sql, turnId, mine, h.clock.now)
    admitAction(h.sql, facts(h, turnId), CODE_RUN_TOOL, mine.inputSha256!)
    keepScriptRun(h.sql, turnId, mine.toolUseId!, SET, h.clock.now)
    pruneInvocations(h.sql, h.clock.now + INVOCATION_KEEP_MS - 1)
    expect(readScriptRun(h.sql, turnId, mine.toolUseId!)).toEqual(SET)
    pruneInvocations(h.sql, h.clock.now + INVOCATION_KEEP_MS + 1)
    expect(readScriptRun(h.sql, turnId, mine.toolUseId!)).toBeNull()
    expect(h.sql.exec('SELECT 1 FROM tool_invocations WHERE tool_use_id = ?', mine.toolUseId!).toArray()).toEqual([])
  }))
})

describe('a code_run run as a plain read (failure 4)', () => {
  it('marked plain, it counts as a read and is never admitted; an unmarked one still counts (the control)', () => inAgent(async h => {
    const turnId = await liveTurn(h)
    const read = await entry()
    recordInvocation(h.sql, turnId, read, h.clock.now)
    expect(turnCalledWrite(h.sql, turnId)).toBe(true)
    expect(markScriptPlain(h.sql, turnId, read.inputSha256!)).toBe(true)
    expect(turnCalledWrite(h.sql, turnId)).toBe(false)
    // A late request for the same call: nothing unused or admitted to match, so nothing is admitted.
    expect(admitAction(h.sql, facts(h, turnId), CODE_RUN_TOOL, read.inputSha256!)).toEqual({ refused: 'no_match' })
    expect(markScriptPlain(h.sql, turnId, read.inputSha256!)).toBe(false)
    // Another code_run in the same turn, never marked: a write, as before.
    const other = await entry({ args: { code: 'return 2' } })
    recordInvocation(h.sql, turnId, other, h.clock.now)
    expect(turnCalledWrite(h.sql, turnId)).toBe(true)
  }))

  it("only the main agent's unused call is marked: a helper's, another tool's or an admitted one stays as it was", () => inAgent(async h => {
    const turnId = await liveTurn(h)
    const helper = await entry({ agentId: 'agent_helper' })
    const tool = await entry({ toolName: `${ACTIONS_TOOL_PREFIX}shopify_order_tag_add` })
    recordInvocation(h.sql, turnId, helper, h.clock.now)
    recordInvocation(h.sql, turnId, tool, h.clock.now)
    expect(markScriptPlain(h.sql, turnId, helper.inputSha256!)).toBe(false)
    expect(markScriptPlain(h.sql, turnId, tool.inputSha256!)).toBe(false)
    const admitted = await entry({ args: { code: 'return 3' } })
    recordInvocation(h.sql, turnId, admitted, h.clock.now)
    expect(admitAction(h.sql, facts(h, turnId), CODE_RUN_TOOL, admitted.inputSha256!)).toMatchObject({ toolUseId: admitted.toolUseId, replay: false })
    expect(markScriptPlain(h.sql, turnId, admitted.inputSha256!)).toBe(false)
    expect(h.sql.exec<{ used: number }>('SELECT used FROM tool_invocations WHERE turn_id = ? ORDER BY at_ms, tool_use_id', turnId).toArray().map(r => r.used).sort()).toEqual([0, 0, 1])
  }))
})
