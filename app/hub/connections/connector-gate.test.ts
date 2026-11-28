// connector-gate.ts (Stage 1 M4-P1, N50): what a built connector's capability lets out, in Node. The same rules run in
// workerd through connector.ts (connector.workers.test.ts).
import { fc, test as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import {
  BuiltConnectorSchema, CONNECTOR_LIMITS, connectorHeaderRefused, connectorWorkerCode, connectorWorkerId, containsKey, keyForms, methodAllowed,
  readConnectorReturn, readToolList, requestPlan,
} from './connector-gate'

const C = { hosts: ['api.tool.example'], key: { header: 'X-Api-Key', prefix: '' } }
const read = { mode: 'read' as const }
const write = { mode: 'write' as const }
const URL_OK = 'https://api.tool.example/v1/items?q=a'

describe('requestPlan', () => {
  it('a GET to a listed host on a read passes, with the URL in its one spelling', () => {
    expect(requestPlan(C, read, URL_OK, undefined)).toEqual({ ok: true, plan: { url: URL_OK, host: 'api.tool.example', method: 'GET', headers: [], body: null } })
  })

  it('a host off the list is refused, however it is spelled', () => {
    for (const u of ['https://exfil.example/x', 'https://api.tool.example.evil.example/x', 'https://tool.example/x', 'https://sub.api.tool.example/x']) {
      expect(requestPlan(C, read, u, undefined)).toEqual({ ok: false, refusal: 'host_not_listed' })
    }
    // Case and a trailing dot are the same host.
    expect(requestPlan(C, read, 'https://API.Tool.Example./v1', undefined).ok).toBe(true)
  })

  it('only https on the default port, with no user part or fragment', () => {
    for (const u of ['http://api.tool.example/x', 'https://api.tool.example:8443/x', 'https://u:p@api.tool.example/x', 'https://api.tool.example/x#f', 'wss://api.tool.example/', 'not a url']) {
      expect(requestPlan(C, read, u, undefined)).toEqual({ ok: false, refusal: 'not_https' })
    }
  })

  it('a read sends GET and HEAD only; a write adds POST, PUT, PATCH and DELETE', () => {
    for (const m of ['POST', 'put', 'PATCH', 'DELETE', 'OPTIONS', 'CONNECT', 'TRACE']) expect(requestPlan(C, read, URL_OK, { method: m })).toEqual({ ok: false, refusal: 'method' })
    for (const m of ['GET', 'head']) expect(requestPlan(C, read, URL_OK, { method: m }).ok).toBe(true)
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(requestPlan(C, write, URL_OK, { method: m, body: '{}' }).ok).toBe(true)
    for (const m of ['OPTIONS', 'CONNECT', 'TRACE']) expect(requestPlan(C, write, URL_OK, { method: m })).toEqual({ ok: false, refusal: 'method' })
  })

  it('options name nothing else: a connection, a key or a redirect mode is refused', () => {
    for (const init of [{ connection: 'mcp:other' }, { connectionId: 'mcp:other' }, { key: 'x' }, { redirect: 'follow' }, { method: 'GET', grant: {} }]) {
      expect(requestPlan(C, read, URL_OK, init)).toEqual({ ok: false, refusal: 'bad_init' })
    }
    for (const init of [null, [], 'GET', { method: 1 }, { headers: [['a', 'b']] }, { body: { a: 1 } }]) expect(requestPlan(C, write, URL_OK, init)).toEqual({ ok: false, refusal: 'bad_init' })
    expect(requestPlan(C, read, 42, undefined)).toEqual({ ok: false, refusal: 'bad_init' })
  })

  it('no credential, forwarding, host or transport header from the connector; accept and content-type pass', () => {
    for (const h of ['Authorization', 'x-api-key', 'X-API-KEY', 'Cookie', 'Proxy-Authorization', 'X-Forwarded-For', 'Forwarded', 'X-Real-IP', 'Host', 'Content-Length', 'Transfer-Encoding', 'Connection', 'Upgrade', 'CF-Connecting-IP', 'Mcp-Session-Id', 'bad header']) {
      expect(requestPlan(C, read, URL_OK, { headers: { [h]: 'v' } })).toEqual({ ok: false, refusal: 'header' })
    }
    expect(requestPlan(C, write, URL_OK, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Request-Id': 'r1' }, body: '{}' })).toMatchObject({ ok: true, plan: { headers: [['accept', 'application/json'], ['content-type', 'application/json'], ['x-request-id', 'r1']] } })
    expect(requestPlan(C, read, URL_OK, { headers: { 'X-Note': 'a\r\nAuthorization: x' } })).toEqual({ ok: false, refusal: 'header' })
  })

  it('a body only where the method takes one, and within the cap', () => {
    expect(requestPlan(C, write, URL_OK, { method: 'GET', body: 'x' })).toEqual({ ok: false, refusal: 'bad_init' })
    expect(requestPlan(C, write, URL_OK, { method: 'POST', body: 'x'.repeat(CONNECTOR_LIMITS.maxRequestBodyBytes + 1) })).toEqual({ ok: false, refusal: 'body_too_large' })
  })

  prop.prop([fc.webUrl({ validSchemes: ['https'] })])('property: any URL whose host is not listed is refused', u => {
    fc.pre(new URL(u).hostname.replace(/\.$/, '').toLowerCase() !== 'api.tool.example')
    const r = requestPlan(C, write, u, { method: 'GET' })
    expect(r.ok).toBe(false)
  })

  prop.prop([fc.constantFrom('POST', 'PUT', 'PATCH', 'DELETE'), fc.array(fc.boolean(), { minLength: 6, maxLength: 6 })])('property: a read never sends a method that changes anything, in any case', (m, caps) => {
    const mixed = [...m].map((ch, i) => (caps[i % caps.length] ? ch.toLowerCase() : ch)).join('')
    expect(methodAllowed('read', mixed.toUpperCase())).toBe(false)
    expect(requestPlan(C, read, URL_OK, { method: mixed })).toEqual({ ok: false, refusal: 'method' })
  })

  prop.prop([fc.constantFrom('authorization', 'x-api-key', 'cookie', 'proxy-authorization', 'x-forwarded-host', 'host'), fc.array(fc.boolean(), { minLength: 20, maxLength: 20 })])('property: a credential or forwarding header is refused in any case', (h, caps) => {
    const mixed = [...h].map((ch, i) => (caps[i] ? ch.toUpperCase() : ch)).join('')
    expect(connectorHeaderRefused(mixed, 'X-Api-Key')).toBe(true)
  })
})

describe('the key in an echo', () => {
  it('found as is, URL-encoded and in base64', () => {
    const key = 'k+y/with=chars'
    const forms = keyForms(key, 'Bearer ')
    expect(containsKey(`{"auth":"Bearer ${key}"}`, forms)).toBe(true)
    expect(containsKey(`?k=${encodeURIComponent(key)}`, forms)).toBe(true)
    expect(containsKey(btoa(key), forms)).toBe(true)
    expect(containsKey(btoa(`Bearer ${key}`), forms)).toBe(true)
    expect(containsKey('{"items":[]}', forms)).toBe(false)
  })
})

describe('the connector config', () => {
  const ok = { id: 'backoffice', hosts: ['api.tool.example'], key: { header: 'Authorization', prefix: 'Bearer ' }, source: 'export const listTools = () => []' }

  it('a reviewed entry passes', () => {
    expect(BuiltConnectorSchema.safeParse(ok).success).toBe(true)
  })

  it('a private, local, upper-case or dotless host, a host twice or none is refused', () => {
    for (const hosts of [['10.0.0.1'], ['localhost'], ['api.localhost'], ['169.254.169.254'], ['API.tool.example'], ['intranet'], ['a.example', 'a.example'], [], ['api.tool.example:8443'], ['api.tool.example/x']]) {
      expect(BuiltConnectorSchema.safeParse({ ...ok, hosts }).success).toBe(false)
    }
  })

  it('a key place on the shared denylist, or Authorization without a scheme, is refused', () => {
    for (const key of [{ header: 'Cookie', prefix: '' }, { header: 'X-Forwarded-For', prefix: '' }, { header: 'Authorization', prefix: '' }, { header: 'Host', prefix: '' }]) {
      expect(BuiltConnectorSchema.safeParse({ ...ok, key }).success).toBe(false)
    }
  })
})

describe('the Dynamic Worker code', () => {
  const c = { id: 'backoffice', source: 'export const listTools = () => []' }

  it('has no network and nothing in env', () => {
    const code = connectorWorkerCode(c)
    expect(code.globalOutbound).toBeNull()
    expect(code.env).toEqual({})
    expect(Object.keys(code.modules).sort()).toEqual(['connector.js', 'main.js'])
  })

  it('the id is the same for the same code and changes with it', async () => {
    const a = await connectorWorkerId(c)
    expect(a).toMatch(/^cn1-backoffice-[0-9a-f]{64}$/)
    expect(await connectorWorkerId(c)).toBe(a)
    expect(await connectorWorkerId({ ...c, source: `${c.source}\n` })).not.toBe(a)
    expect(await connectorWorkerId({ ...c, id: 'other' })).not.toBe(a)
  })
})

describe('what comes back', () => {
  it('only a string within the cap that parses', () => {
    expect(readConnectorReturn('{"a":1}')).toEqual({ ok: true, text: '{"a":1}', value: { a: 1 } })
    for (const v of [{ a: 1 }, 1, null, 'not json', 'x'.repeat(CONNECTOR_LIMITS.maxReturnBytes + 1)]) expect(readConnectorReturn(v).ok).toBe(false)
  })

  it('a tool list: named, marked read or write, each once', () => {
    const t = { name: 'orders_search', description: 'Search', inputSchema: { type: 'object' }, mark: 'read' }
    expect(readToolList([t])).toEqual([t])
    for (const bad of [[{ ...t, mark: 'admin' }], [{ ...t, mark: undefined }], [t, t], [{ ...t, name: 'bad name' }], [{ ...t, extra: 1 }], { tools: [t] }]) expect(readToolList(bad)).toBeNull()
  })
})
