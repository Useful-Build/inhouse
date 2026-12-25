// A store with earlier parts of one chat's main transcript, for the adapter's tests.
import type { SessionKey } from '@anthropic-ai/claude-agent-sdk'
import { partId } from '../../src/store/adapter.ts'
import { fakeEgress } from '../run/support/fake-egress.ts'

/** A store holding `n` earlier parts of `key`'s transcript, one entry each, and the load bodies the adapter sends. */
export function seeded(key: SessionKey, t0: number, n: number) {
  const egress = fakeEgress()
  egress.parts.set(JSON.stringify([key.projectKey, key.sessionId, null]), new Map(Array.from({ length: n }, (_, i) => [partId(t0 + i, 1), [{ type: 'user', uuid: `h${i}` }]])))
  const loads: unknown[] = []
  const real = egress.fetch
  egress.fetch = (url, init) => {
    if (url.endsWith('/store/load')) loads.push(JSON.parse(String(init.body)))
    return real(url, init)
  }
  return { egress, loads, expect: { mainEntries: n, lastUuid: `h${n - 1}`, lastUuidIndex: n - 1 } }
}
