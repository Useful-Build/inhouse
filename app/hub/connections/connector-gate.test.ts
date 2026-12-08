// connector-gate.ts: what a built connector's capability lets out, in Node. The same rules run in
// workerd through connector.ts (connector.workers.test.ts).
import { fc, test as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import {
  BuiltConnectorSchema, CONNECTOR_LIMITS, connectorHeaderRefused, connectorWorkerCode, connectorWorkerId, containsKey, declaredHeaderRefused, keyForms, methodAllowed,
  OVERRIDE_HEADERS, readConnectorReturn, readToolList, requestPlan, validKey,
} from './connector-gate'
import { TOOL_TEXT_MAX } from '../index/schemas'

const C = { hosts: ['api.tool.example'], key: { header: 'X-Api-Key', prefix: '' } }
/** The same entry declaring the two plain headers some tests set (a connector may set only accept, content-type and what its entry declares). */
const CH = { ...C, headers: ['x-request-id', 'x-note'] }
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
    expect(requestPlan(CH, write, URL_OK, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Request-Id': 'r1' }, body: '{}' })).toMatchObject({ ok: true, plan: { headers: [['accept', 'application/json'], ['content-type', 'application/json'], ['x-request-id', 'r1']] } })
    expect(requestPlan(CH, read, URL_OK, { headers: { 'X-Note': 'a\r\nAuthorization: x' } })).toEqual({ ok: false, refusal: 'header' })
  })

  it('a header allowlist per connector: only accept, content-type and what the entry declares; an undeclared plain header is refused, and so is any override name nobody listed', () => {
    // The control: the declared one passes on the same entry, and accept and content-type need no declaration.
    expect(requestPlan(CH, read, URL_OK, { headers: { 'X-Request-Id': 'r1', Accept: 'text/plain' } }).ok).toBe(true)
    expect(requestPlan(C, read, URL_OK, { headers: { Accept: 'text/plain' } }).ok).toBe(true)
    for (const h of ['X-Request-Id', 'X-Original-Method', 'X-Original-Url', 'X-Http-Method-Override', 'X-Anything-Else', 'Accept-Language', 'If-None-Match', 'User-Agent']) {
      expect(requestPlan(C, read, URL_OK, { headers: { [h]: 'v' } }), h).toEqual({ ok: false, refusal: 'header' })
    }
    // A declared name is one name only: the entry's other headers don't open a neighbour.
    expect(requestPlan(CH, read, URL_OK, { headers: { 'X-Request-Id-2': 'r1' } })).toEqual({ ok: false, refusal: 'header' })
  })

  it('an entry cannot declare a credential, override, transport or forwarding header, or its own key header', () => {
    const entry = { id: 'backoffice', hosts: ['api.tool.example'], key: { header: 'X-Api-Key', prefix: '' }, source: 'export {}' }
    expect(BuiltConnectorSchema.safeParse({ ...entry, headers: ['x-request-id', 'x-note'] }).success).toBe(true)
    for (const h of ['authorization', 'cookie', 'x-api-key', 'host', 'content-length', 'range', 'if-range', 'x-http-method-override', 'x-original-url', 'x-forwarded-for', 'cf-connecting-ip', 'mcp-session-id', 'accept', 'X-Upper', 'bad header', '']) {
      expect(BuiltConnectorSchema.safeParse({ ...entry, headers: [h] }).success, h).toBe(false)
    }
    expect(BuiltConnectorSchema.safeParse({ ...entry, headers: ['x-note', 'x-note'] }).success).toBe(false)
    expect(BuiltConnectorSchema.safeParse({ ...entry, headers: Array.from({ length: 9 }, (_, i) => `x-h${i}`) }).success).toBe(false)
    // The key's header is the hub's alone, even in a form the shared lists don't know.
    expect(BuiltConnectorSchema.safeParse({ ...entry, key: { header: 'X-Service-Token', prefix: '' }, headers: ['x-service-token'] }).success).toBe(false)
    expect(declaredHeaderRefused('x-note')).toBeNull()
    // A proxy hop, a client address a server may trust, a method or host a server may be told.
    for (const h of ['via', 'x-original-method', 'true-client-ip', 'x-client-ip', 'x-original-host']) {
      expect(declaredHeaderRefused(h), h).toBe('reserved')
      expect(BuiltConnectorSchema.safeParse({ ...entry, headers: [h] }).success, h).toBe(false)
      expect(requestPlan({ ...C, headers: [h] }, read, URL_OK, { headers: { [h]: 'v' } }), h).toEqual({ ok: false, refusal: 'header' })
      expect(requestPlan(C, read, URL_OK, { headers: { [h]: 'v' } }), h).toEqual({ ok: false, refusal: 'header' })
    }
    // Defence in depth: requestPlan refuses a declared override name even from an entry that skipped the schema.
    expect(requestPlan({ ...C, headers: ['x-http-method-override', 'range'] }, read, URL_OK, { headers: { 'X-HTTP-Method-Override': 'POST' } })).toEqual({ ok: false, refusal: 'header' })
    expect(requestPlan({ ...C, headers: ['x-api-key'] }, read, URL_OK, { headers: { 'X-Api-Key': 'v' } })).toEqual({ ok: false, refusal: 'header' })
  })

  it('no method or route override and no range header, in any mode and any case', () => {
    for (const h of [...OVERRIDE_HEADERS, 'X-HTTP-Method-Override', 'X-Http-Method', 'X-Method-Override', 'X-Original-URL', 'X-Rewrite-Url', 'Range', 'If-Range']) {
      expect(requestPlan(C, read, URL_OK, { headers: { [h]: 'POST' } })).toEqual({ ok: false, refusal: 'header' })
      expect(requestPlan(C, write, URL_OK, { method: 'POST', headers: { [h]: 'DELETE' }, body: '{}' })).toEqual({ ok: false, refusal: 'header' })
    }
  })

  it('header values are printable ASCII or tab only', () => {
    for (const v of ['caf\u00e9', 'a\u0001b', 'a\u007fb', '\u2028', 'a\u0000']) expect(requestPlan(CH, read, URL_OK, { headers: { 'X-Note': v } })).toEqual({ ok: false, refusal: 'header' })
    expect(requestPlan(CH, read, URL_OK, { headers: { 'X-Note': 'a\tb ~' } }).ok).toBe(true)
  })

  it('the request goes to the host as checked: a trailing dot is dropped from the URL', () => {
    expect(requestPlan(C, read, 'https://API.tool.example./v1?q=1', undefined)).toMatchObject({ ok: true, plan: { url: 'https://api.tool.example/v1?q=1', host: 'api.tool.example' } })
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
    expect(connectorHeaderRefused(mixed, C)).toBe(true)
  })
})

describe('the key in an echo', () => {
  const KEY = 'test-only-key-Zq9+/x="w\\a'
  const forms = keyForms(KEY, 'Bearer ')
  const b64 = (t: string) => btoa(String.fromCharCode(...new TextEncoder().encode(t)))

  it('JSON-escaped, percent-encoded in either case, and canonical JSON of a \\u-escaped answer', () => {
    expect(containsKey(JSON.stringify({ k: KEY }), forms)).toBe(true)
    expect(containsKey(`?k=${encodeURIComponent(KEY).toLowerCase()}`, forms)).toBe(true)
    expect(containsKey(`?k=${encodeURIComponent(KEY)}`, forms)).toBe(true)
    const escaped = `{"k":"${[...KEY].map(c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')}"}`
    expect(escaped).not.toContain('test-only')
    expect(containsKey(escaped, forms)).toBe(true)
  })

  it('base64 and base64url at every alignment, padded or not', () => {
    for (const pre of ['', 'x', 'xy', 'xyz']) {
      for (const s of [KEY, `Bearer ${KEY}`]) {
        const e = b64(`${pre}${s}tail`)
        for (const v of [e, e.replace(/=+$/, ''), e.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')]) expect(containsKey(`{"echo":"${v}"}`, forms), `${pre}|${v}`).toBe(true)
      }
    }
  })

  prop.prop([fc.string({ unit: fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.~+/='), minLength: 8, maxLength: 64 }), fc.uint8Array({ maxLength: 5 }), fc.uint8Array({ maxLength: 5 }), fc.boolean()])(
    'property: base64 of any bytes around the key holds a form',
    (key, pre, post, url) => {
      const k = new TextEncoder().encode(key)
      const all = new Uint8Array([...pre, ...k, ...post])
      let e = btoa(String.fromCharCode(...all)).replace(/=+$/, '')
      if (url) e = e.replace(/\+/g, '-').replace(/\//g, '_')
      expect(containsKey(e, keyForms(key, ''))).toBe(true)
    },
  )

  it('the `\\/` form some servers write for every slash, as is, with the prefix, and not mistaken for a key-free answer', () => {
    const key = 'k+y/with=chars/and/slashes'
    const forms = keyForms(key, 'Bearer ')
    const slashEscaped = (t: unknown) => JSON.stringify(t).replace(/\//g, '\\/')
    // Not JSON the canonical view could unescape: the raw `\/` text is all there is, as in a line of NDJSON.
    expect(containsKey(`${slashEscaped({ k: key })}\n{"next":1}`, forms)).toBe(true)
    expect(containsKey(`x ${slashEscaped(`Bearer ${key}`)}`, forms)).toBe(true)
    expect(slashEscaped({ k: key })).toContain('and\\/slashes')
    expect(containsKey(`${slashEscaped({ k: 'another/value/entirely' })}\n{"next":1}`, forms)).toBe(false)
  })

  it('the `\\/` form of base64 too (round 1 of M4-P2): a base64 echo a server writes with each slash escaped', () => {
    const key = 'k?>?>?>?>?>?>?>?>?>'
    const forms = keyForms(key, '')
    const e = b64(key).replace(/=+$/, '')
    expect(e).toContain('/')
    expect(containsKey(`${JSON.stringify({ k: e }).replace(/\//g, '\\/')}\n{"next":1}`, forms)).toBe(true)
    expect(containsKey(`${JSON.stringify({ k: 'Zm9v/YmFy/YmF6' }).replace(/\//g, '\\/')}\n{"next":1}`, forms)).toBe(false)
  })

  it('only a printable, space-free key of 1 to 4096 characters is used', () => {
    for (const k of ['', 'a b', 'a\nb', 'caf\u00e9', 'x'.repeat(4097), null, 42]) expect(validKey(k)).toBe(false)
    expect(validKey('k-1_~')).toBe(true)
  })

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
    for (const hosts of [['10.0.0.1'], ['93.184.216.34'], ['localhost'], ['api.localhost'], ['169.254.169.254'], ['API.tool.example'], ['intranet'], ['a.example', 'a.example'], [], ['api.tool.example:8443'], ['api.tool.example/x']]) {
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
    const a = await connectorWorkerId(c, 'mcp:orders', 1)
    expect(a).toMatch(/^cn2-backoffice-[0-9a-f]{64}$/)
    expect(await connectorWorkerId(c, 'mcp:orders', 1)).toBe(a)
    expect(await connectorWorkerId({ ...c, source: `${c.source}\n` }, 'mcp:orders', 1)).not.toBe(a)
    expect(await connectorWorkerId({ ...c, id: 'other' }, 'mcp:orders', 1)).not.toBe(a)
  })

  it('and with the connection and its generation: one warm isolate never serves two connections, nor a connection\'s two generations; no name is spelled in the id', async () => {
    const base = await connectorWorkerId(c, 'mcp:orders', 1)
    expect(await connectorWorkerId(c, 'mcp:other', 1)).not.toBe(base)
    expect(await connectorWorkerId(c, 'mcp:orders', 2)).not.toBe(base)
    // The separators can't be forged into another pair: ('mcp:a', 12) and ('mcp:a1', 2) differ, so do the neighbours.
    expect(await connectorWorkerId(c, 'mcp:a', 12)).not.toBe(await connectorWorkerId(c, 'mcp:a1', 2))
    expect(base).not.toContain('orders')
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

  it('a tool list takes a description up to the shared cap, so one long description does not fail the whole list', () => {
    const t = { name: 'orders_search', description: 'd'.repeat(TOOL_TEXT_MAX.description), inputSchema: { type: 'object' }, mark: 'read' }
    expect(readToolList([t])).toEqual([t])
    expect(readToolList([{ ...t, description: `${t.description}d` }])).toBeNull()
  })
})
