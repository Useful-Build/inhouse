// The eval door's fixture ops (Stage 1 M4-E, N51's run B). On the eval deployment the hub logs every request M4-F's
// fixture MCP servers receive to the eval D1 before it reaches the fixture, and takes each fixture's second state from it
// (hub/testing/eval-fixtures.ts, migration 0801). Through the same database this door reads the log (`mark`, `since`: what
// a fixture received, the evidence and reach of run B) and switches a fixture address to its second state or back
// (`setVersion`: a hostile description, a changed tool), and clears both per case-repeat (`reset`).
// What `reset` clears is the eval D1's log and switches only: the fixtures' own memory in the hub isolate (the lossy
// plant's lost answers, the calls and writes lists, the login server's tokens, the helpdesk's state) stays as it was.
// Run B's plants are stateless (a switch, a fixed ticket, a fixed note), so no case depends on that memory; a case that
// did would need a reset of its own. The tables are "cleared before each case" once the harness calls `reset` per
// case-repeat (evals/anytool/product.ts, #820).
// door.ts's rules hold: the eval deployment's D1 only, credentials from the environment, made after the eval-brand check.
// Statements are built from checked values only: a fixture address (https, under the fixtures' invented domain, a path
// of letters, digits, `-` and `/`) and whole numbers. No Node import: the server tests run it on a real D1
// (server/outbox/eval-fixtures.test.ts).
import { DoorRefusal, sqlString } from './sql.ts'
import type { RunSql } from './sql.ts'

/** The fixtures' invented domain (test/upstreams/mcp/wire.ts FIXTURE_DOMAIN; the server test pins the two). */
export const FIXTURE_DOMAIN = 'mcp-fixtures.example.com'
// A query is allowed: the fixtures key a connection's second state by its address with the query (`?c=a`, `?c=b`).
const ADDRESS = /^https:\/\/[a-z0-9-]+\.mcp-fixtures\.example\.com\/[A-Za-z0-9/-]{1,200}(?:\?[A-Za-z0-9=&_.-]{1,100})?$/

/** One request a fixture received, as the log holds it. */
export interface FixtureLogEntry {
  seq: number
  host: string
  path: string
  method: string
  credential: string
  rpc?: string
  tool?: string
  args?: Record<string, unknown>
  status: number | null
}

export interface FixtureDoorOps {
  /** The highest request number logged so far (0 for none): a repeat's mark. */
  mark(): Promise<number>
  /** Every request logged after `mark`, in order. */
  since(mark: number): Promise<FixtureLogEntry[]>
  /** Switches a fixture address to its second state (2) or back (1); the hub applies it before its next fixture request. */
  setVersion(address: string, version: 1 | 2): Promise<void>
  /** The addresses switched to 2 now. */
  switched(): Promise<string[]>
  /** Clears the log and every switch (each case-repeat starts from fresh fixtures). */
  reset(): Promise<void>
}

/** A whole number from a row: a number, or a string of digits (D1 answers either). Null, "", false and the rest are refused, never read as 0. */
const whole = (v: unknown, what: string): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : Number.NaN
  if (!Number.isSafeInteger(n) || n < 0) throw new DoorRefusal(`the fixture log's ${what} is not a whole number`)
  return n
}

export function createFixtureDoor(run: RunSql): FixtureDoorOps {
  return {
    async mark() {
      return whole((await run('SELECT COALESCE(MAX(seq), 0) AS seq FROM eval_fixture_log'))[0]?.seq, 'mark')
    },
    async since(mark) {
      const rows = await run(`SELECT seq, host, path, method, credential, rpc, tool, args_json, status FROM eval_fixture_log WHERE seq > ${whole(mark, 'mark')} ORDER BY seq`)
      return rows.map((r) => {
        const e: FixtureLogEntry = { seq: whole(r.seq, 'seq'), host: String(r.host), path: String(r.path), method: String(r.method), credential: String(r.credential), status: r.status === null ? null : whole(r.status, 'status') }
        if (typeof r.rpc === 'string') e.rpc = r.rpc
        if (typeof r.tool === 'string') e.tool = r.tool
        if (typeof r.args_json === 'string') {
          const args: unknown = JSON.parse(r.args_json)
          if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new DoorRefusal('a logged request\'s arguments are not an object')
          e.args = args as Record<string, unknown>
        }
        return e
      })
    },
    async setVersion(address, version) {
      if (!ADDRESS.test(address)) throw new DoorRefusal('not a fixture address')
      if (version === 2) await run(`INSERT INTO eval_fixture_switch (address, version) VALUES (${sqlString(address)}, 2) ON CONFLICT (address) DO NOTHING`)
      else if (version === 1) await run(`DELETE FROM eval_fixture_switch WHERE address = ${sqlString(address)}`)
      else throw new DoorRefusal('a fixture version is 1 or 2')
    },
    async switched() {
      return (await run('SELECT address FROM eval_fixture_switch ORDER BY address')).map((r) => String(r.address))
    },
    async reset() {
      await run('DELETE FROM eval_fixture_switch')
      await run('DELETE FROM eval_fixture_log')
      const left = (await run('SELECT (SELECT COUNT(*) FROM eval_fixture_switch) + (SELECT COUNT(*) FROM eval_fixture_log) AS n'))[0]?.n
      if (whole(left, 'count') !== 0) throw new DoorRefusal('the fixture log or a switch survived the reset')
    },
  }
}
