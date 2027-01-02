// The store check's end holds a `complete` result to what the turn read, store area by store area, over the migrated test
// D1. Ways it could fail:
//  1. an area the turn never read, or whose every read failed, passes as read: its earlier card leaves Today as if cleared;
//  2. a run that read every area is called incomplete, so its cards never clear;
//  3. a read the turn skipped rings the Admins, or one that failed rings no one.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import { routineEnd } from '../routines/end.ts'
import { endTaskId } from '../routines/keys.ts'
import { FakeScheduler } from '../routines/test-kit.ts'
import { todayStore } from './store.ts'
import { SHOPIFY, STORE_READS, addSlot, storeCalls } from './test-kit.ts'

const db = env.DB
const at = (iso: string) => Date.parse(iso)
const NOW = at('2026-06-01T15:00:00Z')
const RETURNS = { key: 'open-returns', sev: '#b97a14', area: 'Returns', title: 'Returns are stuck', sub: 'sub', cost: null, costNote: '', next: 'Open them', found: [['Returns', '4']], sources: [{ n: '#1042', text: 'x' }], since: null }

/** The end of a check whose turn made these reads and found `items`, with the reads the BrandAgent says never answered. */
async function check(claimed: number, items: unknown[], reads: readonly string[] = STORE_READS, failed: readonly string[] = []) {
  const s = await addSlot({ claimed, kind: 'manual' })
  await db.prepare('DELETE FROM tool_calls WHERE turn_id = ?').bind(s.turnId).run()
  await storeCalls(s.turnId, 'c', reads)
  const payload: TurnEndPayload = { turnId: s.turnId, runId: s.runId, chatId: 'c', outcome: 'done', failure: null, structuredOutput: { coverage: 'complete', gaps: [], items, leads: [] } }
  const connections = { listConnections: async () => ({ ok: true, value: [] }), listAccounts: async () => ({ ok: true, value: [] }) }
  const agent = { failedTools: async (turnId: string) => (turnId === s.turnId ? failed.map(f => `mcp__apps__${f}`) : []), busyChats: async () => [] }
  const nowMs = claimed + 180_000
  await routineEnd({ id: endTaskId(s.key), kind: 'routine-end', gen: 1, dueAtMs: nowMs, payload, attempts: 0 }, {
    nowMs, env: { DB: db, HUB: SHOPIFY, HUB_CONNECT: connections, BRAND_AGENT: { getByName: () => agent } } as unknown as Env, scheduler: new FakeScheduler(), agent: { changed: () => {}, flushTurn: async () => true },
  })
  return db.prepare('SELECT failure, result_text FROM routine_slots WHERE slot_key = ?').bind(s.key).first<{ failure: string | null; result_text: string }>()
}
const titles = async () => (await todayStore({ db }).read(NOW)).items.map(i => i.title)
const adminsTold = async () => (await db.prepare("SELECT COUNT(*) AS n FROM notices WHERE template = 'routine_failed' AND audience = 'admins'").first<number>('n'))!

beforeEach(async () => {
  await db.batch(['today_aside', 'today_items', 'tool_calls', 'routine_slots', 'activity_lines', 'notice_reads', 'notices'].map(t => db.prepare(`DELETE FROM ${t}`)))
})

describe('a complete result, held to the store areas the turn read', () => {
  for (const [name, reads, failed, told] of [
    ['never read', ['orders_search', 'products_search', 'inventory_levels_get', 'refunds_search'], [], 0],
    ['read with every call failing', STORE_READS, ['returns_search'], 1],
  ] as const) {
    it(`one area ${name}: it is a gap, and its earlier card stays`, async () => {
      expect((await check(at('2026-06-01T10:00:00Z'), [RETURNS]))?.failure).toBeNull()
      expect(await check(at('2026-06-01T12:00:00Z'), [], reads, failed)).toEqual({ failure: 'incomplete', result_text: "found 0 things; couldn't read returns" })
      expect(await titles()).toContain('Returns are stuck')
      // A read the turn skipped is the model's slip and rings no one; a failing one may be an Admin's to fix.
      expect(await adminsTold()).toBe(told)
    })
  }

  it('every area answered: the run is complete, and the card it no longer finds goes', async () => {
    await check(at('2026-06-01T10:00:00Z'), [RETURNS])
    expect((await check(at('2026-06-01T12:00:00Z'), []))?.failure).toBeNull()
    expect(await titles()).toEqual([])
  })
})
