// Route 70's pause line: the newest `tools.pause` line per connector, read through its index (0955). Ways it can fail: a
// read that grows with the audit log, a resume still reading as paused, or an older pause winning over a newer one.
import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import { connectorAccountStore } from './connector-accounts.ts'
import { openStores } from './stores.ts'
import { person } from './test-support.ts'

const db = env.DB
const T = 1_800_000_000_000
let adminId = ''
beforeAll(async () => {
  const k = Math.random().toString(36).slice(2, 8)
  adminId = await person(openStores(env), { email: `ca-${k}@example.test`, subject: `ca-${k}`, role: 'admin' })
})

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

it('reads only the pause lines, however many other audit lines there are, and a resume leaves the account out', async () => {
  const k = Math.random().toString(36).slice(2, 8)
  const [resumed, paused] = [`mcp:resumed${k}`, `mcp:paused${k}`]
  await db.prepare(
    `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 600)
     INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)
     SELECT ?, ?, 'setting.changed', 'setting', 'k' || x, '{}', 'bulk-' || ? || '-' || x FROM c`,
  ).bind(T - 10_000, adminId, k).run()
  const line = (target: string, isPaused: boolean, at: number) => db.prepare(
    'INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).bind(at, adminId, 'tools.pause', 'connector', target, JSON.stringify({ accountId: target, paused: isPaused }), `r-${k}-${target}-${at}`)
  await db.batch([
    line(resumed, true, T + 1),
    line(resumed, false, T + 2),
    line(paused, false, T + 3),
    line(paused, true, T + 4),
  ])
  const m = metered()
  expect(await connectorAccountStore({ db: m.db }).lastPauses()).toEqual({ [paused]: { by: adminId, atMs: T + 4 } })
  expect(m.read()).toBeLessThan(50)
})
