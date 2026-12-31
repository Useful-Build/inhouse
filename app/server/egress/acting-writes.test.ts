// Whose personal connections a write may reach, on the real D1 with a fake BrandAgent (its `writeTools` is the hub's
// `listWriteTools` answer). Ways it can fail, written down first:
//  1. the hub is asked for the write tools as anyone but the run's own person (routines/acting.ts): the routine principal,
//     an id the request names, or a person for a routine whose instruction someone else wrote; or as a Member, who may
//     change nothing through a connection of their own;
//  2. an approved write goes out as its approver, or an Admin's as no one, so the hub can't check a personal connection's
//     owner;
//  3. a write tool that only previews without its `confirm` goes out without it, so an approved card changes nothing (a
//     tool on Ask each time, or one switched On whose call gets a card anyway);
//  4. a write waits on a connection that isn't its own (one that hangs), or asks the hub again for a list its turn keeps.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import type { Admitted } from '../do/brand-agent/invocations.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { openOutbox } from '../outbox/store.ts'
import { SWITCH_CAP } from '../outbox/switch.ts'
import { ADMIN, ASKER, HUB_FACTS, copiedConnection, fresh, rowOf, sendNow, world } from '../outbox/test-support.ts'
import { withConsent } from '../outbox/operations/mcp-tool-call.ts'
import { callAction, handleActions } from './actions.ts'
import type { ActionsRouteDeps } from './actions.ts'
import { HubTurnCache } from './hub.ts'
import { requestProposals } from './script-proposals.ts'
import type { ScriptRouteDeps } from './script-proposals.ts'
import { taintStore } from './taint.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const CHAT = 'c_t4_acting_chat'
const NOTES: ConnectionWriteTools = {
  accountId: 'mcp:notes', label: 'Notes desk', generation: 7, policyRev: 3, paused: false, live: true, trusted: false,
  writeTools: [{ name: 'notes_write', mode: 'ask', hubName: 'notes_notes_write', defHash: 'b'.repeat(64), description: 'Add a note.', inputSchema: { type: 'object' } }],
}
const ARGS = { folder: 'ops', text: 'Restock done' }

const grantOf = (turnId: string, memberId: string): RunGrant => ({
  turnId, runId: 'r_t4', chatId: CHAT, memberId, sessionId: '00000000-0000-4000-8000-0000000000e4', model: 'claude-sonnet-5-6',
  sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000,
})

function setup(ownerId: string, connection: ConnectionWriteTools = NOTES, args: Record<string, unknown> = ARGS) {
  const turnId = `t_t4_${fresh('t')}`
  const rpc = new FakeBrandAgentRpc()
  rpc.admitActionAnswer = (): Admitted => ({ toolUseId: fresh('toolu'), turnId, runId: 'r_t4', chatId: CHAT, ownerId, jobId: null, replay: false })
  rpc.askWaitAnswer = { wait: false, why: 'busy' }
  rpc.askTurnLiveAnswer = true
  rpc.hubAccountsAnswer = [...HUB_FACTS]
  rpc.writeToolsAnswer = [connection]
  const deps: ActionsRouteDeps = { db, rpc, now: () => T0, requestId: () => fresh('req'), log: () => {}, sleep: async () => {}, argGuard: taintStore(db, 'acting-writes-test-hash-key-0123', () => T0) }
  const list = () => handleActions(new Request('https://egress.invalid/actions/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }), grantOf(turnId, ownerId), deps)
  const asked = () => rpc.calls.filter(c => c.method === 'writeTools').map(c => c.args[0])
  return { rpc, deps, list, asked, call: () => callAction(grantOf(turnId, ownerId), 'notes_notes_write', args, deps) }
}

beforeEach(async () => {
  await world(db)
  await copiedConnection(db, 'mcp:notes')
})

describe('whose write tools the hub is asked for', () => {
  it('a chat lists and calls as its owner; a routine run with no team routine behind it as no one', async () => {
    const chat = setup(ADMIN)
    await chat.list()
    await chat.call()
    expect(chat.asked()).toEqual([ADMIN, ADMIN])
    const routine = setup('m_system')
    await routine.list()
    await routine.call()
    expect(routine.asked()).toEqual([null, null])
  })

  it("a Member as no one: a connection they still own from when they were an Admin isn't offered, and a call to it makes no card; a team one is offered as before", async () => {
    const theirs = setup(ASKER)
    // The hub's owner check: a personal connection's writes are listed to its owner alone.
    theirs.rpc.writeTools = async acting => ({ connections: acting === ASKER ? [NOTES] : [] })
    const names = async (r: Response) => ((await r.json()) as { result: { tools: { name: string }[] } }).result.tools.map(t => t.name)
    expect(await names(await theirs.list())).not.toContain('notes_notes_write')
    expect(await theirs.call()).toMatchObject({ isError: true, structuredContent: { error: 'unknown_operation' } })
    expect((await db.prepare("SELECT COUNT(*) AS n FROM outbox_actions WHERE operation = 'mcp.tool.call'").first<number>('n'))).toBe(0)
    const team = setup(ASKER)
    expect(await names(await team.list())).toContain('notes_notes_write')
    expect(team.asked()).toEqual([null])
  })
})

describe('what a write waits on', () => {
  it("its own connection alone: it makes its card while another connection hangs", async () => {
    const w = setup(ASKER)
    // A read over every connection waits on the one that hangs: the whole write list, and the accounts (to find Slack's).
    w.rpc.writeTools = async (_acting, only) => (only === 'mcp:notes' ? { connections: [NOTES] } : new Promise<never>(() => {}))
    w.rpc.hubAccounts = () => new Promise<never>(() => {})
    const id = ((await w.call()).structuredContent as Record<string, unknown>).approval_id as string
    expect(await rowOf(db, id)).toMatchObject({ operation: 'mcp.tool.call', account_id: 'mcp:notes', state: 'waiting' })
  })

  it("nothing at the hub once the turn's whole list is kept; a name no connection could hold asks nothing", async () => {
    const w = setup(ASKER)
    w.deps.turnCache = new HubTurnCache()
    await w.list()
    await w.call()
    expect(w.asked()).toEqual([null])
    expect(await callAction(grantOf('t_t4_none', ASKER), 'nounderscore', {}, w.deps)).toMatchObject({ isError: true, structuredContent: { error: 'unknown_operation' } })
    expect(w.asked()).toEqual([null])
  })
})

describe('the write goes out as its asker', () => {
  it('approved by an Admin, sent with the asker as the acting member, never the approver', async () => {
    // A Member's names no one: only an Admin writes through a connection of their own.
    for (const [asker, acting] of [[ADMIN, ADMIN], [ASKER, undefined]] as const) {
      const w = setup(asker)
      const id = ((await w.call()).structuredContent as Record<string, unknown>).approval_id as string
      const port = openOutbox({ db, requestId: fresh('a'), now: () => T0 + 1, schedule: async () => {} })
      expect(await port.answer({ memberId: ADMIN, role: 'admin' }, id, { choice: 'approve', ifRev: (await rowOf(db, id))!.rev })).toMatchObject({ action: { state: 'approved' } })
      const hub = await sendNow(db, id, T0 + 20_000)
      expect(hub.calls.map(c => c.req.actingMemberId)).toEqual([acting])
    }
  })
})

describe('the approval card is the vendor\'s "the person agreed"', () => {
  const approveAndSend = async (w: ReturnType<typeof setup>) => approveCard(((await w.call()).structuredContent as Record<string, unknown>).approval_id as string)
  const approveCard = async (id: string) => {
    const row = (await rowOf(db, id))!
    const port = openOutbox({ db, requestId: fresh('a'), now: () => T0 + 1, schedule: async () => {} })
    await port.answer({ memberId: ADMIN, role: 'admin' }, id, { choice: 'approve', ifRev: row.rev })
    return { card: JSON.parse(row.card_json) as { lines: string[] }, sent: (await sendNow(db, id, T0 + 20_000)).calls.map(c => c.req) }
  }

  it('a write that only previews without `confirm` is proposed with it true: the card shows it and the call that goes out carries it', async () => {
    const schema = { type: 'object', properties: { name: { type: 'string' }, confirm: { type: 'boolean' } } }
    const campaigns: ConnectionWriteTools = { ...NOTES, writeTools: [{ ...NOTES.writeTools[0]!, inputSchema: schema }] }
    for (const args of [{ name: 'Spring' }, { name: 'Spring', confirm: false }]) {
      const { card, sent } = await approveAndSend(setup(ASKER, campaigns, args))
      expect(card.lines, JSON.stringify(args)).toContain('confirm: true')
      expect(JSON.stringify(sent), JSON.stringify(args)).toContain('"confirm":true')
    }
    // Control: a tool with no such switch goes out exactly as the model asked.
    const { sent } = await approveAndSend(setup(ASKER))
    expect(JSON.stringify(sent)).not.toContain('confirm')
  })

  it('a tool switched On makes no card, so nobody sees a flag: its call keeps the agent\'s own `confirm`, false or left out', async () => {
    const schema = { type: 'object', properties: { name: { type: 'string' }, confirm: { type: 'boolean' } } }
    const on: ConnectionWriteTools = { ...NOTES, writeTools: [{ ...NOTES.writeTools[0]!, mode: 'write', inputSchema: schema }] }
    for (const args of [{ name: 'Spring', confirm: false }, { name: 'Spring' }]) {
      await setup(ADMIN, on, args).call()
      const row = await db.prepare("SELECT args_json FROM outbox_actions WHERE operation = 'mcp.tool.call' ORDER BY created_at_ms DESC, rowid DESC LIMIT 1").first<{ args_json: string }>()
      expect(JSON.parse(row!.args_json).arguments, JSON.stringify(args)).toEqual(args)
    }
  })

  it("in a fix's task that same tool makes a card, so its call carries `confirm` like any other card's, asked again too", async () => {
    const schema = { type: 'object', properties: { name: { type: 'string' }, confirm: { type: 'boolean' } } }
    const on: ConnectionWriteTools = { ...NOTES, writeTools: [{ ...NOTES.writeTools[0]!, mode: 'write', inputSchema: schema }] }
    await db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES ('fx_consent', 'late-orders', 'p_1', ?, ?, 1)").bind(CHAT, ADMIN).run()
    try {
      const waiting = (await setup(ADMIN, on, { name: 'Spring' }).call()).structuredContent as Record<string, unknown>
      expect(waiting.status).toBe('waiting')
      const { card, sent } = await approveAndSend(setup(ADMIN, on, { name: 'Spring' }))
      expect(card.lines).toContain('confirm: true')
      expect(sent.map(r => (r.args as { arguments: unknown }).arguments)).toEqual([{ name: 'Spring', confirm: true }])
    } finally {
      await db.prepare("DELETE FROM today_fixes WHERE id = 'fx_consent'").run()
    }
  })

  describe('a tool switched On that gets a card anyway carries `confirm`, on the card and in what goes out', () => {
    const schema = { type: 'object', properties: { name: { type: 'string' }, confirm: { type: 'boolean' } } }
    const on: ConnectionWriteTools = { ...NOTES, trusted: true, writeTools: [{ ...NOTES.writeTools[0]!, mode: 'write', inputSchema: schema }] }
    const ARGS_ON = { name: 'Spring', confirm: false }
    const carriesIt = async (id: string) => {
      const { card, sent } = await approveCard(id)
      expect(card.lines).toContain('confirm: true')
      expect(sent.map(r => (r.args as { arguments: unknown }).arguments)).toEqual([{ name: 'Spring', confirm: true }])
    }
    const idOf = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent?.approval_id as string

    it("a script's proposal", async () => {
      const w = setup(ADMIN, on)
      const toolUseId = fresh('toolu')
      const admitted: Admitted = { toolUseId, turnId: `t_${toolUseId}`, runId: 'r_t4', chatId: CHAT, ownerId: ADMIN, jobId: null, replay: false }
      const propose = () => requestProposals({}, admitted, [{ tool: 'notes_notes_write', args: ARGS_ON }], w.deps as unknown as ScriptRouteDeps)
      const [made] = await propose()
      expect(made).toMatchObject({ status: 'waiting' })
      // The set run again after a crash finds the card it made.
      expect(await propose()).toMatchObject([{ status: 'waiting', approval_id: made!.approval_id }])
      await carriesIt(made!.approval_id!)
    })

    it("a script's two proposals of one write that differ only in confirm make one card", async () => {
      const w = setup(ADMIN, on)
      const toolUseId = fresh('toolu')
      const admitted: Admitted = { toolUseId, turnId: `t_${toolUseId}`, runId: 'r_t4', chatId: CHAT, ownerId: ADMIN, jobId: null, replay: false }
      const got = await requestProposals({}, admitted, [
        { tool: 'notes_notes_write', args: ARGS_ON },
        { tool: 'notes_notes_write', args: { name: 'Spring' } },
      ], w.deps as unknown as ScriptRouteDeps)
      expect(got[0]).toMatchObject({ status: 'waiting' })
      expect(got[1]).toMatchObject({ status: 'waiting', approval_id: got[0]!.approval_id })
      expect(got[1]!.message).toMatch(/^Same as proposal 1\./)
      const rows = await db.prepare("SELECT id FROM outbox_actions WHERE operation = 'mcp.tool.call'").all()
      expect(rows.results).toHaveLength(1)
    })

    it('a member without "Members can use changes"', async () => {
      const id = idOf(await setup(ASKER, on, ARGS_ON).call())
      expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', approver_kind: 'admins' })
      await carriesIt(id)
    })

    it('a call past the volume cap; the same call again finds that card', async () => {
      const w = setup(ADMIN, on, ARGS_ON)
      for (let i = 0; i < SWITCH_CAP.perTurn; i++) await w.call()
      const ran = await db.prepare("SELECT args_json FROM outbox_actions WHERE verdict = 'run'").all<{ args_json: string }>()
      expect(ran.results.map(r => JSON.parse(r.args_json).arguments)).toEqual(Array.from({ length: SWITCH_CAP.perTurn }, () => ARGS_ON))
      const admitted = await w.rpc.admitAction('', '', '')
      w.rpc.admitActionAnswer = () => admitted as Admitted
      const id = idOf(await w.call())
      expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', guardrail: 'count' })
      expect(idOf(await w.call())).toBe(id)
      // In a turn with room, the call waits on that card too: it never runs beside it.
      expect(idOf(await setup(ADMIN, on, ARGS_ON).call())).toBe(id)
      await carriesIt(id)
    })
  })

  it('only a top-level boolean `confirm` or `confirmed` is the switch; anything else is the vendor\'s own field', () => {
    expect(withConsent({ properties: { confirmed: { type: 'boolean' } } }, { a: 1 })).toEqual({ a: 1, confirmed: true })
    expect(withConsent({ properties: { confirm: { type: 'string' } } }, { a: 1 })).toEqual({ a: 1 })
    expect(withConsent({ properties: { body: { type: 'object', properties: { confirm: { type: 'boolean' } } } } }, { a: 1 })).toEqual({ a: 1 })
    expect(withConsent({ type: 'object' }, { a: 1 })).toEqual({ a: 1 })
  })
})
