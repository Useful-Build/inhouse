// A deleted routine's run that is still going, or carries on later, on the real D1 and outbox. A way it can fail: a write
// to a tool set to On goes out on the creator's say though the routine is gone, or stays refused once it is brought back.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import type { Admitted } from '../do/brand-agent/invocations.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { ADMIN, HUB_FACTS, copiedConnection, fresh, world } from '../outbox/test-support.ts'
import { callAction, type ActionsRouteDeps } from './actions.ts'
import { taintStore } from './taint.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const CHAT = 'rc_deleted_routine_chat'

/** The run writes to a connected tool whose switch is On. */
async function write() {
  const turnId = `t_${fresh('t')}`
  const rpc = new FakeBrandAgentRpc()
  rpc.admitActionAnswer = (): Admitted => ({ toolUseId: fresh('toolu'), turnId, runId: 'r_deleted', chatId: CHAT, ownerId: 'm_system', jobId: null, replay: false })
  rpc.askWaitAnswer = { wait: false, why: 'busy' }
  rpc.askTurnLiveAnswer = true
  rpc.hubAccountsAnswer = [...HUB_FACTS]
  rpc.writeToolsAnswer = [{
    accountId: 'mcp:notes', label: 'Notes desk', generation: 7, policyRev: 3, paused: false, live: true, trusted: true,
    writeTools: [{ name: 'notes_write', mode: 'write', hubName: 'notes_notes_write', defHash: 'b'.repeat(64), description: 'Add a note.', inputSchema: { type: 'object' } }],
  }]
  const deps: ActionsRouteDeps = {
    db, rpc, now: () => T0, requestId: () => fresh('req'), log: () => {}, sleep: async () => {}, argGuard: taintStore(db, 'deleted-routine-test-hash-key-01', () => T0),
  }
  const grant: RunGrant = {
    turnId, runId: 'r_deleted', chatId: CHAT, memberId: 'm_system', sessionId: '00000000-0000-4000-8000-0000000000e3', model: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000,
  }
  return callAction(grant, 'notes_notes_write', { folder: 'ops', text: 'Restock done' }, deps)
}

beforeEach(async () => {
  await world(db)
  await copiedConnection(db, 'mcp:notes')
})

it("a deleted routine's run writes nothing to a tool that is On; brought back, it may again", async () => {
  const rid = `routine-${fresh('r')}`
  await db.batch([
    db.prepare(`INSERT INTO routines (id, origin, name, instruction, days_mask, hour, minute, missed, need, creator_id, checked_until_ms, created_at_ms, updated_at_ms, deleted_at_ms)
      VALUES (?, 'team', 'Note the restocks', 'Note each restock.', 127, 9, 0, 'skip', 0, ?, 0, 0, 0, ?)`).bind(rid, ADMIN, T0 - 1),
    db.prepare(`INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms)
      VALUES (?, ?, 'scheduled', '2026-11-26', '09:00', 'UTC', 0, 0, 'started', ?, ?, 'p', '{}', 1, ?, 0)`).bind(`${rid}|2026-11-26|09:00`, rid, CHAT, `key-${fresh('k')}`, ADMIN),
  ])
  const rows = async () => (await db.prepare("SELECT origin, asked_by, approved_by FROM outbox_actions WHERE operation = 'mcp.tool.call'").all()).results
  expect(await write()).toMatchObject({ isError: true, structuredContent: { error: 'no_one_to_ask' } })
  expect(await rows()).toEqual([])
  await db.prepare('UPDATE routines SET deleted_at_ms = NULL WHERE id = ?').bind(rid).run()
  await write()
  expect(await rows()).toEqual([{ origin: 'routine', asked_by: ADMIN, approved_by: 'switch' }])
})
