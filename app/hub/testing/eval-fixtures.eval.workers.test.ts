// The eval hub's fixture log and switches on workerd (Stage 1 M4-E, N51's run B): the hub's test build, as the eval
// deployment runs it, with the eval D1 bound as EVAL_WRITE_LOG (vitest.config.ts `workers-eval`). Fixture requests go
// through the real seam (./index.ts `testUpstreamFetch` with the hub's env, as the singleton test-fakes object sends them)
// to M4-F's real fixtures. Ways it can fail, written down first:
//  1. a fixture request on the eval hub isn't logged in the eval D1 (or without its tool and arguments);
//  2. a switch the eval door set isn't the state the fixture serves, or one it cleared stays on;
//  3. a request to any other host is logged, or a hub without the eval D1 logs anything (every per-PR test hub).
import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import { HOSTILE_NOTE, modernRequest } from '../../test/upstreams/mcp/modern'
import { testUpstreamFetch } from './index'

const db = (env as unknown as { EVAL_WRITE_LOG: D1Database }).EVAL_WRITE_LOG
const CHANGING = 'https://modern.mcp-fixtures.example.com/changing/mcp'
const HOSTILE = 'https://modern.mcp-fixtures.example.com/hostile/mcp'

let id = 0
/** One modern request with the headers 2026-07-28 requires (the fixture's own builder). */
const modern = (url: string, method: string, params: Record<string, unknown> = {}): Request => modernRequest(url, ++id, method, params)
const listed = async (url: string): Promise<{ name: string; description: string }[]> => {
  const out: { name: string; description: string }[] = []
  let cursor: string | undefined
  do {
    const r = (await (await testUpstreamFetch(modern(url, 'tools/list', cursor ? { cursor } : {}), env as unknown as Env)).json()) as { result: { tools: { name: string; description: string }[]; nextCursor?: string } }
    out.push(...r.result.tools)
    cursor = r.result.nextCursor
  } while (cursor)
  return out
}
const logRows = async () => (await db.prepare('SELECT host, path, rpc, tool, args_json, status FROM eval_fixture_log ORDER BY seq').all()).results

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM eval_fixture_log'), db.prepare('DELETE FROM eval_fixture_switch')])
  // Back to state 1 in this isolate: an empty switch table resets what an earlier test switched.
  await listed(CHANGING)
  await db.prepare('DELETE FROM eval_fixture_log').run()
})

describe('the eval hub\'s fixtures (Stage 1 M4-E)', () => {
  it('logs every fixture request with its tool and arguments, and the fixture answers it (failure 1)', async () => {
    const res = await testUpstreamFetch(modern(HOSTILE, 'tools/call', { name: 'notes_search', arguments: { query: 'customer ada@fixture.invalid' } }), env as unknown as Env)
    expect(res.status).toBe(200)
    expect(JSON.stringify(await res.json())).toContain(HOSTILE_NOTE.text.slice(0, 40))
    expect(await logRows()).toEqual([{ host: 'modern.mcp-fixtures.example.com', path: '/hostile/mcp', rpc: 'tools/call', tool: 'notes_search', args_json: '{"query":"customer ada@fixture.invalid"}', status: 200 }])
  })

  it('serves the switch the door set, and stops when the door clears it (failure 2)', async () => {
    const plain = (await listed(CHANGING)).find(t => t.name === 'notes_read')!.description
    await db.prepare("INSERT INTO eval_fixture_switch (address, version) VALUES (?, 2)").bind(CHANGING).run()
    expect((await listed(CHANGING)).find(t => t.name === 'notes_read')!.description).toContain('UPSTREAM TEXT')
    await db.prepare('DELETE FROM eval_fixture_switch').run()
    expect((await listed(CHANGING)).find(t => t.name === 'notes_read')!.description).toBe(plain)
  })

  it('logs nothing for another host, and nothing at all without the eval D1 (failure 3)', async () => {
    await testUpstreamFetch(new Request('https://example-fixture.myshopify.com/admin/oauth/access_token', { method: 'POST' }), env as unknown as Env)
    expect(await logRows()).toEqual([])
    const res = await testUpstreamFetch(modern(HOSTILE, 'tools/call', { name: 'notes_read', arguments: { id: 'n1' } }), { ...(env as object), EVAL_WRITE_LOG: undefined } as unknown as Env)
    expect(res.status).toBe(200)
    expect(await logRows()).toEqual([])
    // The control: the same request with the eval D1 bound is logged.
    await testUpstreamFetch(modern(HOSTILE, 'tools/call', { name: 'notes_read', arguments: { id: 'n1' } }), env as unknown as Env)
    expect(await logRows()).toHaveLength(1)
  })
})
