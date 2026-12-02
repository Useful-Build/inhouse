// The fixtures' request log on the singleton test-fakes DO's real SQLite KV (the node test, fixture-log-store.test.ts,
// covers the store on an in-memory stand-in). Requests to a fixture go through the hub's own upstream path (signin.ts
// upstreamFor, which binds the store in the DO); then a fresh WireLog bound to that DO's storage, as a replaced isolate
// builds it, reads them back with their numbers, and its next entry carries on from them.
import { env, runInDurableObject } from 'cloudflare:test'
import { describe, expect, test } from 'vitest'
import { HOSTS, WireLog } from '../../test/upstreams/mcp/wire'
import { TEST_FAKES_DO_NAME, upstreamFor } from '../signin/signin'
import { bindFixtureLogStore } from './fixture-log-store'

const marker = `log-${crypto.randomUUID()}`
const call = (id: string) =>
  new Request(`https://${HOSTS.modern}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'notes_read', arguments: { id, marker } } }),
  })

describe('the fixtures log on the singleton test-fakes DO storage', () => {
  test('a fresh log bound to the DO storage holds what the DO served, with its numbers', async () => {
    const up = await upstreamFor(env)
    for (const id of ['n1', 'n2']) await up(call(id))
    const stub = env.SIGNIN.get(env.SIGNIN.idFromName(TEST_FAKES_DO_NAME))
    await runInDurableObject(stub, async (_instance, state) => {
      const fresh = new WireLog()
      expect(bindFixtureLogStore(fresh, state.storage)).toBe(true)
      const mine = fresh.entries.filter(e => e.args?.marker === marker)
      expect(mine.map(e => [e.tool, e.args?.id, typeof e.status])).toEqual([['notes_read', 'n1', 'number'], ['notes_read', 'n2', 'number']])
      expect(mine[1]!.seq).toBe(mine[0]!.seq + 1)
      const last = fresh.seq
      expect(last).toBeGreaterThanOrEqual(mine[1]!.seq)
      expect(fresh.add({ host: HOSTS.modern, path: '/mcp', method: 'GET', credential: 'none' }).seq).toBe(last + 1)
    })
  })
})
