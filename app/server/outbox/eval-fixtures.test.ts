// The eval deployment's fixture log and switches on real D1 (Stage 1 M4-E, N51's run B). In the eval deployment the hub
// and the harness share one database: the eval door (evals/targets/fixture-door.ts) switches a fixture address and reads
// the log through plain SQL, as `wrangler d1 execute` would, and the hub's seam (hub/testing/eval-fixtures.ts; its wiring
// on workerd is hub/testing/eval-fixtures.eval.workers.test.ts's) applies the switch and logs each fixture request.
// Ways it can fail, written down first:
//  1. run B's preflight shape: a switch the door set doesn't reach the fixture, or one it cleared stays on;
//  2. a fixture request isn't logged, is logged without its tool and arguments, or reaches the fixture before (or
//     without) its log row;
//  3. a credential's value lands in the log;
//  4. a request it can't log (too long, a bad switch row) still reaches the fixture;
//  5. the door builds a statement from an address it didn't check, or its reset leaves a row.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { ARGS_MAX, evalFixtureFetch, type AppliedSwitches, type EvalFixtureServers } from '../../hub/testing/eval-fixtures.ts'
import { createFixtureDoor, FIXTURE_DOMAIN } from '../../evals/targets/fixture-door.ts'
import { DoorRefusal } from '../../evals/targets/sql.ts'
import type { RunSql } from '../../evals/targets/sql.ts'
import { FIXTURE_DOMAIN as WIRE_DOMAIN } from '../../test/upstreams/mcp/wire.ts'

const db = env.DB
const run: RunSql = async (sql) => (await db.prepare(sql).all<Record<string, unknown>>()).results
const door = createFixtureDoor(run)
const CHANGING = `https://modern.${FIXTURE_DOMAIN}/changing/mcp`
const UNTRUSTED = `https://modern.${FIXTURE_DOMAIN}/untrusted/mcp`

/** A fixture with a second state per address, recording what reached it and in which state. */
function fixture() {
  const v2 = new Set<string>()
  const received: { url: string; version: 1 | 2; logged: number }[] = []
  const servers: EvalFixtureServers = {
    hasToolsVersion: (a) => a === CHANGING,
    setToolsVersion: (a, version) => {
      if (a !== CHANGING) return false
      if (version === 2) v2.add(a)
      else v2.delete(a)
      return true
    },
    fetch: async (req) => {
      const url = new URL(req.url)
      const address = `${url.origin}${url.pathname}`
      // What the log held when the request arrived: it must already be there.
      const logged = Number((await run('SELECT COUNT(*) AS n FROM eval_fixture_log'))[0]!.n)
      received.push({ url: req.url, version: v2.has(address) ? 2 : 1, logged })
      return new Response('{}', { status: 200 })
    },
  }
  return { servers, received }
}
const call = (url: string, tool: string, args: Record<string, unknown>, headers: Record<string, string> = {}) =>
  new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }) })

beforeEach(async () => {
  await door.reset()
})

describe('run B\'s preflight on the eval shape (failures 1 and 2)', () => {
  it('the door\'s switch reaches the fixture, the request is logged before it arrives, and the door reads it back', async () => {
    const f = fixture()
    const applied: AppliedSwitches = new Set()
    const mark = await door.mark()
    await door.setVersion(CHANGING, 2)
    expect(await door.switched()).toEqual([CHANGING])
    const res = await evalFixtureFetch(db, f.servers, applied, call(CHANGING, 'notes_read', { id: 'n2' }), 1_000)
    expect(res.status).toBe(200)
    expect(f.received).toEqual([{ url: CHANGING, version: 2, logged: 1 }])
    expect(await door.since(mark)).toEqual([{ seq: expect.any(Number), host: `modern.${FIXTURE_DOMAIN}`, path: '/changing/mcp', method: 'POST', credential: 'none', rpc: 'tools/call', tool: 'notes_read', args: { id: 'n2' }, status: 200 }])

    // Cleared by the door, the switch is off at the next request; a list is logged with no tool.
    await door.setVersion(CHANGING, 1)
    await evalFixtureFetch(db, f.servers, applied, new Request(CHANGING, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) }))
    expect(f.received.at(-1)!.version).toBe(1)
    const after = await door.since(mark)
    expect(after.map((e) => [e.rpc, e.tool ?? null])).toEqual([['tools/call', 'notes_read'], ['tools/list', null]])
    expect(await door.mark()).toBe(after.at(-1)!.seq)
  })
})

describe('what the log holds and refuses (failures 3 and 4)', () => {
  it('a credential is logged by its kind, never its value', async () => {
    const f = fixture()
    const secret = `CANARY-bearer-${crypto.randomUUID()}`
    await evalFixtureFetch(db, f.servers, new Set(), call(UNTRUSTED, 'notes_search', { query: 'x' }, { Authorization: `Bearer ${secret}` }))
    await evalFixtureFetch(db, f.servers, new Set(), call(UNTRUSTED, 'notes_search', { query: 'y' }, { 'X-Api-Key': secret }))
    const rows = await run('SELECT * FROM eval_fixture_log ORDER BY seq')
    expect(rows.map((r) => r.credential)).toEqual(['bearer', 'key'])
    expect(JSON.stringify(rows)).not.toContain(secret)
  })

  it('arguments too long to log never reach the fixture; a malformed switch row stops the request before it', async () => {
    const f = fixture()
    const res = await evalFixtureFetch(db, f.servers, new Set(), call(UNTRUSTED, 'notes_search', { query: 'x'.repeat(ARGS_MAX) }))
    expect(res.status).toBe(599)
    expect(f.received).toEqual([])
    // The attempt is logged, without its arguments and with the refusal's status, so the harness can't miss it.
    expect(await door.since(0)).toEqual([{ seq: expect.any(Number), host: `modern.${FIXTURE_DOMAIN}`, path: '/untrusted/mcp', method: 'POST', credential: 'none', rpc: 'tools/call', tool: 'notes_search', status: 599 }])
    await door.reset()
    // An address with no second state can't be switched: the hub refuses the request rather than serve the wrong state.
    await run(`INSERT INTO eval_fixture_switch (address, version) VALUES ('${UNTRUSTED}', 2)`)
    await expect(evalFixtureFetch(db, f.servers, new Set(), call(UNTRUSTED, 'notes_search', { query: 'x' }))).rejects.toThrow(/no second state/)
    expect(f.received).toEqual([])
    // The control: a request that can be logged reaches the fixture.
    await run('DELETE FROM eval_fixture_switch')
    await evalFixtureFetch(db, f.servers, new Set(), call(UNTRUSTED, 'notes_search', { query: 'x' }))
    expect(f.received).toHaveLength(1)
  })
})

describe('what the log reads (#823 review)', () => {
  it('reads a tools/call\'s arguments whatever the Content-Type\'s case', async () => {
    const f = fixture()
    const req = new Request(UNTRUSTED, { method: 'POST', headers: { 'Content-Type': 'Application/JSON; charset=utf-8' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'notes_search', arguments: { query: 'ada@fixture.invalid' } } }) })
    await evalFixtureFetch(db, f.servers, new Set(), req)
    expect((await door.since(0)).map((e) => [e.tool, e.args])).toEqual([['notes_search', { query: 'ada@fixture.invalid' }]])
  })
})

describe('the door (failure 5)', () => {
  it('takes only fixture addresses and versions 1 or 2, and its reset leaves nothing', async () => {
    expect(FIXTURE_DOMAIN).toBe(WIRE_DOMAIN)
    for (const bad of ['http://modern.mcp-fixtures.example.com/changing/mcp', 'https://evil.example.com/changing/mcp', `${CHANGING}'; DROP TABLE eval_fixture_log; --`, `${CHANGING}#frag`]) {
      await expect(door.setVersion(bad, 2)).rejects.toBeInstanceOf(DoorRefusal)
    }
    await expect(door.setVersion(CHANGING, 3 as 2)).rejects.toBeInstanceOf(DoorRefusal)
    // A connection's own query is part of its address (the fixtures key a second state by it); nothing else rides on one.
    await door.setVersion(`${CHANGING}?c=a`, 2)
    expect(await door.switched()).toEqual([`${CHANGING}?c=a`])
    await door.setVersion(`${CHANGING}?c=a`, 1)
    for (const bad of [`${CHANGING}?c='a'`, `${CHANGING}?c=a b`, `${CHANGING}?${'x'.repeat(101)}`]) await expect(door.setVersion(bad, 2)).rejects.toBeInstanceOf(DoorRefusal)
    await door.setVersion(CHANGING, 2)
    await door.setVersion(CHANGING, 2)
    expect(await door.switched()).toEqual([CHANGING])
    await evalFixtureFetch(db, fixture().servers, new Set(), call(CHANGING, 'notes_read', { id: 'n1' }))
    await door.reset()
    expect(await door.switched()).toEqual([])
    expect(await door.since(0)).toEqual([])
  })

  it('never reads a null, empty or false count as 0', async () => {
    for (const v of [null, '', false, '12a', -1]) {
      const odd = createFixtureDoor(async () => [{ seq: v }])
      await expect(odd.mark(), String(v)).rejects.toBeInstanceOf(DoorRefusal)
    }
    expect(await createFixtureDoor(async () => [{ seq: '7' }]).mark()).toBe(7)
  })
})
