// A connected tool that answers with an error of its own (MCP `isError` with text): the call went out and its answer reaches
// the agent marked as an error (mcp-writes.test.ts), and every span on the way says it didn't succeed, under the name the
// egress.hub span gives it (`upstream_rejected`, an error status). The control, an answer that is no error, keeps each
// span's own outcome with no error status. One switched-On write runs through all three spans: egress.action around the
// call, approval.wait around the turn's wait, outbox.send around the send the wait lets out.
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import type { Admitted } from '../do/brand-agent/invocations.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { ADMIN, HUB_FACTS, copiedConnection, fresh, sendNow, world } from '../outbox/test-support.ts'
import { recordSpans, stopRecordingSpans } from '../testing/trace.ts'
import { handleActions } from './actions.ts'
import type { ActionsRouteDeps } from './actions.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const CHAT = 'c_te_chat'
/** Notes desk with its one write tool switched On, so the call goes out on the switch while the turn waits. */
const ON_TOOL: ConnectionWriteTools = {
  accountId: 'mcp:notes', label: 'Notes desk', generation: 7, policyRev: 3, paused: false, live: true, trusted: true,
  writeTools: [{ name: 'notes_write', mode: 'write', hubName: 'notes_notes_write', defHash: 'b'.repeat(64), description: 'Add a note.', inputSchema: { type: 'object' } }],
}

const grantOf = (turnId: string): RunGrant => ({
  turnId, runId: 'r_te', chatId: CHAT, memberId: ADMIN, sessionId: '00000000-0000-4000-8000-0000000000e3', model: 'claude-sonnet-5-5',
  sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000,
})

/** An Admin's chat turn posts the write; each poll's sleep sends the switch row with the tool's answer. */
async function postWrite(answer: { result: string; isError?: true }) {
  const turnId = `t_te_${fresh('t')}`
  const rpc = new FakeBrandAgentRpc()
  rpc.admitActionAnswer = (): Admitted => ({ toolUseId: fresh('toolu'), turnId, runId: 'r_te', chatId: CHAT, ownerId: ADMIN, jobId: null, replay: false })
  rpc.askWaitAnswer = { wait: true, untilMs: T0 + 300_000 }
  rpc.askTurnLiveAnswer = true
  rpc.hubAccountsAnswer = [...HUB_FACTS]
  rpc.writeToolsAnswer = [ON_TOOL]
  const deps: ActionsRouteDeps = {
    db, rpc, now: () => T0, requestId: () => fresh('req'), log: () => {},
    sleep: async () => {
      const row = await db.prepare("SELECT id FROM outbox_actions WHERE state = 'approved' AND approved_by = 'switch'").first<string>('id')
      if (row) await sendNow(db, row, T0 + 20_000, answer)
    },
  }
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'notes_notes_write', arguments: { folder: 'ops', text: 'Restock done' } } })
  const res = await handleActions(new Request('https://egress.invalid/actions/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }), grantOf(turnId), deps)
  return ((await res.json()) as { result: { structuredContent: Record<string, unknown> } }).result
}

beforeEach(async () => {
  await world(db)
  await copiedConnection(db, 'mcp:notes')
})
afterEach(stopRecordingSpans)

describe("a connected tool's own error is an error on every span on the way", () => {
  it('egress.action, approval.wait and outbox.send: upstream_rejected, an error; the agent still reads it as sent', async () => {
    const rec = recordSpans()
    const result = await postWrite({ result: 'Folder is locked.', isError: true })
    // The agent's outcome is the milestone's: sent, the tool's text framed and marked as its error.
    expect(result.structuredContent).toMatchObject({ status: 'sent', result: { content: ['Folder is locked.'], error: true } })
    for (const name of ['egress.action', 'approval.wait', 'outbox.send']) {
      const sp = rec.one(name)
      expect([name, sp.attrs['inhouse.outcome'], sp.statuses]).toEqual([name, 'upstream_rejected', [{ code: 'error', message: 'upstream_rejected' }]])
    }
  })

  it('the control: an answer that is no error keeps each span sent, with no error status', async () => {
    const rec = recordSpans()
    const result = await postWrite({ result: 'Saved note #42.' })
    expect(result.structuredContent).toMatchObject({ status: 'sent', result: { content: ['Saved note #42.'] } })
    expect(result.structuredContent.result).not.toHaveProperty('error')
    for (const name of ['egress.action', 'approval.wait', 'outbox.send']) {
      const sp = rec.one(name)
      expect([name, sp.attrs['inhouse.outcome'], sp.statuses]).toEqual([name, 'sent', []])
    }
  })
})
