// Writes a code_run script proposed, through the egress's `/hub/` handler (handleHub), its proposals
// leg (script-proposals.ts), the outbox's `request` and the real D1, with a fake hub (its `callTool` answers what a
// script would have proposed) and a fake BrandAgent (admission and the stored sets). Ways it can fail, written first
// (N53's K3 plants among them):
//  1. 40 tags (40 proposals of one order, or one proposal of 40 orders) make anything but one batch card of 40 lines, or
//     any write runs;
//  2. a proposal under a covering grant doesn't enter the outbox with its hold;
//  3. a crash between two inserts, then a replay, ends with another set (a proposal lost or doubled), or a replay asks
//     the hub again or adds what the hub would answer now;
//  4. something the script returned is read as a proposal;
//  5. a call admission refused (a helper, a paused brand), a run with no write on, or a hub answer with no proposals (a
//     timeout) proposes anything; a revoked grant lets a proposal run;
//  6. a proposal reaches an untrusted connection, an unknown tool or `mcp.tool.call` by its key; more than 500 records
//     go in; a kind that never collects makes a sixth card;
//  7. (M4-E's AT13) the leg reads BrandAgent as a plain object: on the product's Durable Object stub the set fails after
//     its first card;
//  8. (decision 0033, kept guard 9) a proposal to a connected tool switched On runs on its switch (approved with no
//     card): it must be an exact card, whoever asks. So every test here hands the leg the fake behind an RPC stub (`RpcStub`), as the product does.
import { env, RpcStub, RpcTarget } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CallerScope, CallToolOptions } from '../../hub/index/contract.ts'
import { SCRIPT_PROPOSALS_MAX as HUB_SCRIPT_PROPOSALS_MAX } from '../../hub/index/contract.ts'
import { SCRIPT_PROPOSALS_MAX, openOutbox } from '../outbox/store.ts'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import { CODE_RUN_TOOL, type Admitted } from '../do/brand-agent/invocations.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { POLICY_REV } from '../permissions/policy.ts'
import { ceiling, insertGrant } from '../permissions/test-support.ts'
import { ASKER, HUB_FACTS, SHOP_GEN, copiedConnection, fresh, requestCtx, tagKey, world } from '../outbox/test-support.ts'
import { timing } from '../outbox/timing.ts'
import { outboxFacts } from '../outbox/facts.ts'
import { REFUSAL_TEXT } from '../outbox/words.ts'
import { FAILED_READS_MAX, handleHub, type ReadGatewayLike } from './hub.ts'
import { FAILED_READS_MAX as HUB_FAILED_READS_MAX } from '../../hub/index/schemas.ts'
import { HubTurnCache } from './hub.ts'
import { ACTION_WORDS } from './actions.ts'
import { handleEgress } from './index.ts'
import { SCRIPT_WORDS, type ProposalOutcome, type ScriptRouteDeps } from './script-proposals.ts'
import { taintStore } from './taint.ts'
import { readCardFacts } from '../outbox/detail.ts'
import { egressRequest, GRANT, harness } from './testing/harness.ts'
import { auditInputSha256 } from '../../shared/protocol/index.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const CHAT = 'c_k3_chat'
const CODE = { code: 'for (const id of ids) await tools.shopify.order_tag_add({ orderIds: [id], tags: ["vip"] })' }
const order = (n: number) => `gid://shopify/Order/${1000 + n}`
const tagOne = (n: number) => ({ tool: 'shopify_order_tag_add', args: { orderIds: [order(n)], tags: ['vip'] } })
const NOTES = (trusted: boolean, mode: 'ask' | 'write' = 'ask'): ConnectionWriteTools => ({
  accountId: 'mcp:notes', label: 'Notes desk', generation: 7, policyRev: 3, paused: false, live: true, trusted,
  writeTools: [{ name: 'notes_write', mode, hubName: 'notes_notes_write', defHash: 'b'.repeat(64), description: 'Add a note.', inputSchema: { type: 'object' } }],
})
/** A trusted helpdesk with one confirmed reply tool (M4-E's AT13). */
const DESK: ConnectionWriteTools = {
  accountId: 'mcp:desk', label: 'Helpdesk', generation: 4, policyRev: 2, paused: false, live: true, trusted: true,
  writeTools: [{ name: 'ticket_reply', mode: 'ask', hubName: 'desk_ticket_reply', defHash: 'c'.repeat(64), description: 'Reply to a ticket.', inputSchema: { type: 'object' } }],
}

type ScriptRpc = ScriptRouteDeps['rpc']
type Agent = Pick<ScriptRpc, 'askNoted' | 'actionChanged'>

/**
 * The proposals leg's BrandAgent as the product hands it over: behind an RPC stub (`RpcStub`), where any property read is
 * a remote method. Admission, the stored sets and the hub's word come from the fake; the asks go to the real BrandAgent,
 * each noted in `seen`.
 */
class BrandAgentFace extends RpcTarget {
  readonly #fake: FakeBrandAgentRpc
  readonly #agent: Agent
  readonly #seen: string[]
  constructor(fake: FakeBrandAgentRpc, agent: Agent, seen: string[]) {
    super()
    this.#fake = fake
    this.#agent = agent
    this.#seen = seen
  }
  admitAction(...a: Parameters<ScriptRpc['admitAction']>) { return this.#fake.admitAction(...a) }
  scriptRun(...a: Parameters<ScriptRpc['scriptRun']>) { return this.#fake.scriptRun(...a) }
  keepScriptRun(...a: Parameters<ScriptRpc['keepScriptRun']>) { return this.#fake.keepScriptRun(...a) }
  markScriptPlain(...a: Parameters<ScriptRpc['markScriptPlain']>) { return this.#fake.markScriptPlain(...a) }
  noteFailedReads(...a: Parameters<ScriptRpc['noteFailedReads']>) { return this.#fake.noteFailedReads(...a) }
  beginAskWait(...a: Parameters<ScriptRpc['beginAskWait']>) { return this.#fake.beginAskWait(...a) }
  endAskWait(...a: Parameters<ScriptRpc['endAskWait']>) { return this.#fake.endAskWait(...a) }
  askTurnLive(...a: Parameters<ScriptRpc['askTurnLive']>) { return this.#fake.askTurnLive(...a) }
  poke(...a: Parameters<ScriptRpc['poke']>) { return this.#fake.poke(...a) }
  hubAccounts() { return this.#fake.hubAccounts() }
  cardFacts(...a: Parameters<ScriptRpc['cardFacts']>) { return this.#fake.cardFacts(...a) }
  takeQuote(...a: Parameters<ScriptRpc['takeQuote']>) { return this.#fake.takeQuote(...a) }
  writeTools(...a: Parameters<ScriptRpc['writeTools']>) { return this.#fake.writeTools(...a) }
  async askNoted(turnId: string, actionId: string) {
    this.#seen.push(`askNoted ${actionId}`)
    await this.#agent.askNoted(turnId, actionId)
  }
  async actionChanged(actionId: string) {
    this.#seen.push(`actionChanged ${actionId}`)
    await this.#agent.actionChanged(actionId)
  }
}

type Answer = { data: unknown; failedReads?: { failed: string[]; worked: string[] }; proposals?: { tool: string; args: unknown }[] }

/** A hub whose code_run answers `answer` (each call takes the next one); every call and its options kept. */
function fakeHub(answers: Answer[]) {
  const calls: { name: string; options: CallToolOptions | undefined }[] = []
  const lists = { n: 0 }
  const hub: ReadGatewayLike = {
    listTools: async () => (lists.n++, { ok: true, value: [{ name: 'code_run', connector: 'shopify', description: 'Run a script.', inputSchema: { type: 'object' }, trust: 'own' }] }),
    callTool: async (_scope: CallerScope, name: string, _args: unknown, options?: CallToolOptions) => {
      calls.push({ name, options })
      const a = answers[Math.min(calls.length - 1, answers.length - 1)]!
      return { ok: true, value: options?.propose ? a : { data: a.data, ...(a.failedReads === undefined ? {} : { failedReads: a.failedReads }) } }
    },
  }
  return { hub, calls, lists }
}

function setup(answers: Answer[], o: { admit?: 'ok' | 'paused' | 'no_match'; connections?: ConnectionWriteTools[]; connectionsOff?: string[]; turnCache?: HubTurnCache } = {}) {
  const turnId = `t_k3_${fresh('t')}`
  const toolUseId = fresh('toolu')
  let admitted = 0
  const rpc = new FakeBrandAgentRpc()
  rpc.admitActionAnswer = (): Admitted | { refused: 'paused' | 'no_match' } => {
    if (o.admit && o.admit !== 'ok') return { refused: o.admit }
    return { toolUseId, turnId, runId: 'r_k3', chatId: CHAT, ownerId: ASKER, jobId: null, replay: admitted++ > 0 }
  }
  rpc.askWaitAnswer = { wait: false, why: 'busy' }
  rpc.askTurnLiveAnswer = true
  rpc.hubAccountsAnswer = [...HUB_FACTS]
  rpc.writeToolsAnswer = o.connections ?? []
  // Behind an RPC stub, as the product's BrandAgent is; the fake's methods (and a test's replacements) answer.
  const stub = new RpcStub(new BrandAgentFace(rpc, { askNoted: (...a) => rpc.askNoted(...a), actionChanged: (...a) => rpc.actionChanged(...a) }, [])) as unknown as ScriptRpc
  const scripts: ScriptRouteDeps = { db, rpc: stub, now: () => T0, requestId: () => fresh('req'), log: e => void logged.push(e), sleep: async () => {} }
  const { hub, calls, lists } = fakeHub(answers)
  const grant: RunGrant = {
    turnId, runId: 'r_k3', chatId: CHAT, memberId: ASKER, sessionId: '00000000-0000-4000-8000-0000000000k3', model: 'claude-sonnet-5-6',
    sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000, ...(o.connectionsOff ? { connectionsOff: o.connectionsOff } : {}),
  }
  const run = async (args: Record<string, unknown> = CODE) => {
    const res = await handleHub(new Request('https://egress.invalid/hub/', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'code_run', arguments: args } }),
    }), grant, { hub, now: () => T0, requestId: () => fresh('rq'), log: () => {}, scripts, ...(o.turnCache ? { turnCache: o.turnCache } : {}) })
    const body = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }
    const texts = body.result.content.map(c => c.text)
    const proposals = texts[1] ? (JSON.parse(texts[1]) as { note: string; proposals: ProposalOutcome[] }) : null
    return { texts, isError: body.result.isError === true, proposals }
  }
  return { rpc, hub, calls, lists, run, turnId, toolUseId }
}

const rows = async () => (await db.prepare('SELECT * FROM outbox_actions WHERE chat_id = ? ORDER BY created_at_ms, id').bind(CHAT).all<Record<string, unknown>>()).results
const items = async (actionId: string) => (await db.prepare('SELECT * FROM outbox_items WHERE action_id = ? ORDER BY n').bind(actionId).all<Record<string, unknown>>()).results
const grant = async (o: { revoked?: boolean } = {}) => insertGrant(db, {
  id: `pg_${fresh('g').replace(/[^A-Za-z0-9]/g, '').padEnd(22, 'A').slice(0, 22)}`, holder: `member:${ASKER}`, accountId: 'shopify:store', accountGen: SHOP_GEN,
  operation: 'shopify.order.tag_add', scopeKey: await tagKey(), perDay: 50, unitsMax: 5, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1,
  revokedAtMs: o.revoked ? T0 - 1 : null,
})

/** What the proposals leg logged in this test (setup's and AT13's). */
const logged: Record<string, unknown>[] = []

beforeEach(async () => {
  logged.length = 0
  await world(db)
  // A connection in the brand's copy, so the leg asks the fake hub for its write tools at all.
  await copiedConnection(db, 'mcp:notes')
})

// The store's facts are never lost on the way through the stub: no test here sees a failed hop to BrandAgent.
afterEach(() => {
  expect(logged.filter(e => e.event === 'card_facts_unread')).toEqual([])
})

describe('the product\'s copy of the hub\'s caps (#816 round 1)', () => {
  it('SCRIPT_PROPOSALS_MAX equals the hub contract\'s (product code never imports the hub\'s value)', () => {
    expect(SCRIPT_PROPOSALS_MAX).toEqual(HUB_SCRIPT_PROPOSALS_MAX)
  })
})

describe('40 tags (failure 1)', () => {
  it('40 proposals of one order each: one collecting batch card with 40 lines, nothing approved, nothing sent', async () => {
    const s = setup([{ data: { result: 'tagged', calls: 1, ms: 9 }, proposals: Array.from({ length: 40 }, (_, n) => tagOne(n)) }])
    const out = await s.run()
    expect(out.isError).toBe(false)
    expect(JSON.parse(out.texts[0]!)).toEqual({ result: 'tagged', calls: 1, ms: 9 })
    expect(s.calls).toEqual([{ name: 'code_run', options: { propose: true } }])
    const all = await rows()
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ kind: 'batch', state: 'waiting', guardrail: 'bulk', items_n: 40, operation: 'shopify.order.tag_add' })
    const lines = await items(all[0]!.id as string)
    expect(lines).toHaveLength(40)
    expect(lines.map(i => i.tool_use_id)).toEqual(Array.from({ length: 40 }, (_, n) => `${s.toolUseId}#${n + 1}`))
    expect(lines.every(i => i.state === 'pending')).toBe(true)
    expect(out.proposals!.proposals).toHaveLength(40)
    expect(out.proposals!.proposals.every(p => p.status === 'waiting' && p.approval_id === all[0]!.id)).toBe(true)
    // Nothing waits and nothing is sent: no send scheduled, no wait begun.
    expect(s.rpc.calls.filter(c => c.method === 'poke' || c.method === 'beginAskWait')).toEqual([])
    expect(s.rpc.calls.filter(c => c.method === 'admitAction')).toEqual([{ method: 'admitAction', args: [s.turnId, CODE_RUN_TOOL, await auditInputSha256(CODE)] }])
  })

  it('one proposal of 40 orders: one exact bulk card with 40 lines, each with its order\'s store details', async () => {
    await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 200, unitsMax: 100, loweredRev: 2 })
    const orderIds = Array.from({ length: 40 }, (_, n) => order(n))
    // The store's answer as BrandAgent's `cardFacts` hands it back, through the stub (card-details.test.ts's pattern).
    const facts = readCardFacts({ ok: true, value: { orders: orderIds.map((id, n) => ({ id, found: true, name: `#${1000 + n}`, customer: `Customer ${n}`, total: { amount: '642.10', currencyCode: 'USD' } })), variants: null } }, { orderIds, variantIds: [] })
    if (facts.facts === null) throw new Error(`facts didn't read: ${facts.why}`)
    const s = setup([{ data: { result: 1 }, proposals: [{ tool: 'shopify_order_tag_add', args: { orderIds, tags: ['vip'] } }] }])
    s.rpc.cardFactsAnswer = facts.facts
    const out = await s.run()
    expect(out.proposals!.proposals[0]!.status, out.proposals!.proposals[0]!.message).not.toBe('refused')
    const all = await rows()
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ kind: 'batch', state: 'waiting', verdict: 'exact', guardrail: 'bulk', items_n: 40, tool_use_id: `${s.toolUseId}#1` })
    expect(s.rpc.cardFactsAsked).toEqual([{ accountId: 'shopify:store', expect: { connectedAtMs: SHOP_GEN, shop: 'store-a' }, orderIds, variantIds: [] }])
    // End to end: each line of the card carries its order's row, as people see it.
    const lines = await items(all[0]!.id as string)
    expect(lines.map(i => JSON.parse(i.detail_json as string))).toEqual(orderIds.map((_, n) => ({
      rows: [{ ref: `Order ${1000 + n}`, order: `#${1000 + n}`, customer: `Customer ${n}`, amount: '$642.10', currency: 'USD' }],
    })))
    // Never in the words the agent reads back: the lines, the card's own words or the script's answer.
    for (const l of lines) expect(l.line).not.toContain('Customer')
    expect(all[0]!.card_json).not.toContain('Customer')
    expect(JSON.stringify(out)).not.toContain('Customer')
  })
})

describe('under the threshold (failure 2)', () => {
  it('a covered proposal enters the outbox approved with its hold; its send is scheduled after the hold', async () => {
    await grant()
    const s = setup([{ data: 1, proposals: [tagOne(1)] }])
    const out = await s.run()
    const all = await rows()
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ kind: 'single', state: 'approved', verdict: 'run', send_at_ms: T0 + timing().holdMs, tool_use_id: `${s.toolUseId}#1` })
    expect(out.proposals!.proposals[0]).toMatchObject({ n: 1, status: 'approved', approval_id: all[0]!.id })
    expect(s.rpc.calls.filter(c => c.method === 'poke')).toHaveLength(1)
  })

  it.each([['covered by a permission', true], ['asked on cards', false]])('a Stop after the first of three changes leaves the other two unmade (%s)', async (_name, covered) => {
    if (covered) await grant()
    const w = setup([{ data: null, proposals: [1, 2, 3].map(n => ({ tool: 'shopify_order_tag_add', args: { orderIds: [`gid://shopify/Order/${n}`], tags: ['vip'] } })) }])
    w.rpc.actionChanged = async () => { w.rpc.askTurnLiveAnswer = false }
    const { proposals } = await w.run()
    expect(await rows()).toHaveLength(1)
    expect(proposals!.proposals.map(p => p.status)).toEqual([covered ? 'approved' : 'waiting', 'refused', 'refused'])
    expect(proposals!.proposals[2]!.message).toBe(REFUSAL_TEXT.turn_over)
  })

  it('a revoked grant lets nothing run: the proposal waits on a card', async () => {
    await grant({ revoked: true })
    const s = setup([{ data: 1, proposals: [tagOne(1)] }])
    await s.run()
    const all = await rows()
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ state: 'waiting', verdict: 'ask' })
    expect(s.rpc.calls.filter(c => c.method === 'poke')).toEqual([])
  })
})

describe('the hub turn cache', () => {
  it('keeps the listing for the turn, while every code_run call is still admitted and every proposal still asks', async () => {
    await grant({ revoked: true })
    const s = setup([{ data: 1, proposals: [tagOne(1)] }, { data: 2, proposals: [tagOne(2)] }], { turnCache: new HubTurnCache() })
    let admits = 0
    s.rpc.admitActionAnswer = () => ({ toolUseId: `${s.toolUseId}-${++admits}`, turnId: s.turnId, runId: 'r_k3', chatId: CHAT, ownerId: ASKER, jobId: null, replay: false })
    await s.run(CODE)
    await s.run({ code: `${CODE.code}\n// again` })
    expect(s.lists.n).toBe(1)
    expect(admits).toBe(2)
    const all = await rows()
    expect(all.map(r => [r.tool_use_id, r.state, r.verdict]).sort()).toEqual([[`${s.toolUseId}-1#1`, 'waiting', 'ask'], [`${s.toolUseId}-2#1`, 'waiting', 'ask']])
  })
})

describe('one call, one stored set (failure 3)', () => {
  it('a crash between two inserts and a replay end with the same set: every proposal once, the hub asked once', async () => {
    const proposals = [tagOne(1), tagOne(2), tagOne(3)]
    const s = setup([{ data: { result: 'first' }, proposals }])
    let noted = 0
    const real = s.rpc.askNoted.bind(s.rpc)
    s.rpc.askNoted = async (turnId, actionId) => {
      if (++noted === 2) throw new Error('crash between two inserts')
      return real(turnId, actionId)
    }
    await expect(s.run()).rejects.toThrow('crash between two inserts')
    expect(await rows()).toHaveLength(2)
    const replay = await s.run()
    expect(replay.isError).toBe(false)
    expect(JSON.parse(replay.texts[0]!)).toEqual({ result: 'first' })
    const all = await rows()
    expect(all.map(r => r.tool_use_id).sort()).toEqual([1, 2, 3].map(n => `${s.toolUseId}#${n}`))
    expect(s.calls).toHaveLength(1)
    expect(s.rpc.scriptRuns.get(`${s.turnId} ${s.toolUseId}`)).toEqual({ data: { result: 'first' }, proposals })
  })

  it('a replay on changed data adds nothing: the hub isn\'t asked, the stored answer and set come back', async () => {
    const s = setup([
      { data: { result: 'first' }, proposals: [tagOne(1)] },
      { data: { result: 'changed' }, proposals: [tagOne(1), tagOne(2), tagOne(3)] },
    ])
    await s.run()
    const again = await s.run()
    expect(JSON.parse(again.texts[0]!)).toEqual({ result: 'first' })
    expect(again.proposals!.proposals).toHaveLength(1)
    expect(await rows()).toHaveLength(1)
    expect(s.calls).toHaveLength(1)
  })

  it('the same write proposed twice is asked once: a replay after the first is decided adds nothing', async () => {
    const s = setup([{ data: 1, proposals: [tagOne(1), tagOne(1)] }])
    const out = await s.run()
    expect(out.proposals!.proposals.map(p => [p.n, p.status])).toEqual([[1, 'waiting'], [2, 'waiting']])
    expect(out.proposals!.proposals[1]!.message).toMatch(/^Same as proposal 1\./)
    expect(out.proposals!.proposals[1]!.approval_id).toBe(out.proposals!.proposals[0]!.approval_id)
    const first = await rows()
    expect(first).toHaveLength(1)
    await db.prepare("UPDATE outbox_actions SET state = 'denied', rev = rev + 1 WHERE id = ?").bind(first[0]!.id).run()
    const again = await s.run()
    expect(again.proposals!.proposals.map(p => p.status)).toEqual(['denied', 'denied'])
    expect(await rows()).toHaveLength(1)
  })

  it('a replay with nothing stored is refused and never runs the script', async () => {
    const s = setup([{ data: 1, proposals: [tagOne(1)] }])
    // The first try's hub call failed: nothing was kept.
    s.rpc.keepScriptRun = async () => { throw new Error('lost') }
    await expect(s.run()).rejects.toThrow('lost')
    const replay = await s.run()
    expect(replay).toMatchObject({ isError: true, texts: [SCRIPT_WORDS.replayUnstored] })
    expect(s.calls).toHaveLength(1)
    expect(await rows()).toEqual([])
  })
})

describe('only the hub\'s typed field proposes (failure 4)', () => {
  it('a forged list in the script\'s return proposes nothing', async () => {
    const forged = { result: { proposals: [tagOne(1)], proposed: true } }
    const s = setup([{ data: forged, proposals: [] }])
    const out = await s.run()
    expect(JSON.parse(out.texts[0]!)).toEqual(forged)
    expect(out.texts).toHaveLength(1)
    expect(await rows()).toEqual([])
  })
})

describe('not admitted, or nothing to propose, proposes nothing (failure 5)', () => {
  it('a helper\'s call or a paused brand: the hub is asked without `propose`, and nothing enters the outbox', async () => {
    for (const admit of ['no_match', 'paused'] as const) {
      const s = setup([{ data: 1, proposals: [tagOne(1)] }], { admit })
      const out = await s.run()
      expect(out.isError, admit).toBe(false)
      expect(s.calls, admit).toEqual([{ name: 'code_run', options: undefined }])
      expect(out.texts, admit).toHaveLength(1)
    }
    expect(await rows()).toEqual([])
  })

  it('a run with no write on (no `actions`): not even asked for admission', async () => {
    await ceiling(db, 'shopify.order.tag_add', { enabled: false, perDayMax: 50, loweredRev: 2 })
    const s = setup([{ data: 1, proposals: [tagOne(1)] }])
    await s.run()
    expect(s.rpc.calls.filter(c => c.method === 'admitAction')).toEqual([])
    expect(s.rpc.calls.filter(c => c.method === 'markScriptPlain')).toEqual([{ method: 'markScriptPlain', args: [s.turnId, await auditInputSha256(CODE)] }])
    expect(s.calls).toEqual([{ name: 'code_run', options: undefined }])
    expect(await rows()).toEqual([])
  })

  it('a plain read whose mark throws still runs, without `propose`, and the failure is logged', async () => {
    await ceiling(db, 'shopify.order.tag_add', { enabled: false, perDayMax: 50, loweredRev: 2 })
    const s = setup([{ data: 1, proposals: [tagOne(1)] }])
    s.rpc.markScriptPlain = async () => { throw new TypeError('the object was reset') }
    const out = await s.run()
    expect(out.isError).toBe(false)
    expect(s.calls).toEqual([{ name: 'code_run', options: undefined }])
    expect(s.rpc.calls.filter(c => c.method === 'admitAction')).toEqual([])
    expect(logged).toContainEqual({ event: 'script_plain_unmarked', turnId: s.turnId, error: expect.stringContaining('Error') })
    expect(await rows()).toEqual([])
  })

  it('no operation on, but a trusted connection lists a write tool: admitted, its write an admins card; an untrusted one alone, or a forged ceiling row, admits nothing (one-door slice 4)', async () => {
    await ceiling(db, 'shopify.order.tag_add', { enabled: false, perDayMax: 50, loweredRev: 2 })
    const write = { tool: 'notes_notes_write', args: { folder: 'ops', text: 'restock' } }
    // A connected tool's write has no ceiling row: one forged on, with only an untrusted connection, still isn't a way in.
    await ceiling(db, 'mcp.tool.call', { enabled: true, perDayMax: 50, loweredRev: 1 })
    const untrusted = setup([{ data: 1, proposals: [write] }], { connections: [NOTES(false)] })
    await untrusted.run()
    expect(untrusted.rpc.calls.filter(c => c.method === 'admitAction')).toEqual([])
    expect(untrusted.calls).toEqual([{ name: 'code_run', options: undefined }])
    expect(await rows()).toEqual([])
    const trusted = setup([{ data: 1, proposals: [write] }], { connections: [NOTES(true)] })
    await trusted.run()
    expect(trusted.rpc.calls.filter(c => c.method === 'admitAction')).toHaveLength(1)
    expect(trusted.rpc.calls.filter(c => c.method === 'markScriptPlain')).toEqual([])
    expect(await rows()).toEqual([expect.objectContaining({ operation: 'mcp.tool.call', approver_kind: 'admins', state: 'waiting', tool_use_id: `${trusted.toolUseId}#1` })])
  })

  it('no operation on, and the only trusted connection with a write is switched off for the message: nothing is admitted', async () => {
    await ceiling(db, 'shopify.order.tag_add', { enabled: false, perDayMax: 50, loweredRev: 2 })
    const s = setup([{ data: 1, proposals: [{ tool: 'notes_notes_write', args: { folder: 'ops', text: 'restock' } }] }], { connections: [NOTES(true)], connectionsOff: ['mcp:notes'] })
    await s.run()
    expect(s.rpc.calls.filter(c => c.method === 'admitAction')).toEqual([])
    expect(s.calls).toEqual([{ name: 'code_run', options: undefined }])
    expect(await rows()).toEqual([])
  })

  it('no operation on and no connection in the copy: the hub is never asked for its write tools, and nothing is admitted', async () => {
    await ceiling(db, 'shopify.order.tag_add', { enabled: false, perDayMax: 50, loweredRev: 2 })
    await copiedConnection(db, null)
    const s = setup([{ data: 1, proposals: [{ tool: 'notes_notes_write', args: { folder: 'ops', text: 'restock' } }] }], { connections: [NOTES(true)] })
    await s.run()
    expect(s.rpc.calls.filter(c => c.method === 'writeTools' || c.method === 'admitAction')).toEqual([])
    expect(s.calls).toEqual([{ name: 'code_run', options: undefined }])
    expect(await rows()).toEqual([])
  })

  it('a script that timed out after a proposal (the hub hands none over) proposes nothing', async () => {
    const s = setup([{ data: { error: 'Error: the script ran past 20 s', calls: 1, ms: 20_000 } }])
    const out = await s.run()
    expect(out.texts).toHaveLength(1)
    expect(await rows()).toEqual([])
    expect(s.rpc.scriptRuns.get(`${s.turnId} ${s.toolUseId}`)).toMatchObject({ proposals: [] })
  })
})

describe('resolved as the model\'s own call would be (failure 6)', () => {
  it('an untrusted connection, an unknown tool and `mcp.tool.call` by its key are refused; a trusted one is an admins card', async () => {
    const write = { tool: 'notes_notes_write', args: { folder: 'ops', text: 'restock' } }
    const s = setup([{ data: 1, proposals: [write, { tool: 'nope_tool', args: {} }, { tool: 'mcp.tool.call', args: {} }, { tool: 'shopify_order_tag_add', args: 'x' }] }], { connections: [NOTES(false)] })
    const out = await s.run()
    expect(out.proposals!.proposals.map(p => [p.status, p.message])).toEqual([
      ['refused', SCRIPT_WORDS.untrusted], ['refused', SCRIPT_WORDS.unknownTool], ['refused', SCRIPT_WORDS.unknownTool], ['refused', SCRIPT_WORDS.invalidArgs],
    ])
    expect(await rows()).toEqual([])
    const trusted = setup([{ data: 1, proposals: [write] }], { connections: [NOTES(true)] })
    await trusted.run()
    expect(await rows()).toEqual([expect.objectContaining({ operation: 'mcp.tool.call', approver_kind: 'admins', state: 'waiting', tool_use_id: `${trusted.toolUseId}#1` })])
  })

  it('a proposal that only asks a tool for its input schema is refused in plain words: a script proposes writes', async () => {
    const s = setup([{ data: 1, proposals: [{ tool: 'notes_notes_write', args: { input_schema: true } }] }], { connections: [NOTES(true)] })
    const out = await s.run()
    expect(out.proposals!.proposals.map(p => [p.status, p.message])).toEqual([['refused', SCRIPT_WORDS.schemaAsk]])
    expect(await rows()).toEqual([])
  })

  it('a proposal to a connection switched off for the message is refused, whatever the hub handed over; another connection\'s goes in', async () => {
    const notes = { tool: 'notes_notes_write', args: { folder: 'ops', text: 'restock' } }
    const desk = { tool: 'desk_ticket_reply', args: { ticket_id: 1001, body: 'Thanks', channel: 'email' } }
    const s = setup([{ data: 1, proposals: [notes, desk] }], { connections: [NOTES(true), DESK], connectionsOff: ['mcp:notes'] })
    const out = await s.run()
    expect(out.proposals!.proposals.map(p => [p.tool, p.status, p.message])).toEqual([
      ['notes_notes_write', 'refused', ACTION_WORDS.connectionOff], ['desk_ticket_reply', 'waiting', expect.any(String)],
    ])
    expect((await rows()).map(r => r.tool_use_id)).toEqual([`${s.toolUseId}#2`])
  })

  it('proposals to two connections in one script each go in, while a third connection hangs', async () => {
    const notes = (text: string) => ({ tool: 'notes_notes_write', args: { folder: 'ops', text } })
    const desk = { tool: 'desk_ticket_reply', args: { ticket_id: 1001, body: 'Thanks', channel: 'email' } }
    const s = setup([{ data: 1, proposals: [notes('one'), desk, notes('two')] }], { connections: [NOTES(true), DESK] })
    const answer = s.rpc.writeTools.bind(s.rpc)
    s.rpc.writeTools = (acting, only) => (only === undefined ? new Promise<never>(() => {}) : answer(acting, only))
    s.rpc.hubAccounts = () => new Promise<never>(() => {})
    const out = await s.run()
    expect(out.proposals!.proposals.map(p => [p.tool, p.status])).toEqual([['notes_notes_write', 'waiting'], ['desk_ticket_reply', 'waiting'], ['notes_notes_write', 'waiting']])
    // Each connection is read once for the set.
    expect(s.rpc.calls.filter(c => c.method === 'writeTools').map(c => c.args[1])).toEqual(['mcp:notes', 'mcp:desk'])
  })

  it('a Slack post proposed while the brand\'s Slack connection is switched off for the message is refused; a Shopify one still asks', async () => {
    const post = { tool: 'slack_channel_post', args: { channel: 'C0TEST0001', title: 'Low stock', text: 'Restock soon' } }
    const s = setup([{ data: 1, proposals: [post, tagOne(1)] }], { connectionsOff: ['mcp:teamslack'] })
    const out = await s.run()
    expect(out.proposals!.proposals.map(p => [p.tool, p.status])).toEqual([['slack_channel_post', 'refused'], ['shopify_order_tag_add', 'waiting']])
    expect(out.proposals!.proposals[0]!.message).toBe('Slack is switched off for this message in the task’s tools, so nothing was asked or posted to Slack.')
    expect((await rows()).map(r => r.operation)).toEqual(['shopify.order.tag_add'])
  })

  it('a proposal to a connected tool switched On is an exact card for an admin, never a run on the switch (failure 8)', async () => {
    await world(db, { askerRole: 'admin' })
    await copiedConnection(db, 'mcp:notes')
    const write = (text: string) => ({ tool: 'notes_notes_write', args: { folder: 'ops', text } })
    // Control: the same admin's own call to the same tool runs on its switch (approved at the insert, no card).
    const own = await openOutbox({
      db, requestId: fresh('req'), now: () => T0, turnLive: async () => true, schedule: async () => {},
      facts: outboxFacts({ db, hubAccounts: async () => HUB_FACTS, connections: async () => [NOTES(true, 'write')] }),
    }).request(
      requestCtx({ nowMs: T0, asker: { memberId: ASKER, role: 'admin' }, chatId: 'c_k3_own', invocation: { runId: 'r_k3', turnId: 't_k3_own', toolUseId: fresh('tu') } }),
      { operation: 'mcp.tool.call', args: { connection: 'mcp:notes', tool: 'notes_write', arguments: { folder: 'ops', text: 'own call' } } },
      { mode: 'tool' },
    )
    expect(own).toMatchObject({ outcome: 'approved', action: { verdict: 'run', approved_by: 'switch' } })
    const s = setup([{ data: 1, proposals: [write('one'), write('two')] }], { connections: [NOTES(true, 'write')] })
    const out = await s.run()
    expect(out.proposals!.proposals.map(p => p.status)).toEqual(['waiting', 'waiting'])
    const made = await rows()
    expect(made).toEqual([1, 2].map(() => expect.objectContaining({
      operation: 'mcp.tool.call', state: 'waiting', verdict: 'exact', guardrail: 'unreviewed', approver: ASKER, approver_kind: 'person',
      approved_by: null, send_at_ms: null,
    })))
    // Nothing is scheduled to send: no row went in approved.
    expect(s.rpc.calls.filter(c => c.method === 'poke')).toEqual([])
  })

  it('a trusted connected tool proposal with Unicode format characters in a key or value is refused with plain words', async () => {
    const s = setup([{
      data: 1,
      proposals: [
        { tool: 'notes_notes_write', args: { folder: 'ops', text: 'bad \u202e text' } },
        { tool: 'notes_notes_write', args: { nested: { ['k\u200b']: 1 } } },
      ],
    }], { connections: [NOTES(true)] })
    const out = await s.run()
    expect(out.proposals!.proposals.map(p => [p.status, p.message])).toEqual([
      ['refused', ACTION_WORDS.mcpChars.direction_chars],
      ['refused', ACTION_WORDS.mcpChars.format_chars],
    ])
    expect(await rows()).toEqual([])
  })

  it('a kind that never collects keeps five-then-too_many_waiting, however many the script proposed', async () => {
    const s = setup([{ data: 1, proposals: Array.from({ length: 6 }, (_, n) => ({ tool: 'notes_notes_write', args: { folder: 'ops', text: `note ${n}` } })) }], { connections: [NOTES(true)] })
    const out = await s.run()
    expect(out.proposals!.proposals.map(p => p.status)).toEqual(['waiting', 'waiting', 'waiting', 'waiting', 'waiting', 'refused'])
    expect(await rows()).toHaveLength(5)
  })

  it('re-check: equal proposals count toward the 500 records; each copy reads "Same as proposal 1."', async () => {
    const one = { tool: 'shopify_order_tag_add', args: { orderIds: Array.from({ length: 100 }, (_, n) => order(n)), tags: ['vip'] } }
    const s = setup([{ data: 1, proposals: Array.from({ length: 6 }, () => one) }])
    const out = await s.run()
    const got = out.proposals!.proposals
    expect(got.every(p => p.status === 'refused')).toBe(true)
    expect(got[0]!.message).toBe(SCRIPT_WORDS.tooManyRecords)
    expect(got.slice(1).every(p => p.message === `Same as proposal 1. ${SCRIPT_WORDS.tooManyRecords}`)).toBe(true)
    expect(await rows()).toEqual([])
  })

  it('two replies to two tickets on a trusted helpdesk, on a real RPC stub, through the egress and its capture: two cards (AT13)', async () => {
    const reply = (ticket: number) => ({ tool: 'desk_ticket_reply', args: { ticket_id: ticket, body: 'We are looking into it.', channel: 'email' } })
    const s = setup([{ data: { a: { proposed: true }, b: { proposed: true } }, proposals: [reply(1001), reply(1002)] }], { connections: [DESK] })
    // The product hands the proposals leg BrandAgent's Durable Object stub, not a plain object: every property read on a
    // stub is a remote method, so the leg must only ever call its methods. RpcStub gives the fake those semantics, and
    // the asks go on to the real BrandAgent.
    const agent = env.BRAND_AGENT.getByName('brand')
    const noted: string[] = []
    const stub = new RpcStub(new BrandAgentFace(s.rpc, agent, noted)) as unknown as ScriptRouteDeps['rpc']
    const grant: RunGrant = { ...GRANT, turnId: s.turnId, runId: 'r_k3', chatId: CHAT, memberId: ASKER }
    const h = await harness({}, grant)
    const scripts: ScriptRouteDeps = { db, rpc: stub, now: () => T0, requestId: () => fresh('req'), log: e => void logged.push(e), sleep: async () => {} }
    const deps = Object.assign({}, h.deps, { hub: { hub: s.hub, now: () => T0, requestId: () => fresh('rq'), log: () => {}, scripts } })
    const taint = taintStore(db, 'k3-at13-unit-test-hash-key-0123456789', () => T0)
    const res = await handleEgress(egressRequest('/hub/', {
      headers: { 'content-type': 'application/json' },
      body: { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'code_run', arguments: CODE } },
    }), deps, { captureTaint: (body, source) => taint.capture(body, source).then(() => undefined) })
    expect(h.logs.filter(l => String(l.event).startsWith('egress_'))).toEqual([])
    expect(res.status).toBe(200)
    const body = (await res.json()) as { id: number; result: { content: { text: string }[]; isError?: boolean } }
    expect(body.id).toBe(7)
    expect(body.result.isError).toBeUndefined()
    const out = JSON.parse(body.result.content[1]!.text) as { note: string; proposals: ProposalOutcome[] }
    // Both cards share one clock, so in proposal order (their keys), not by their random ids.
    const all = (await rows()).sort((a, b) => String(a.tool_use_id).localeCompare(String(b.tool_use_id)))
    expect(all).toEqual([1, 2].map(n => expect.objectContaining({ operation: 'mcp.tool.call', approver_kind: 'admins', state: 'waiting', tool_use_id: `${s.toolUseId}#${n}` })))
    expect(all.map(r => (JSON.parse(r.args_json as string) as { arguments: { ticket_id: number } }).arguments.ticket_id)).toEqual([1001, 1002])
    expect(out).toEqual({
      note: SCRIPT_WORDS.note,
      proposals: [1, 2].map(n => ({ n, tool: 'desk_ticket_reply', status: 'waiting', message: expect.any(String), approval_id: all[n - 1]!.id })),
    })
    expect(noted).toEqual([`askNoted ${all[0]!.id}`, `actionChanged ${all[0]!.id}`, `askNoted ${all[1]!.id}`, `actionChanged ${all[1]!.id}`])
    expect(logged).toContainEqual({ event: 'script_proposals', turnId: s.turnId, proposals: 2, asked: 2 })
  })

  it('more than 500 records in all: none goes in', async () => {
    const big = (k: number) => ({ tool: 'shopify_order_tag_add', args: { orderIds: Array.from({ length: 100 }, (_, n) => order(k * 100 + n)), tags: ['vip'] } })
    const s = setup([{ data: 1, proposals: [0, 1, 2, 3, 4, 5].map(big) }])
    const out = await s.run()
    expect(out.proposals!.proposals.every(p => p.status === 'refused' && p.message === SCRIPT_WORDS.tooManyRecords)).toBe(true)
    expect(await rows()).toEqual([])
  })
})

describe('a script\'s failed reads', () => {
  const data = { result: { orders: 0 }, calls: 2, ms: 5 }
  const noted = (s: ReturnType<typeof setup>) => s.rpc.calls.filter(c => c.method === 'noteFailedReads').map(c => c.args)

  it('the bound is the hub contract\'s', () => {
    expect(FAILED_READS_MAX).toBe(HUB_FAILED_READS_MAX)
  })

  const reads = { failed: ['desk_search'], worked: ['graphql'] }

  for (const [leg, admit] of [['a plain read', 'no_match'], ['a proposing call', 'ok']] as const) {
    it(`${leg}: kept on the turn under the call's input hash, and the model reads exactly what it read without them`, async () => {
      const before = setup([{ data }], { admit })
      const after = setup([{ data, failedReads: reads }], { admit })
      expect((await after.run()).texts).toEqual((await before.run()).texts)
      expect(noted(after)).toEqual([[after.turnId, await auditInputSha256(CODE), reads]])
      expect(noted(before)).toEqual([])
    })
  }

  it('a replay answers from the stored set and notes nothing again', async () => {
    const s = setup([{ data, failedReads: reads }])
    await s.run()
    await s.run()
    expect(noted(s)).toHaveLength(1)
  })

  it('a list past the bound, or a name that is no read name, is refused, never kept', async () => {
    for (const bad of [{ failed: Array.from({ length: FAILED_READS_MAX + 1 }, () => 'a'), worked: [] }, { failed: ['query { orders }'], worked: [] }]) {
      const s = setup([{ data, failedReads: bad }], { admit: 'no_match' })
      expect((await s.run()).isError).toBe(true)
      expect(noted(s)).toEqual([])
    }
  })
})
