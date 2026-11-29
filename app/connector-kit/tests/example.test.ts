// The connector kit's worked example and template in plain Node, against the REST fixture (Stage 1 M4-P2, N50). The
// real loader, capability and hub are example.workers.test.ts. Ways the kit can fail, written first:
//  1. a tool with no mark, or a read-marked tool that asks with anything but GET or HEAD, or one that reaches a host off the
//     entry's list (the hub refuses each, but a connector that tries is broken and a kit must not teach it);
//  2. the key in the source, the generated file, the entry, any kit file or any answer, or a connector that builds its own
//     credential header (the hub attaches the key; a connector that sets one has been written for another system);
//  3. an id or an argument from the model that joins a request unchecked (a path built from `../`);
//  4. `check()` that doesn't tell a refused key ({ ok: false }) from an outage (a throw), or one that calls a tool;
//  5. the committed source file out of step with the module the loader would not see (the hub runs the string, the author edits the file);
//  6. a hub source file that names the example, so adding a connector needed a change under app/hub/ (the diff check).
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { BuiltConnectorSchema, readToolList } from '../../hub/connections/connector-gate'
import { FakeRestApi, REST_HOST, REST_KEY } from '../../test/upstreams/rest/server'
import { EXAMPLE_CONNECTOR } from '../example/entry'
import { CONNECTOR_SOURCE } from '../example/source'
import { capability, KIT_DIR, loadModule, type ConnectorModule } from './harness'

const APP = join(KIT_DIR, '..')
const textFiles = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) textFiles(p, out)
    else out.push(p)
  }
  return out
}

describe('the example, as the hub would take it', () => {
  it('its catalog entry passes the hub\'s own schema; its one host is the REST fixture\'s; the generated source is the module\'s text', () => {
    expect(BuiltConnectorSchema.safeParse(EXAMPLE_CONNECTOR).success).toBe(true)
    expect(EXAMPLE_CONNECTOR.hosts).toEqual([REST_HOST])
    expect(EXAMPLE_CONNECTOR.source).toBe(readFileSync(join(KIT_DIR, 'example/connector.js'), 'utf8'))
    expect(CONNECTOR_SOURCE).toBe(EXAMPLE_CONNECTOR.source)
    // The committed generated file is what `npm run build` writes (exit 1 when it is stale).
    expect(() => execFileSync(process.execPath, [join(KIT_DIR, 'scripts/build-source.mjs'), '--check'], { stdio: 'pipe' })).not.toThrow()
  })

  it('every URL the module builds is on its entry\'s host; the module names no other host', () => {
    const hosts = new Set([...CONNECTOR_SOURCE.matchAll(/https:\/\/([a-z0-9.-]+)/g)].map(m => m[1]))
    expect([...hosts]).toEqual([REST_HOST])
  })
})

describe('no key anywhere', () => {
  it('the key is in no kit file, no generated file and no entry; no module builds a credential header', () => {
    const files = textFiles(KIT_DIR)
    // The control: the scan reads the kit's real files (the example module and the generated string are among them).
    expect(files.map(f => relative(KIT_DIR, f))).toEqual(expect.arrayContaining(['example/connector.js', 'example/source.ts', 'example/entry.ts']))
    for (const f of files) {
      const text = readFileSync(f, 'utf8')
      // This file names the fixture's key to look for it; nothing else under the kit may.
      if (f.endsWith('tests/example.test.ts') || f.endsWith('tests/harness.ts')) continue
      expect(text.includes(REST_KEY), relative(KIT_DIR, f)).toBe(false)
    }
    for (const m of ['example/connector.js', 'template/connector.js']) {
      const text = readFileSync(join(KIT_DIR, m), 'utf8')
      expect(/authorization|bearer|api[-_ ]?key|x-api-key/i.test(text.replace(/\/\/.*$/gm, '')), `${m} builds a credential`).toBe(false)
    }
  })
})

/** The two connectors the kit ships, each with a read, a path to try and what the fixture holds for it. */
const MODULES = [
  { label: 'the example', path: 'example/connector.js', host: REST_HOST },
  { label: 'the template', path: 'template/connector.js', host: 'api.service.example' },
] as const

describe.each(MODULES)('$label keeps the kit\'s rules', ({ path, host }) => {
  let mod: ConnectorModule
  beforeAll(async () => {
    mod = await loadModule(path)
  })

  it('exports exactly listTools, callTool and check; every tool is marked, named once, with an object schema', () => {
    expect(Object.keys(mod).sort()).toEqual(['callTool', 'check', 'listTools'])
    const tools = readToolList(mod.listTools())
    expect(tools, 'the hub reads this list').not.toBeNull()
    expect(tools!.length).toBeGreaterThan(0)
    for (const t of tools!) expect(t.inputSchema.type, t.name).toBe('object')
    // The mark is required: the hub refuses a list with an unmarked tool whole, so no tool can be confirmed without one.
    const unmarked = (mod.listTools() as Record<string, unknown>[]).map(t => ({ ...t, mark: undefined }))
    expect(readToolList(unmarked)).toBeNull()
  })

  it('an unknown tool throws before anything is asked', async () => {
    const api = new FakeRestApi()
    const { out, sent } = capability(api, 'write', { host })
    await expect(mod.callTool('nothing_here', {}, out)).rejects.toThrow('no such tool')
    await expect(mod.callTool('__proto__', {}, out)).rejects.toThrow('no such tool')
    await expect(mod.callTool('toString', {}, out)).rejects.toThrow('no such tool')
    expect(sent).toEqual([])
  })

  it('property: a read-marked tool, whatever the model sends, only ever asks the entry\'s host with GET or HEAD', async () => {
    const reads = (readToolList(mod.listTools()) ?? []).filter(t => t.mark === 'read').map(t => t.name)
    expect(reads.length).toBeGreaterThan(0)
    // fast-check isn't resolvable from this package (it has no install of its own), so a seeded generator makes the cases.
    let seed = 20261129
    const next = (n: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return (seed >>> 8) % n
    }
    const text = (): string => Array.from({ length: next(12) }, () => String.fromCharCode(next(4) === 0 ? 0x20 + next(0x5f) : 0x61 + next(26))).join('')
    const value = (): unknown => [text(), next(1000), next(2) === 0, null, [text()], { [text()]: text() }, '../me', 'o-1042', 'shipped'][next(9)]
    const keys = ['query', 'id', 'limit', 'text', '__proto__', 'x']
    let reached = 0
    for (let i = 0; i < 300; i++) {
      const args: Record<string, unknown> = {}
      for (let k = next(5); k > 0; k--) args[keys[next(keys.length)]!] = value()
      const api = new FakeRestApi()
      // A read-mode capability: a request that isn't GET or HEAD is refused (and the connector's throw is the answer).
      const { out, sent } = capability(api, 'read', { host })
      await mod.callTool(reads[next(reads.length)]!, args, out).catch(() => undefined)
      for (const s of sent) {
        expect(['GET', 'HEAD'], `${s.method} ${s.url}`).toContain(s.method)
        expect(new URL(s.url).host).toBe(host)
        expect(s.body).toBeNull()
      }
      expect(api.notes).toEqual([])
      reached += sent.length
    }
    // The control: the generator did make requests (a property that never asks proves nothing).
    expect(reached).toBeGreaterThan(50)
  })

  it('check() makes one GET: ok for a working key, { ok: false } for a refused one, a throw for an outage', async () => {
    const api = new FakeRestApi()
    const good = capability(api, 'read', { host })
    // The template's host isn't the fixture's: its check can't reach the fixture (the capability refuses the host), so it throws.
    if (host === REST_HOST) {
      expect(await mod.check(good.out)).toEqual({ ok: true })
      expect(good.sent.map(s => s.method)).toEqual(['GET'])
      api.revokeKey()
      expect(await mod.check(capability(api, 'read', { host }).out)).toEqual({ ok: false })
      expect(await mod.check(capability(new FakeRestApi(), 'read', { host, key: 'k'.repeat(24) }).out)).toEqual({ ok: false })
    }
    const outage = { fetch: async () => ({ ok: true, status: 503, headers: {}, body: '' }) }
    await expect(mod.check(outage)).rejects.toThrow('503')
    const refusedByHub = { fetch: async () => ({ ok: false, refused: 'host_not_listed' }) }
    await expect(mod.check(refusedByHub)).rejects.toThrow('refused')
  })
})

describe('the example\'s tools against the fixture', () => {
  let mod: ConnectorModule
  beforeAll(async () => {
    mod = await loadModule('example/connector.js')
  })

  it('reads answer; the write is marked write and is one POST that reaches the fixture; on a read capability it never leaves', async () => {
    const api = new FakeRestApi()
    expect(readToolList(mod.listTools())!.map(t => [t.name, t.mark])).toEqual([['orders_find', 'read'], ['order_fetch', 'read'], ['order_note_add', 'write']])
    const read = capability(api, 'read')
    expect(await mod.callTool('orders_find', { query: 'shipped' }, read.out)).toEqual({ orders: [expect.objectContaining({ id: 'o-1042' })] })
    expect(await mod.callTool('order_fetch', { id: 'o-1043' }, read.out)).toMatchObject({ id: 'o-1043', status: 'refunded' })
    expect(await mod.callTool('order_fetch', { id: 'o-9999' }, read.out)).toEqual({ error: 'not_found' })

    // As a read the write is refused at the capability: the connector throws and nothing reached the fixture.
    const asRead = capability(api, 'read')
    await expect(mod.callTool('order_note_add', { id: 'o-1042', text: 'hello' }, asRead.out)).rejects.toThrow('refused the request: method')
    expect(api.notes).toEqual([])
    expect(api.requests.filter(r => r.method === 'POST')).toEqual([])
    // The control: on a write capability the same call is one POST, with its body, and the fixture holds the note.
    const write = capability(api, 'write')
    expect(await mod.callTool('order_note_add', { id: 'o-1042', text: 'hello' }, write.out)).toEqual({ order: 'o-1042', noted: true })
    expect(write.sent.map(s => [s.method, new URL(s.url).pathname, s.body])).toEqual([['POST', '/api/v1/orders/o-1042/notes', '{"text":"hello"}']])
    expect(api.notes).toEqual([{ order: 'o-1042', text: 'hello' }])
  })

  it('an id or text that is not what the tool takes throws before any request', async () => {
    const api = new FakeRestApi()
    const { out, sent } = capability(api, 'write')
    for (const id of ['../me', 'o-1042/notes', 'O-1', '', 'a'.repeat(41), 'o-1?x=1', 5, null, undefined]) {
      await expect(mod.callTool('order_fetch', { id }, out), String(id)).rejects.toThrow('id must be')
      await expect(mod.callTool('order_note_add', { id, text: 'x' }, out), String(id)).rejects.toThrow('id must be')
    }
    for (const text of ['', 'x'.repeat(2001), 5, undefined]) await expect(mod.callTool('order_note_add', { id: 'o-1042', text }, out)).rejects.toThrow('text must be')
    expect(sent).toEqual([])
  })

  it('a refused key throws from a call (the hub answers "unavailable"); it is only check() that says { ok: false }', async () => {
    const api = new FakeRestApi()
    api.revokeKey()
    await expect(mod.callTool('orders_find', {}, capability(api, 'read').out)).rejects.toThrow('refused the key')
  })
})

describe('the diff check: a connector needs no change under app/hub/', () => {
  it('no hub source (tests and the test seam\'s catalog line aside) names the example\'s id, host or tools', () => {
    const names = [EXAMPLE_CONNECTOR.id, REST_HOST, 'orders_find', 'order_fetch', 'order_note_add', 'EXAMPLE_CONNECTOR', 'CONNECTOR_SOURCE']
    const hub = join(APP, 'hub')
    const sources = textFiles(hub).filter(f => f.endsWith('.ts') && !/\.test\.ts$/.test(f) && !f.endsWith('worker-configuration.d.ts') && !f.split('/').includes('node_modules'))
    // The control: the scan reads the hub's real sources, and finds the one line that is allowed to name the example.
    expect(sources.map(f => relative(hub, f))).toContain('testing/connectors.ts')
    const hits = sources.filter(f => names.some(n => readFileSync(f, 'utf8').includes(n))).map(f => relative(hub, f))
    expect(hits).toEqual(['testing/connectors.ts'])
  })
})
