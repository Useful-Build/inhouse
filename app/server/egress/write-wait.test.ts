// When the waiting turn reads its write's row: soon and often enough that a quick write is told at once, never so often
// that a slow one, or a person thinking, costs steady reads. On a clock only the wait moves.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import type { Admitted } from '../do/brand-agent/invocations.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { ADMIN, HUB_FACTS, copiedConnection, fresh, sendNow, world } from '../outbox/test-support.ts'
import { callAction, type ActionsRouteDeps } from './actions.ts'
import { taintStore } from './taint.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const CHAT = 'c_ww_chat'
const notes = (mode: 'write' | 'ask'): ConnectionWriteTools => ({
  accountId: 'mcp:notes', label: 'Notes desk', generation: 7, policyRev: 3, paused: false, live: true, trusted: true,
  writeTools: [{ name: 'notes_write', mode, hubName: 'notes_notes_write', defHash: 'b'.repeat(64), description: 'Add a note.', inputSchema: { type: 'object' } }],
})

beforeEach(async () => {
  await world(db)
  await copiedConnection(db, 'mcp:notes')
})

/**
 * An On write whose tool answers `toolMs` after the wait begins (never, when null), on a clock only the wait moves: how
 * late the agent was told, how often the card was read, and the pauses. `onSleep` may change the row at a moment.
 */
async function timedWait(toolMs: number | null, mode: 'write' | 'ask' = 'write', onSleep: (at: number) => Promise<void> = async () => {}) {
  const turnId = `t_ww_${fresh('t')}`
  const rpc = new FakeBrandAgentRpc()
  rpc.admitActionAnswer = (): Admitted => ({ toolUseId: fresh('toolu'), turnId, runId: 'r_ww', chatId: CHAT, ownerId: ADMIN, jobId: null, replay: false })
  rpc.askWaitAnswer = { wait: true, untilMs: T0 + 300_000 }
  rpc.askTurnLiveAnswer = true
  rpc.hubAccountsAnswer = [...HUB_FACTS]
  rpc.writeToolsAnswer = [notes(mode)]
  let now = T0
  let sent = false
  let reads = 0
  const pauses: number[] = []
  const deps: ActionsRouteDeps = {
    rpc, now: () => now, requestId: () => fresh('req'), log: () => {}, argGuard: taintStore(db, 'write-wait-test-hash-key-0123456', () => T0),
    db: new Proxy(db, {
      get: (t, k) => k === 'prepare'
        ? (q: string) => { if (q.includes('AS card_state')) reads++; return t.prepare(q) }
        : (...a: unknown[]) => (t[k as keyof D1Database] as (...x: unknown[]) => unknown).apply(t, a),
    }),
    sleep: async ms => {
      pauses.push(ms)
      now += ms
      await onSleep(now - T0)
      if (toolMs === null || sent || now < T0 + toolMs) return
      sent = true
      await sendNow(db, (await db.prepare("SELECT id FROM outbox_actions WHERE state = 'approved'").first<string>('id'))!, now)
    },
  }
  const grant: RunGrant = {
    turnId, runId: 'r_ww', chatId: CHAT, memberId: ADMIN, sessionId: '00000000-0000-4000-8000-0000000000e2', model: 'claude-sonnet-5-6',
    sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000,
  }
  const r = await callAction(grant, 'notes_notes_write', { text: fresh('t') }, deps)
  const { status } = r.structuredContent as { status?: string }
  return { status, late: now - T0 - (toolMs ?? 0), reads, pauses }
}

it('a quick On write is told within moments of going out, and a slow one within a fifth of the time it took', async () => {
  for (const toolMs of [50, 100, 300, 800, 2_100, 5_000]) {
    const r = await timedWait(toolMs)
    expect(r.status).toBe('sent')
    expect(r.late, `a tool of ${toolMs} ms`).toBeLessThanOrEqual(Math.max(100, toolMs / 5))
  }
})

it('a wait reads the card at most 20 times more than once every 2 s, and no more than that while a person decides', async () => {
  for (const toolMs of [1_000, 5_000, 30_000, 90_000]) {
    expect((await timedWait(toolMs)).reads, `a tool of ${toolMs} ms`).toBeLessThanOrEqual(1 + Math.ceil(toolMs / 2_000) + 20)
  }
  const card = await timedWait(null, 'ask')
  expect([card.status, card.reads, new Set(card.pauses)]).toEqual(['waiting', 61, new Set([2_000])])
})

it('a write sent back to a person mid-wait is read every 2 s again', async () => {
  const r = await timedWait(null, 'write', async at => {
    if (at === 100) await db.prepare("UPDATE outbox_actions SET state = 'waiting' WHERE state = 'approved'").run()
  })
  expect([r.status, r.pauses[0], new Set(r.pauses.slice(1, -1))]).toEqual(['waiting', 100, new Set([2_000])])
  // The last pause ends on the deadline, never past it.
  expect(r.late).toBe(120_000)
})
