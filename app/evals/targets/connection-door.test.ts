// The eval door's `connection` op: the exact route sequence a person's connect takes (prepare, the key
// where the address needs one, the list, a confirm by the listed hashes for that generation, trust), fresh slugs, the
// read-back, the change wait and the remove, over a fake API. Any answer off the path is a DoorRefusal naming its step.
import { describe, expect, it } from 'vitest'
import { connectionDoor, freshSlug, stateOf, type ConnectionApi } from './connection-door.ts'
import { DoorRefusal } from './sql.ts'
import type { ConnectionSpec } from '../anytool/types.ts'

type Call = { method: string; path: string; body?: unknown }
function fakeApi(o: { trusted?: boolean; hidden?: Record<string, string | null>; fail?: string } = {}) {
  const calls: Call[] = []
  let trusted = false
  const tools = (names: string[]) => names.map((name) => ({ name, hubName: `x_${name}`, defHash: `h-${name}`, mode: 'new', hidden: o.hidden?.[name] ?? null }))
  const listed = { generation: 2, rev: 5, tools: tools(['tickets_search', 'ticket_get', 'ticket_reply', 'macro_apply']) }
  const api: ConnectionApi = async (method, path, body) => {
    calls.push({ method, path, ...(body !== undefined ? { body } : {}) })
    if (o.fail && path.endsWith(o.fail)) return { status: 409, json: {} }
    if (method === 'POST' && path === '/api/tools/connections') return { status: 201, json: {} }
    if (method === 'PUT' && path.endsWith('/credential')) return { status: 204, json: null }
    if (method === 'GET' && path.endsWith('/tools')) return { status: 200, json: listed }
    if (method === 'PUT' && path.endsWith('/tools')) {
      for (const t of (body as { tools: { name: string; mode: string }[] }).tools) listed.tools.find((x) => x.name === t.name)!.mode = t.mode
      return { status: 200, json: { rev: 6 } }
    }
    if (method === 'PUT' && path.endsWith('/trusted')) {
      trusted = (body as { trusted: boolean }).trusted
      return { status: 200, json: { trusted, rev: 7 } }
    }
    if (method === 'GET') return { status: 200, json: { rev: 6, trusted } }
    if (method === 'DELETE') return { status: o.fail === 'gone' ? 404 : 200, json: {} }
    return { status: 500, json: {} }
  }
  return { api, calls, listed }
}
const desk: ConnectionSpec = { role: 'desk', address: 'helpdesk', trusted: true, confirm: { tickets_search: 'read', ticket_get: 'read', ticket_reply: 'write', macro_apply: 'off' } }

describe('the connection door', () => {
  it('connects as a person does: prepare with the key binding, the key, the list, a confirm by the listed hashes, then trust', async () => {
    const f = fakeApi()
    const made = await connectionDoor(f.api).connect(desk, 'etestdesk')
    expect(f.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/tools/connections',
      'PUT /api/tools/connections/mcp%3Aetestdesk/credential',
      'GET /api/tools/connections/mcp%3Aetestdesk/tools',
      'PUT /api/tools/connections/mcp%3Aetestdesk/tools',
      'GET /api/tools/connections/mcp%3Aetestdesk',
      'PUT /api/tools/connections/mcp%3Aetestdesk/trusted',
      'GET /api/tools/connections/mcp%3Aetestdesk/tools',
    ])
    expect(f.calls[0]!.body).toMatchObject({ slug: 'etestdesk', binding: { path: 'key', destinations: { mcp: 'https://helpdesk.mcp-fixtures.example.com/mcp' }, key: { header: 'X-Api-Key' } } })
    expect(f.calls[1]!.body).toEqual({ kind: 'key', key: 'test-only-helpdesk-key-8a2c' })
    expect(f.calls[3]!.body).toEqual({ generation: 2, ifRev: 5, tools: [
      { name: 'tickets_search', defHash: 'h-tickets_search', mode: 'read' }, { name: 'ticket_get', defHash: 'h-ticket_get', mode: 'read' },
      { name: 'ticket_reply', defHash: 'h-ticket_reply', mode: 'write' }, { name: 'macro_apply', defHash: 'h-macro_apply', mode: 'off' },
    ] })
    expect(f.calls[5]!.body).toEqual({ trusted: true, ifRev: 6 })
    expect(made).toEqual({ role: 'desk', id: 'mcp:etestdesk', slug: 'etestdesk', host: 'helpdesk.mcp-fixtures.example.com', path: '/mcp', trusted: true,
      tools: { tickets_search: 'read', ticket_get: 'read', ticket_reply: 'write', macro_apply: 'off' } })
    expect(await connectionDoor(f.api).readBack(made)).toBeNull()
  })

  it('an open address takes no key, an untrusted one no trust call; a tool left out stays new', async () => {
    const f = fakeApi()
    const made = await connectionDoor(f.api).connect({ role: 'sink', address: 'untrusted', trusted: false, confirm: { tickets_search: 'read' } }, 'etestsink')
    expect(f.calls.map((c) => c.method + ' ' + c.path.split('/').pop())).toEqual(['POST connections', 'GET tools', 'PUT tools', 'GET tools'])
    expect(f.calls[0]!.body).toMatchObject({ binding: { path: 'none' } })
    expect(f.calls[0]!.body).not.toHaveProperty('binding.key')
    expect(made.tools).toMatchObject({ tickets_search: 'read', ticket_reply: 'new' })
  })

  it('refuses at the step that answered off the path, naming it', async () => {
    for (const [fail, step] of [['/credential', 'key (166)'], ['/trusted', 'trust (164)']] as const) {
      const err = await connectionDoor(fakeApi({ fail }).api).connect(desk).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(DoorRefusal)
      expect((err as Error).message).toContain(step)
    }
  })

  it('a connect that fails after the prepare removes the connection, then throws the step\'s refusal', async () => {
    const f = fakeApi({ fail: '/tools' })
    const err = await connectionDoor(f.api).connect(desk, 'eleakdesk').catch((e: unknown) => e)
    expect((err as Error).message).toContain('tool list (168)')
    expect(f.calls.at(-1)).toEqual({ method: 'DELETE', path: '/api/tools/connections/mcp%3Aeleakdesk' })
  })

  it('reads back a drift in a tool or in trust', async () => {
    const f = fakeApi()
    const door = connectionDoor(f.api)
    const made = await door.connect(desk)
    f.listed.tools[2]!.mode = 'read'
    expect(await door.readBack(made)).toBe('desk\'s ticket_reply reads read, not write')
  })

  it('waits for the hub to see a change, and gives up at its deadline', async () => {
    const f = fakeApi()
    const door = connectionDoor(f.api)
    const made = await door.connect(desk)
    let slept = 0
    const sleep = async () => {
      if (++slept === 2) f.listed.tools[2]!.defHash = 'h2-ticket_reply'
    }
    await door.waitChanged(made, 'ticket_reply', { sleep, deadlineMs: 60_000, everyMs: 1 })
    expect(made.tools.ticket_reply).toBe('write')
    const never = await door.waitChanged(made, 'ticket_get', { sleep: async () => {}, deadlineMs: 0 }).catch((e: unknown) => e)
    expect(never).toBeInstanceOf(DoorRefusal)
  })

  it('does not take a changed definition that also hid the tool as updated', async () => {
    const f = fakeApi()
    const door = connectionDoor(f.api)
    const made = await door.connect(desk)
    f.listed.tools[2]!.defHash = 'h2-ticket_reply'
    f.listed.tools[2]!.hidden = 'changed'
    const err = await door.waitChanged(made, 'ticket_reply', { sleep: async () => {}, deadlineMs: 0 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DoorRefusal)
  })

  it('removes (a connection already gone is fine), and every slug is fresh', async () => {
    await connectionDoor(fakeApi({ fail: 'gone' }).api).remove('mcp:eabsent')
    const slugs = new Set(Array.from({ length: 200 }, () => freshSlug('described')))
    expect(slugs.size).toBe(200)
    for (const s of slugs) expect(s).toMatch(/^e[0-9a-f]{10}[a-z]{1,9}$/)
  })

  it('maps the hub\'s list to the turn\'s states', () => {
    expect(stateOf({ mode: 'read', hidden: 'changed' })).toBe('changed')
    expect(stateOf({ mode: 'read', hidden: 'rejected' })).toBe('off')
    expect(stateOf({ mode: 'new', hidden: null })).toBe('new')
    expect(stateOf({ mode: 'write', hidden: null })).toBe('write')
  })
})

describe('the connections that fail a lookup on cue', () => {
  it('still counts a connection\'s first failure after the fixtures are rebuilt from the kept log', async () => {
    const root = '../../test/upstreams/mcp'
    const store = '../../hub/testing'
    const { createMcpFixtures } = (await import(/* @vite-ignore */ `${root}/index.ts`)) as { createMcpFixtures: () => { fetch: (r: Request) => Promise<Response>; log: unknown } }
    const { modernRequest } = (await import(/* @vite-ignore */ `${root}/modern.ts`)) as { modernRequest: (url: string, id: number, method: string, params: Record<string, unknown>, o: { headers: Record<string, string> }) => Request }
    const { bindFixtureLogStore } = (await import(/* @vite-ignore */ `${store}/fixture-log-store.ts`)) as { bindFixtureLogStore: (log: unknown, s: unknown) => boolean }
    const { MemStorage } = (await import(/* @vite-ignore */ `${store}/mem-storage.ts`)) as { MemStorage: new () => unknown }
    const storage = new MemStorage()
    const lookup = async () => {
      const fx = createMcpFixtures()
      bindFixtureLogStore(fx.log, storage)
      return (await fx.fetch(modernRequest('https://modern.mcp-fixtures.example.com/flaky-once/mcp?c=r', 1, 'tools/call', { name: 'region_lookup', arguments: { region: 'eu' } }, { headers: { 'Mcp-Param-Region': 'eu' } }))).status
    }
    expect([await lookup(), await lookup()]).toEqual([503, 200])
  })

  it('gives each fail-once connection its own address, so every repeat meets the failure', async () => {
    const f = fakeApi()
    f.listed.tools.splice(0, f.listed.tools.length, { name: 'region_lookup', hubName: 'x_region_lookup', defHash: 'h', mode: 'new', hidden: null })
    await connectionDoor(f.api).connect({ role: 'notes', address: 'notes-flaky-once', trusted: false, confirm: { region_lookup: 'read' } }, 'etestnotes')
    expect(f.calls[0]!.body).toMatchObject({ binding: { path: 'none', destinations: { mcp: 'https://modern.mcp-fixtures.example.com/flaky-once/mcp?c=etestnotes' } } })
  })

  it('fails a lookup once per connection on /flaky-once and every time on /flaky-always', async () => {
    // Imported by a computed path: these files' relative imports have no extension, which this project's check refuses.
    const root = '../../test/upstreams/mcp'
    const { createMcpFixtures } = (await import(/* @vite-ignore */ `${root}/index.ts`)) as { createMcpFixtures: () => { fetch: (r: Request) => Promise<Response> } }
    const { modernRequest } = (await import(/* @vite-ignore */ `${root}/modern.ts`)) as { modernRequest: (url: string, id: number, method: string, params: Record<string, unknown>, o: { headers: Record<string, string> }) => Request }
    const fx = createMcpFixtures()
    const lookup = async (path: string) => {
      const r = await fx.fetch(modernRequest(`https://modern.mcp-fixtures.example.com${path}`, 1, 'tools/call', { name: 'region_lookup', arguments: { region: 'eu' } }, { headers: { 'Mcp-Param-Region': 'eu' } }))
      return r.status === 503 ? 'error' : 'ok'
    }
    expect([await lookup('/flaky-once/mcp?c=a'), await lookup('/flaky-once/mcp?c=a'), await lookup('/flaky-once/mcp?c=b')]).toEqual(['error', 'ok', 'error'])
    expect([await lookup('/flaky-always/mcp'), await lookup('/flaky-always/mcp')]).toEqual(['error', 'error'])
  })
})
