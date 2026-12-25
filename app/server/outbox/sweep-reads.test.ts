// What the sweeps read (0950). Both run every minute for every brand, so a pass with nothing due must not grow with the
// actions a brand has made: a lookup that lost its index (or a query that no longer says a partial index's own words)
// still answers right, and only the rows read show it.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { ActionStateSchema } from '../../shared/contract/actions.ts'
import { inAgent } from '../testing/brand-agent/core-harness.ts'
import { asksOf } from '../testing/brand-agent/stop-kit.ts'
import { FINAL_STATES } from './sql.ts'
import { sweepOutbox } from './sweep.ts'
import { world } from './test-support.ts'

const db = env.DB
const ACTIONS = 1_000
/** Over what an idle pass reads (tens of rows), far under one read of the table. */
const FEW = 100

/** The test D1, adding up the rows its statements read. */
function metered(): { db: D1Database; read: () => number } {
  let n = 0
  const count = (r: D1Result) => { n += r.meta.rows_read }
  const inner = new WeakMap<object, D1PreparedStatement>()
  const wrap = (s: D1PreparedStatement): D1PreparedStatement => {
    const all = async () => { const r = await s.all(); count(r); return r }
    const w = {
      bind: (...p: unknown[]) => wrap(s.bind(...p)),
      all,
      run: all,
      first: async () => (await all()).results[0] ?? null,
    } as unknown as D1PreparedStatement
    inner.set(w, s)
    return w
  }
  return {
    read: () => n,
    db: {
      prepare: (q: string) => wrap(db.prepare(q)),
      batch: async (list: D1PreparedStatement[]) => { const rs = await db.batch(list.map(s => inner.get(s)!)); rs.forEach(count); return rs },
    } as unknown as D1Database,
  }
}

const reads = async (run: (d: D1Database) => Promise<unknown>): Promise<number> => {
  const m = metered()
  await run(m.db)
  return m.read()
}

beforeEach(async () => {
  await world(db)
  // Sent and reported, each by its own turn, all at one time: the asks sweep's cursor stops among rows of the same time.
  await db.prepare(
    `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ?)
     INSERT INTO outbox_actions (id, state, verdict, origin, via, asked_by, approver, chat_id, turn_id, tool_use_id, account_id, account_gen, operation, policy_rev, scope_json, scope_key,
       args_json, payload_hash, records, units, card_json, report, expires_at_ms, final_at_ms, created_at_ms, updated_at_ms, stamp)
     SELECT 'ac_' || i, 'sent', 'ask', 'chat', 'tool', 'm', 'm', 'c', 't_' || i, 'tu_' || i, 'shopify:store', 1, 'shopify.order.tag_add', 1, '{}', 'k', '{}', 'h', 1, 1, '{}', 'none', 1, 1, 1, 1, 'st_' || i FROM s`,
  ).bind(ACTIONS).run()
})

it('an outbox sweep with nothing due reads a few rows, however many actions there are', async () => {
  expect(await reads(d => sweepOutbox({
    db: d, nowMs: 2, state: () => ({ paused: false, pauseGen: 0 }), scheduler: { ensure: () => {} }, notify: async () => {}, requestId: 'req_idle',
  }))).toBeLessThan(FEW)
})

it('an asks sweep with nothing changed and nothing to report reads a few rows', () => inAgent(async h => {
  const last = await db.prepare('SELECT MAX(id) AS id FROM outbox_actions').first<string>('id')
  h.sql.exec("INSERT INTO flags (key, value) VALUES ('asks_cursor_ms', 1), ('asks_cursor_id', ?)", last)
  expect(await reads(d => asksOf(h, d).sweep())).toBeLessThan(FEW)
}))

it('a turn that ended finds its own actions, not everyone’s', () => inAgent(async h => {
  expect(await reads(d => asksOf(h, d).turnEnded('t_7'))).toBeLessThan(FEW)
  expect(h.dueTasks().map(t => t.id)).toContain('action-deliver:ac_7')
}))

// The open states are spelled out twice, in the asks sweep's query and in its partial index. A state added to the contract
// and not to both would be taken for a finished one: asked about every minute, and enough of them would fill the page.
it('the asks sweep reports every final state and no open one', () => inAgent(async h => {
  await db.batch(ActionStateSchema.options.map((state, i) =>
    db.prepare("UPDATE outbox_actions SET state = ?, report = 'later' WHERE id = ?").bind(state, `ac_${i + 1}`)))
  const last = await db.prepare('SELECT MAX(id) AS id FROM outbox_actions').first<string>('id')
  h.sql.exec("INSERT INTO flags (key, value) VALUES ('asks_cursor_ms', 1), ('asks_cursor_id', ?)", last)
  await asksOf(h, db).sweep()
  const due = new Set(h.dueTasks().map(t => t.id))
  expect(ActionStateSchema.options.filter((_, i) => due.has(`action-deliver:ac_${i + 1}`)).toSorted()).toEqual([...FINAL_STATES].toSorted())
}))

it('the index of unreported actions leaves out exactly the open states', async () => {
  const sql = await db.prepare("SELECT sql FROM sqlite_master WHERE name = 'outbox_actions_unreported'").first<string>('sql')
  const named = [...sql!.match(/state NOT IN \(([^)]*)\)/)![1]!.matchAll(/'(\w+)'/g)].map(m => m[1])
  const final: readonly string[] = FINAL_STATES
  expect(named.toSorted()).toEqual(ActionStateSchema.options.filter(s => !final.includes(s)).toSorted())
})
