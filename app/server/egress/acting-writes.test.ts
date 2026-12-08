// Whose personal connections a write may reach, on the real D1 with a fake BrandAgent (its `writeTools` is the hub's
// `listWriteTools` answer). Ways it can fail, written down first:
//  1. the hub is asked for the write tools as anyone but the run's own person (routines/acting.ts): the routine principal,
//     an id the request names, or a person for a routine whose instruction someone else wrote;
//  2. an approved write goes out as its approver, or as no one, so the hub can't check a personal connection's owner.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import type { Admitted } from '../do/brand-agent/invocations.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { openOutbox } from '../outbox/store.ts'
import { ADMIN, ASKER, HUB_FACTS, copiedConnection, fresh, rowOf, sendNow, world } from '../outbox/test-support.ts'
import { callAction, handleActions } from './actions.ts'
import type { ActionsRouteDeps } from './actions.ts'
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
  turnId, runId: 'r_t4', chatId: CHAT, memberId, sessionId: '00000000-0000-4000-8000-0000000000e4', model: 'claude-sonnet-5-5',
  sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000,
})

function setup(ownerId: string) {
  const turnId = `t_t4_${fresh('t')}`
  const rpc = new FakeBrandAgentRpc()
  rpc.admitActionAnswer = (): Admitted => ({ toolUseId: fresh('toolu'), turnId, runId: 'r_t4', chatId: CHAT, ownerId, jobId: null, replay: false })
  rpc.askWaitAnswer = { wait: false, why: 'busy' }
  rpc.askTurnLiveAnswer = true
  rpc.hubAccountsAnswer = [...HUB_FACTS]
  rpc.writeToolsAnswer = [NOTES]
  const deps: ActionsRouteDeps = { db, rpc, now: () => T0, requestId: () => fresh('req'), log: () => {}, sleep: async () => {}, argGuard: taintStore(db, 'acting-writes-test-hash-key-0123', () => T0) }
  const list = () => handleActions(new Request('https://egress.invalid/actions/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }), grantOf(turnId, ownerId), deps)
  const asked = () => rpc.calls.filter(c => c.method === 'writeTools').map(c => c.args[0])
  return { rpc, list, asked, call: () => callAction(grantOf(turnId, ownerId), 'notes_notes_write', ARGS, deps) }
}

beforeEach(async () => {
  await world(db)
  await copiedConnection(db, 'mcp:notes')
})

describe('whose write tools the hub is asked for (failure 1)', () => {
  it('a chat lists and calls as its owner; a routine run with no team routine behind it as no one', async () => {
    const chat = setup(ASKER)
    await chat.list()
    await chat.call()
    expect(chat.asked()).toEqual([ASKER, ASKER])
    const routine = setup('m_system')
    await routine.list()
    await routine.call()
    expect(routine.asked()).toEqual([null, null])
  })
})

describe('the write goes out as its asker (failure 2)', () => {
  it('approved by an Admin, sent with the asker as the acting member, never the approver', async () => {
    const w = setup(ASKER)
    const id = ((await w.call()).structuredContent as Record<string, unknown>).approval_id as string
    const port = openOutbox({ db, requestId: fresh('a'), now: () => T0 + 1, schedule: async () => {} })
    expect(await port.answer({ memberId: ADMIN, role: 'admin' }, id, { choice: 'approve', ifRev: (await rowOf(db, id))!.rev })).toMatchObject({ action: { state: 'approved' } })
    const hub = await sendNow(db, id, T0 + 20_000)
    expect(hub.calls.map(c => c.req.actingMemberId)).toEqual([ASKER])
  })
})
