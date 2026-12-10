// A sign-in again over a connection whose tools an Admin confirmed (oauth/flow.ts `signedIn`, through the real flow and
// the fixture login server, in plain Node). Ways it could go wrong, written first: the new login sends every tool back to
// review; the connection waits for the Tools page (route 168) to list again before the agent sees any tool; a read runs
// on the list fetched under the old login; the agent is listed the old login's snapshot (the new login's own list, which
// its check read, isn't stored with it); a server with its own code mode stored with the list of the bare address its check
// read, not the `plain_tools` one calls read, so every reviewed tool is `gone`.
import { describe, expect, it } from 'vitest'
import { confirmConnectionTools, listConnectionTools, prepareConnection } from '../connections/gateway'
import { READ_CALL, READ_TOOLS } from '../connections/read'
import { firstAdmin, server } from '../connections/testing/kit'
import { MODERN } from '../testing/fixtures/kit'
import { prep, raw, signIn, signinDestinations, world } from './testing/flow-kit'

describe('a sign-in again', () => {
  it('a sign-in again keeps every confirm: live at once, its reads listed to the agent, and the first read lists again then runs, with no Tools-page load', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'again', signinDestinations('e7-grant'))
    await signIn(w, fx, id)
    expect((await listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id })).ok).toBe(true)
    const r = raw(w, id)
    const search = r.tools.find(t => t.name === 'notes_search')!
    expect(await confirmConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id, generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'notes_search', defHash: search.defHash, mode: 'read' }] })).toMatchObject({ ok: true })
    expect(raw(w, id).state).toBe('live')
    // The login ends, and an Admin signs in again.
    w.clock.ms += 2 * 3600_000
    fx.setClock(w.clock.ms)
    expect(await w.core(id).connectionCall(id, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'credentials_rejected' } })
    const ended = raw(w, id)
    expect(ended.state).toBe('sign_in_again')
    await signIn(w, fx, id)
    const again = raw(w, id)
    expect(again.generation).toBeGreaterThan(ended.generation)
    // Live on the new login's own list (the one its check read), never the one the old login left.
    expect(again).toMatchObject({ state: 'live', list: { complete: true, fetchedAtMs: w.clock.ms } })
    expect(again.tools.find(t => t.name === 'notes_search')).toMatchObject({ mode: 'read', hidden: null })
    // No route 168 from here: the agent lists the read and runs it, on that list.
    const listed = await w.deps().object(id).connectionOp(id, READ_TOOLS, {}) as { ok: true; value: { tools: { hubName: string }[] } }
    expect(listed.value.tools.map(t => t.hubName)).toEqual([search.hubName])
    expect(await w.deps().object(id).connectionOp(id, READ_CALL, { hubName: search.hubName, args: { query: 'fern' } })).toMatchObject({ ok: true })
    expect(raw(w, id).list).toMatchObject({ complete: true })
  })

  it('a server with its own code mode (`plain_tools` set): the review and a sign-in again keep the plain tools, nothing `gone`', async () => {
    const { w, fx } = world()
    const d = signinDestinations('std')
    const mcp = `${MODERN}/codemode-signin/mcp`
    const prepared = await prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'codemode', binding: { transport: 'https', path: 'signin', destinations: { ...d, mcp, metadata: [`${MODERN}/.well-known/oauth-protected-resource/codemode-signin/mcp`, d.metadata[1]!] }, settings: { plain_tools: 'mode=tools' } } })
    expect(prepared.ok, JSON.stringify(prepared)).toBe(true)
    const id = 'mcp:codemode'
    await signIn(w, fx, id)
    // The check read the bare address (the server's code mode, one `execute` tool): not the list a call reads, so not stored.
    expect(raw(w, id).list).toBeNull()
    expect((await listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id })).ok).toBe(true)
    const r = raw(w, id)
    expect(r.tools.map(t => t.name)).not.toContain('execute')
    const search = r.tools.find(t => t.name === 'notes_search')!
    expect(await confirmConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id, generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'notes_search', defHash: search.defHash, mode: 'read' }] })).toMatchObject({ ok: true })

    w.clock.ms += 1_000
    fx.setClock(w.clock.ms)
    await signIn(w, fx, id)
    const again = raw(w, id)
    expect(again.generation).toBeGreaterThan(r.generation)
    expect(again.state).toBe('live')
    expect(again.tools.map(t => t.name).sort()).toEqual(r.tools.map(t => t.name).sort())
    expect(again.tools.filter(t => t.hidden !== null)).toEqual([])
    expect(again.tools.find(t => t.name === 'notes_search')).toMatchObject({ mode: 'read', hidden: null })
    // The first read lists the address calls use, and runs.
    const listed = await w.deps().object(id).connectionOp(id, READ_TOOLS, {}) as { ok: true; value: { tools: { hubName: string }[] } }
    expect(listed.value.tools.map(t => t.hubName)).toEqual([search.hubName])
    expect(await w.deps().object(id).connectionOp(id, READ_CALL, { hubName: search.hubName, args: { query: 'fern' } })).toMatchObject({ ok: true })
    expect(raw(w, id).tools.filter(t => t.hidden !== null)).toEqual([])
  })
})
