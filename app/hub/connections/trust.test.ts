// Hub `setTrusted` tests: trust flips bump `policyRev`, respect `ifRev`, keep `generation` and
// `paused`, refuse non-Inhouse actors and `run` scopes, and never apply to missing or removed connections.
import { describe, expect, it } from 'vitest'
import { createMcpFixtures } from '../../test/upstreams/mcp/index'
import * as G from './gateway'
import { objectOps } from './hooks'
import { admin, binding, ConnWorld, firstAdmin, run, server } from './testing/kit'

const SLUG = 'helpdesk'
const ID = `mcp:${SLUG}`

function world() {
  const w = new ConnWorld(createMcpFixtures().fetch)
  w.ops = { ...objectOps }
  return w
}

async function prep(w: ConnWorld) {
  const r = await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: SLUG, binding: binding() })
  expect(r.ok).toBe(true)
  return r
}

describe('hub setTrusted hook (M4-L, N49)', () => {
  it('flips trusted true and false, bumping policyRev without touching generation; same state is a no-op', async () => {
    const w = world()
    await prep(w)

    const on = await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: ID, trusted: true, ifRev: 1 })
    expect(on).toEqual({ ok: true, value: { trusted: true, policyRev: 2 } })
    expect(w.raw(ID)).toMatchObject({ trusted: true, policyRev: 2, generation: 1 })

    const noop = await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: ID, trusted: true, ifRev: 2 })
    expect(noop).toEqual({ ok: true, value: { trusted: true, policyRev: 2 } })
    expect(w.raw(ID)).toMatchObject({ trusted: true, policyRev: 2, generation: 1 })

    const off = await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: ID, trusted: false, ifRev: 2 })
    expect(off).toEqual({ ok: true, value: { trusted: false, policyRev: 3 } })
    expect(w.raw(ID)).toMatchObject({ trusted: false, policyRev: 3, generation: 1 })
  })

  it('refuses stale ifRev with connect_stale and leaves the record unchanged', async () => {
    const w = world()
    await prep(w)
    expect(await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: ID, trusted: true, ifRev: 99 })).toEqual({
      ok: false,
      error: { code: 'connect_stale', message: 'connect superseded by a newer change: ifRev' },
    })
    expect(w.raw(ID)).toMatchObject({ trusted: false, policyRev: 1 })
  })

  it('works while paused and reflects trust in getConnection', async () => {
    const w = world()
    await prep(w)
    const paused = await w.core(ID).setPaused(ID, true)
    expect(paused.ok).toBe(true)
    const afterPause = await G.getConnection(w.deps(), server, { actor: firstAdmin, accountId: ID })
    expect(afterPause).toMatchObject({ ok: true, value: { paused: true, trusted: false, policyRev: 2 } })

    const flipped = await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: ID, trusted: true, ifRev: 2 })
    expect(flipped).toEqual({ ok: true, value: { trusted: true, policyRev: 3 } })
    const read = await G.getConnection(w.deps(), server, { actor: admin, accountId: ID })
    expect(read).toMatchObject({ ok: true, value: { paused: true, trusted: true, policyRev: 3 } })
  })

  it('takes an Admin as the Inhouse team; refuses run scope, missing connections, and removed connections', async () => {
    const w = world()
    await prep(w)

    expect(await G.setTrusted(w.deps(), server, { actor: admin, accountId: ID, trusted: true, ifRev: 1 })).toEqual({ ok: true, value: { trusted: true, policyRev: 2 } })
    expect(await G.setTrusted(w.deps(), server, { actor: admin, accountId: ID, trusted: false, ifRev: 2 })).toEqual({ ok: true, value: { trusted: false, policyRev: 3 } })
    expect(await G.setTrusted(w.deps(), run, { actor: firstAdmin, accountId: ID, trusted: true, ifRev: 1 })).toEqual({
      ok: false,
      error: { code: 'invalid_args', message: 'invalid arguments: scope' },
    })
    expect(await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: 'mcp:missing', trusted: true, ifRev: 1 })).toEqual({
      ok: false,
      error: { code: 'unknown_tool', message: 'unknown tool' },
    })

    await G.removeConnection(w.deps(), server, { actor: firstAdmin, accountId: ID })
    expect(await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: ID, trusted: true, ifRev: 1 })).toEqual({
      ok: false,
      error: { code: 'unknown_tool', message: 'unknown tool' },
    })
    // Inside the object op too, an actor must be one the hub knows.
    await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'second', binding: binding() })
    expect(await w.core('mcp:second').connectionOp('mcp:second', 'setTrusted', { actor: { kind: 'member', memberId: 'mem_1' }, trusted: true, ifRev: 1 })).toEqual({
      ok: false,
      error: { code: 'invalid_args', message: 'invalid arguments: actor' },
    })
  })
})
