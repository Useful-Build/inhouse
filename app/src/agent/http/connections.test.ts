// The client's connect-by-address calls (routes 160 to 171). Ways they can fail, written first:
//  - the wrong path or method, or an id not escaped into the path (`mcp:kestrel`);
//  - a body built without the shared schema, so a bad address or a key with spaces is sent instead of refused here;
//  - a refusal's reason lost on the way: the API answers `invalid` with a reason from the fixed list, and an error body whose reason the
//    browser's schema doesn't know is read as a bare status, so the screen shows a generic line instead of the reason's sentence;
//  - the key's route read as a failure for its empty 204, or answering anything back;
//  - an answer the shared schema refuses passed on.
import { describe, expect, test, vi } from 'vitest'
import { CONNECT_REASON_TEXT } from '../../../shared/connect-reasons'
import { AgentError } from '../types'
import { Transport } from './transport'
import { checkConnection, confirmConnectionTools, detectAddress, draftConnectionAbout, giveConnectionCredential, prepareConnection, readConnection, readConnectionTool, readConnectionTools, removeConnection, setConnectionTrusted, startConnectionSignIn, updateConnection } from './connections'

const instant = { iso: '2026-11-29T10:00:00.000Z', ms: Date.parse('2026-11-29T10:00:00.000Z') }
const NO_ADDRESSES = { metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }
const DETECT = { outcome: 'key', reason: null, era: null, connector: null, destinations: { mcp: 'https://mcp.ledgerline.io/mcp', ...NO_ADDRESSES } }
const DETAIL = {
  id: 'mcp:ledgerline', slug: 'ledgerline', name: 'Ledgerline', about: '', generation: 1, rev: 1, transport: 'https', path: 'key', connector: null, destinations: DETECT.destinations,
  era: null, settings: {}, trusted: false, paused: false, state: 'waiting_key', list: null,
}
const HASH = 'a'.repeat(64)

function server(status: number, body: unknown) {
  const calls: { method: string; path: string; body: unknown }[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    calls.push({ method: init?.method ?? 'GET', path: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: body === undefined ? {} : { 'Content-Type': 'application/json' } })
  }
  return { transport: new Transport({ fetch }), calls }
}

describe('each route', () => {
  test('160 posts the address and reads the answer through the shared schema', async () => {
    const s = server(200, DETECT)
    expect(await detectAddress(s.transport, 'https://mcp.ledgerline.io/mcp')).toEqual(DETECT)
    expect(s.calls).toEqual([{ method: 'POST', path: '/api/tools/connections/detect', body: { url: 'https://mcp.ledgerline.io/mcp' } }])
  })
  test('160 carries the built connector the hub named, and refuses an answer with none said', async () => {
    const named = { ...DETECT, outcome: 'not_mcp', reason: 'not_mcp', connector: 'fixture-rest' }
    expect(await detectAddress(server(200, named).transport, 'https://rest.example.com/api/v1')).toEqual(named)
    const { connector: _none, ...bare } = named
    await expect(detectAddress(server(200, bare).transport, 'https://rest.example.com/api/v1')).rejects.toMatchObject({ code: 'unknown' })
  })
  test('161 posts the prepare body, and 162 reads a connection at its escaped id', async () => {
    const s = server(201, DETAIL)
    const input = { slug: 'ledgerline', name: 'Ledgerline', about: '', binding: { transport: 'https' as const, path: 'key' as const, destinations: DETECT.destinations, key: { header: 'X-Api-Key', prefix: '' }, settings: {} } }
    expect(await prepareConnection(s.transport, input)).toEqual(DETAIL)
    expect(s.calls[0]).toEqual({ method: 'POST', path: '/api/tools/connections', body: input })
    const r = server(200, DETAIL)
    await readConnection(r.transport, 'mcp:ledgerline')
    expect(r.calls).toEqual([{ method: 'GET', path: '/api/tools/connections/mcp%3Aledgerline', body: undefined }])
  })
  test('168 as stored and brief says so in its query; one tool is read whole from the stored snapshot, null when it is gone', async () => {
    const tool = { name: 'notes_read', hubName: 'l_notes_read', title: null, description: '', inputSchema: { type: 'object' }, defHash: HASH, mode: 'read', confirmedHash: HASH, hidden: null, readOnlyHint: true, class: 'read', start: 'read' }
    const t = server(200, { generation: 2, rev: 3, list: null, manifest: false, tools: [tool], stale: false })
    await readConnectionTools(t.transport, 'mcp:ledgerline', { stored: true, brief: true })
    await readConnectionTools(t.transport, 'mcp:ledgerline', { brief: true })
    expect(await readConnectionTool(t.transport, 'mcp:ledgerline', 'notes_read')).toMatchObject({ name: 'notes_read', inputSchema: { type: 'object' } })
    expect(await readConnectionTool(t.transport, 'mcp:ledgerline', 'notes.other')).toBeNull()
    expect(t.calls.map(c => c.path)).toEqual([
      '/api/tools/connections/mcp%3Aledgerline/tools?stored=1&brief=1', '/api/tools/connections/mcp%3Aledgerline/tools?brief=1',
      '/api/tools/connections/mcp%3Aledgerline/tools?stored=1&tool=notes_read', '/api/tools/connections/mcp%3Aledgerline/tools?stored=1&tool=notes.other',
    ])
  })
  test('165 starts the sign-in at the id, 168 reads the snapshot, 169 puts the confirm', async () => {
    const s = server(200, { authorizeUrl: 'https://auth.example.com/a', host: 'auth.example.com', expiresAt: instant })
    expect(await startConnectionSignIn(s.transport, 'mcp:ledgerline')).toMatchObject({ host: 'auth.example.com' })
    expect(s.calls[0]).toEqual({ method: 'POST', path: '/api/tools/connections/mcp%3Aledgerline/signin/start', body: {} })
    const t = server(200, { generation: 2, rev: 3, list: null, manifest: false, tools: [] })
    expect(await readConnectionTools(t.transport, 'mcp:ledgerline')).toEqual({ generation: 2, rev: 3, list: null, manifest: false, tools: [] })
    expect(t.calls[0]).toEqual({ method: 'GET', path: '/api/tools/connections/mcp%3Aledgerline/tools', body: undefined })
    const c = server(200, { rev: 4 })
    const body = { generation: 2, ifRev: 3, tools: [{ name: 'a', defHash: HASH, mode: 'read' as const }] }
    expect(await confirmConnectionTools(c.transport, 'mcp:ledgerline', body)).toEqual({ rev: 4 })
    expect(c.calls[0]).toEqual({ method: 'PUT', path: '/api/tools/connections/mcp%3Aledgerline/tools', body })
    const d = server(200, { rev: 4 })
    const defaults = { generation: 2, ifRev: 3, defaults: [{ name: 'a', defHash: HASH }] }
    expect(await confirmConnectionTools(d.transport, 'mcp:ledgerline', defaults)).toEqual({ rev: 4 })
    expect(d.calls[0]).toEqual({ method: 'PUT', path: '/api/tools/connections/mcp%3Aledgerline/tools', body: defaults })
  })
  test('164 puts the trust at the revision read and reads the answer through the shared schema', async () => {
    const s = server(200, { trusted: true, rev: 5 })
    expect(await setConnectionTrusted(s.transport, 'mcp:ledgerline', { trusted: true, ifRev: 4 })).toEqual({ trusted: true, rev: 5 })
    expect(s.calls).toEqual([{ method: 'PUT', path: '/api/tools/connections/mcp%3Aledgerline/trusted', body: { trusted: true, ifRev: 4 } }])
    await expect(setConnectionTrusted(server(200, { trusted: true }).transport, 'mcp:ledgerline', { trusted: true, ifRev: 4 })).rejects.toMatchObject({ code: 'unknown' })
    // A stale revision keeps its conflict, for the page to say so.
    await expect(setConnectionTrusted(server(409, { error: { code: 'conflict', message: 'stale', current: null } }).transport, 'mcp:ledgerline', { trusted: false, ifRev: 4 }))
      .rejects.toMatchObject({ code: 'conflict' })
  })
  test('163 puts the name and what it\'s for at the revision read, and reads the connection back, with its sign-in time and app ID', async () => {
    const signed = { ...DETAIL, path: 'signin', state: 'live', signedInAt: instant, clientId: 'Iv23liQ8nR2xKp7vT4mZ' }
    const s = server(200, { ...signed, name: 'Ledger', about: 'Invoices and refunds' })
    expect(await updateConnection(s.transport, 'mcp:ledgerline', { ifRev: 3, name: 'Ledger', about: 'Invoices and refunds' })).toEqual({ ...signed, name: 'Ledger', about: 'Invoices and refunds' })
    expect(s.calls).toEqual([{ method: 'PUT', path: '/api/tools/connections/mcp%3Aledgerline', body: { ifRev: 3, name: 'Ledger', about: 'Invoices and refunds' } }])
  })
  test('167 posts the check at the escaped id and reads how many tools it listed', async () => {
    const s = server(200, { listed: 12 })
    expect(await checkConnection(s.transport, 'mcp:ledgerline')).toEqual({ listed: 12 })
    expect(s.calls).toEqual([{ method: 'POST', path: '/api/tools/connections/mcp%3Aledgerline/check', body: {} }])
  })
  test('167 waits past the 60 seconds the hub gives a list, then gives up', async () => {
    vi.useFakeTimers()
    try {
      const fetch: typeof globalThis.fetch = (_i, init) => new Promise<Response>((_, reject) => { init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)) })
      let ended = false
      const check = checkConnection(new Transport({ fetch }), 'mcp:ledgerline').catch((e: unknown) => { ended = true; return e })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(ended).toBe(false)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await check).toMatchObject({ code: 'unavailable' })
    } finally { vi.useRealTimers() }
  })
  test('178 posts for a draft at the escaped id and reads one line; a draft the line can\'t hold, or none, is refused here', async () => {
    const s = server(200, { about: 'Invoices, payouts and refunds.' })
    expect(await draftConnectionAbout(s.transport, 'mcp:ledgerline')).toBe('Invoices, payouts and refunds.')
    expect(s.calls).toEqual([{ method: 'POST', path: '/api/tools/connections/mcp%3Aledgerline/about/draft', body: {} }])
    await expect(draftConnectionAbout(server(200, { about: 'Two\nlines' }).transport, 'mcp:ledgerline')).rejects.toMatchObject({ code: 'unknown' })
    await expect(draftConnectionAbout(server(200, { about: '' }).transport, 'mcp:ledgerline')).rejects.toMatchObject({ code: 'unknown' })
    await expect(draftConnectionAbout(server(503, { error: { code: 'unavailable', message: 'No draft.' } }).transport, 'mcp:ledgerline')).rejects.toMatchObject({ code: 'unavailable' })
  })
  test('171 deletes the connection at its escaped id and reads whether its sign-in was revoked', async () => {
    const s = server(200, { revoked: false })
    expect(await removeConnection(s.transport, 'mcp:ledgerline')).toEqual({ revoked: false })
    expect(s.calls).toEqual([{ method: 'DELETE', path: '/api/tools/connections/mcp%3Aledgerline', body: undefined }])
    await expect(removeConnection(server(200, {}).transport, 'mcp:ledgerline')).rejects.toMatchObject({ code: 'unknown' })
  })
  test('166 puts the key and resolves with nothing: the empty 204 is the answer, and no value comes back', async () => {
    const s = server(204, undefined)
    expect(await giveConnectionCredential(s.transport, 'mcp:ledgerline', { kind: 'key', key: 'k-123' })).toBeUndefined()
    expect(s.calls).toEqual([{ method: 'PUT', path: '/api/tools/connections/mcp%3Aledgerline/credential', body: { kind: 'key', key: 'k-123' } }])
    const c = server(204, undefined)
    await giveConnectionCredential(c.transport, 'mcp:ledgerline', { kind: 'client', clientId: 'app-1', clientSecret: null })
    expect(c.calls[0]!.body).toEqual({ kind: 'client', clientId: 'app-1', clientSecret: null })
  })
  test('an answer the schema refuses is an unknown error, not passed on', async () => {
    await expect(detectAddress(server(200, { ...DETECT, outcome: 'fine' }).transport, 'https://mcp.ledgerline.io/mcp')).rejects.toMatchObject({ code: 'unknown' })
    await expect(readConnection(server(200, { ...DETAIL, state: 'bogus' }).transport, 'mcp:ledgerline')).rejects.toMatchObject({ code: 'unknown' })
  })
})

describe('a body the shared schema refuses is never sent', () => {
  test('a rename with a character the name can\'t hold, or at a revision of 0, is refused here', async () => {
    const s = server(200, DETAIL)
    await expect(updateConnection(s.transport, 'mcp:ledgerline', { ifRev: 1, name: 'Ledger<script>' })).rejects.toBeTruthy()
    await expect(updateConnection(s.transport, 'mcp:ledgerline', { ifRev: 0, name: 'Ledger' })).rejects.toBeTruthy()
    expect(s.calls).toEqual([])
  })
  test('a bad address, a key with a space, a tool listed twice', async () => {
    const s = server(200, {})
    await expect(detectAddress(s.transport, 'http://mcp.example.com/mcp')).rejects.toThrow()
    await expect(giveConnectionCredential(s.transport, 'mcp:ledgerline', { kind: 'key', key: 'two words' })).rejects.toThrow()
    await expect(confirmConnectionTools(s.transport, 'mcp:ledgerline', { generation: 1, ifRev: 1, tools: [{ name: 'a', defHash: HASH, mode: 'read' }, { name: 'a', defHash: HASH, mode: 'write' }] })).rejects.toThrow()
    expect(s.calls).toEqual([])
  })
})

describe('a refusal keeps its reason', () => {
  test('each reason on the fixed list reaches the AgentError as it was sent (400 invalid), so the screen can say its sentence', async () => {
    for (const reason of Object.keys(CONNECT_REASON_TEXT)) {
      const s = server(400, { error: { code: 'invalid', reason } })
      const e = await detectAddress(s.transport, 'https://mcp.example.com/mcp').then(() => null, (x: unknown) => x)
      expect(e, reason).toBeInstanceOf(AgentError)
      expect(e, reason).toMatchObject({ code: 'invalid', reason })
    }
  })
  test('a refused prepare (an address the hub won\'t bind) keeps its reason, so the notice and Copy details can name it', async () => {
    const s = server(400, { error: { code: 'invalid', reason: 'metadata_address_refused' } })
    const e = await prepareConnection(s.transport, { slug: 'ledgerline', name: 'Ledgerline', about: '', binding: { transport: 'https', path: 'signin', destinations: DETECT.destinations, settings: {} } }).then(() => null, (x: unknown) => x)
    expect(e).toBeInstanceOf(AgentError)
    expect(e).toMatchObject({ code: 'invalid', reason: 'metadata_address_refused' })
  })
  test('a route not built keeps its reason; a reason nobody listed is dropped to the bare code', async () => {
    const built = await startConnectionSignIn(server(503, { error: { code: 'unavailable', reason: 'not_built' } }).transport, 'mcp:ledgerline').then(() => null, (x: unknown) => x)
    expect(built).toMatchObject({ code: 'unavailable', reason: 'not_built' })
    const odd = await detectAddress(server(400, { error: { code: 'invalid', reason: 'who_knows' } }).transport, 'https://mcp.example.com/mcp').then(() => null, (x: unknown) => x)
    expect(odd).toMatchObject({ code: 'invalid' })
    expect((odd as AgentError).reason).toBeUndefined()
  })
  test('an unknown reason never costs the error its code: the body\'s code is kept whatever the status says', async () => {
    const e = await detectAddress(server(400, { error: { code: 'forbidden', reason: 'who_knows' } }).transport, 'https://mcp.example.com/mcp').then(() => null, (x: unknown) => x)
    expect(e).toMatchObject({ code: 'forbidden' })
    expect((e as AgentError).reason).toBeUndefined()
    const c = await readConnection(server(500, { error: { code: 'conflict', reason: 'also_unknown' } }).transport, 'mcp:ledgerline').then(() => null, (x: unknown) => x)
    expect(c).toMatchObject({ code: 'conflict' })
  })
})
