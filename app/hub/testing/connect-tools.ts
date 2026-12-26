// A tool connected by address through the Worker's own ConnectGateway, and the fixtures' reset, for the workers tests.
// Tests only; never imported by hub code or by ./index.ts.
import { env, runInDurableObject } from 'cloudflare:test'
import { expect } from 'vitest'
import { homeObject } from '../../shared/home-region'
import type { CallerScope, ConnectGateway } from '../index/contract'
import { TEST_FAKES_DO_NAME } from '../signin/signin'
import { attachFakeStorage, mcpFixtures } from './index'

const server: CallerScope = { kind: 'server', job: 'test', requestId: 'req-connect-tools' }
const actor = { memberId: 'mem_test_connect_tools' }

/**
 * The fixtures' log is kept in the singleton test-fakes DO's storage (./fixture-log-store.ts), which only that DO may
 * write: resets them inside it, bound to its storage as `reset()` left it.
 */
export async function resetFixtures(): Promise<void> {
  await runInDurableObject(homeObject(env.SIGNIN, TEST_FAKES_DO_NAME), (_o, state) => {
    attachFakeStorage(state.storage)
    mcpFixtures.reset()
  })
}

let n = 0
/** Prepares `mcp:<slug>` (a new slug each time) on `url`, confirms `reads` and `writes`, and sets its trust. Answers the slug. */
export async function connectTools(gw: ConnectGateway, url: string, o: { reads: string[]; writes?: string[]; trusted: boolean }): Promise<string> {
  const slug = `wk${Date.now().toString(36)}${(n++).toString(36)}`.slice(0, 20)
  const accountId = `mcp:${slug}`
  const destinations = { mcp: url, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }
  const prepared = await gw.prepareConnection(server, { actor, slug, binding: { transport: 'https', path: 'none', destinations, settings: {} } })
  expect(prepared.ok, JSON.stringify(prepared)).toBe(true)
  const listed = await gw.listConnectionTools(server, { actor, accountId })
  if (!listed.ok) throw new Error(listed.error.code)
  const t = listed.value
  const pick = (name: string, mode: 'read' | 'write') => ({ name, defHash: t.tools.find(x => x.name === name)!.defHash, mode })
  const confirmed = await gw.confirmConnectionTools(server, { actor, accountId, generation: t.generation, ifRev: t.policyRev, tools: [...o.reads.map(r => pick(r, 'read')), ...(o.writes ?? []).map(w => pick(w, 'write'))] })
  expect(confirmed.ok, JSON.stringify(confirmed)).toBe(true)
  if (o.trusted) await setTrust(gw, slug, true)
  return slug
}

export async function setTrust(gw: ConnectGateway, slug: string, trusted: boolean): Promise<void> {
  const accountId = `mcp:${slug}`
  const view = await gw.getConnection(server, { actor, accountId })
  if (!view.ok) throw new Error(view.error.code)
  const r = await gw.setTrusted(server, { actor, accountId, trusted, ifRev: view.value.policyRev })
  expect(r.ok, JSON.stringify(r)).toBe(true)
}
