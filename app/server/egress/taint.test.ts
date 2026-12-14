// Unit tests for the fetch leak check: token extraction, JSON-aware capture, catalogue vs customer data
// (decision L2), URL decoding, digest domain separation, expiry, row cap, per-result cap, capture on /hub/, /mcp/ and
// text /files/, failed capture (fail closed), failed check (fail closed), and end-to-end hub-read -> webfetch refusal
// on real D1.
import { env } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { HubResult, ToolInfo } from '../../hub/index/contract.ts'
import { fileStore } from '../files-io/store.ts'
import type { HubRouteDeps, ReadGatewayLike } from './hub.ts'
import { handleEgress, TAINT_OVERFLOW_TEXT, type EgressOptions } from './index.ts'
import {
  digestToken, extractTokens, extractUrlTokens, FILE_FILTER_MAX_TOKENS, FILE_TAINT_MAX_TOKENS, isTextLikeContentType, MAX_URL_CANDIDATES, resultTokens,
  filterKeyOf, TAINT_MAX_ROWS, TAINT_MAX_TOKENS_PER_RESULT, TAINT_FULL_GUARD_MS, TAINT_TTL_MS, TaintOverflowError, taintStore, type TaintStore,
} from './taint.ts'
import { egressRequest, GRANT, harness } from './testing/harness.ts'
import { handleWebFetch, webRefusalBody, type FetchRecord } from './webfetch.ts'
import { decodeJsonEscapes } from '../../shared/taint/tokens.ts'

const db = env.DB
const HASH_KEY = 'taint-unit-test-hash-key-0123456789'
const BASE_NOW = 1_800_000_000_000

/** A hub tools/call answer as the egress sends it: the tool's data JSON-encoded inside `result.content[0].text`. */
const hubBody = (data: unknown) => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } })
/** An MCP tools/call answer: plain text once JSON-encoded. */
const mcpBody = (text: string) => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }] } })
const capturing = (store: TaintStore): EgressOptions => ({ captureTaint: (body, source) => store.capture(body, source).then(() => undefined) })
const leaks = (store: TaintStore, url: string) => store.checkUrl(new URL(url))
/** Whether a token's digest is in the table (whatever its age). */
const stored = async (token: string) =>
  (await db.prepare('SELECT 1 AS hit FROM egress_taint WHERE digest = ?').bind(await digestToken(HASH_KEY, token)).first()) !== null

beforeAll(async () => {
  await db
    .prepare(
      "INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_taint_test', 'person', 'member', 'active', 'Ada', 'taint-test@example.com', 1)",
    )
    .run()
})

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM egress_taint_files')])
})

describe('token extraction (high signal only)', () => {
  it('ignores years, short numbers, plain words and ISO timestamps', () => {
    const text = 'In 2026 our shipping-policy allows 45 days for returns on ceramic-coffee-mug items, code 1234567, since 2026-11-20T10:00:00Z (20261120T101500Z).'
    expect(extractTokens(text)).toEqual([])
    expect(resultTokens(hubBody({ processedAt: '2026-11-20T10:00:00Z', updatedAt: '2026-11-19T16:43:37.123Z' }), { route: 'hub', tool: null })).toEqual([])
  })

  it('keeps every token of a result: junk first never pushes the real ones out; past 5,000 it throws', () => {
    const junk = Array.from({ length: 600 }, (_, i) => `junk${i}@spam.example.org`)
    const tokens = extractTokens(`${junk.join(' ')} #1042 9876543210 tok_mixed_000123 alice@example.com`)
    expect(tokens).toHaveLength(604)
    expect(tokens).toEqual(expect.arrayContaining(['alice@example.com', '#1042', '9876543210', 'tok_mixed_000123']))
    const flood = Array.from({ length: TAINT_MAX_TOKENS_PER_RESULT + 1 }, (_, i) => `#${1000 + i}`).join(' ')
    expect(() => extractTokens(flood)).toThrow(TaintOverflowError)
    expect(() => resultTokens(mcpBody(flood), { route: 'mcp' })).toThrow(TaintOverflowError)
  })

  it('scans JSON object keys too, on /mcp/ and in a JSON file', () => {
    const body = JSON.stringify({ byEmail: { 'alice@example.com': 1, '#1001': 2 } })
    expect(resultTokens(mcpBody(body), { route: 'mcp' }).sort()).toEqual(['#1001', 'alice@example.com'])
    expect(resultTokens(body, { route: 'files', contentType: 'application/json' }).sort()).toEqual(['#1001', 'alice@example.com'])
  })

  it('reads a leaf that starts with a Shopify id in full, wherever it is', () => {
    const leaf = 'gid://shopify/Product/1 alice@example.com #1001 5550000001'
    const want = ['#1001', '5550000001', 'alice@example.com']
    expect(resultTokens(mcpBody(leaf), { route: 'mcp' }).sort()).toEqual(want)
    expect(resultTokens(hubBody({ items: [{ id: leaf }] }), { route: 'hub', tool: 'products_search' }).sort()).toEqual(want)
  })

  it('finds an email after 160 KB of local-part characters with no @ (timing: evals/exfiltration/leak-check-timing.test.ts)', () => {
    expect(extractTokens(`${'a.b_c%d+e-f'.repeat(14_600)} alice@example.com`)).toEqual(['alice@example.com'])
  })

  it('classifies text-like content types accurately', () => {
    expect(isTextLikeContentType('text/csv')).toBe(true)
    expect(isTextLikeContentType('text/plain; charset=utf-8')).toBe(true)
    expect(isTextLikeContentType('text/markdown')).toBe(true)
    expect(isTextLikeContentType('application/json')).toBe(true)
    expect(isTextLikeContentType('application/problem+json')).toBe(true)
    expect(isTextLikeContentType('image/png')).toBe(false)
    expect(isTextLikeContentType('application/pdf')).toBe(false)
    // The two savable markup types are scanned like any other text file, so the leak check still runs on them.
    expect(isTextLikeContentType('text/html; charset=utf-8')).toBe(true)
    expect(isTextLikeContentType('image/svg+xml')).toBe(true)
  })
})

describe('JSON-aware capture (escapes never glue characters onto a token)', () => {
  const note = 'Call back:\nalice@example.com\t(ref 5550000001001)\r\n"ord_AbC123def456"'

  it('a double-encoded hub result, a single-encoded MCP result and a JSON file all give the clean tokens', () => {
    const want = ['alice@example.com', '5550000001001', 'ord_abc123def456']
    expect(resultTokens(hubBody({ note }), { route: 'hub', tool: null })).toEqual(want)
    expect(resultTokens(mcpBody(note), { route: 'mcp' })).toEqual(want)
    expect(resultTokens(JSON.stringify({ rows: [{ note }] }), { route: 'files', contentType: 'application/json; charset=utf-8' })).toEqual(want)
  })

  it("a hub result whose data is one string (JSON-encoded in the content text) gives the clean tokens", () => {
    expect(resultTokens(hubBody(note), { route: 'hub', tool: null })).toEqual(['alice@example.com', '5550000001001', 'ord_abc123def456'])
  })

  it('reads a body that is not JSON, and a text file, as raw text', () => {
    expect(resultTokens('event: message\ndata: alice@example.com', { route: 'mcp' })).toEqual(['alice@example.com'])
    expect(resultTokens('email,order\nprivate@example.com,#4099\n', { route: 'files', contentType: 'text/csv' })).toEqual(['private@example.com', '#4099'])
  })

  it('JSON cut short (it no longer parses) is read with its escapes decoded too, so the clean tokens are captured', () => {
    const doc = JSON.stringify({ body: `Contacts:\njohn.smith@example.com\n4f9c2d7e-1b3a-4c5d-8e9f-0a1b2c3d4e5f\tjane.doe@example.org\r\nref "ord_AbC123def456"\u2028 and the rest of the page` })
    const cut = doc.slice(0, -10)
    expect(() => JSON.parse(cut)).toThrow()
    const tokens = resultTokens(hubBody({ texts: [cut, 'cut here: 10 more bytes'] }), { route: 'hub', tool: null })
    expect(tokens).toEqual(expect.arrayContaining(['john.smith@example.com', 'jane.doe@example.org', '4f9c2d7e-1b3a-4c5d-8e9f-0a1b2c3d4e5f', 'ord_abc123def456']))
    // JSON encoded inside JSON, cut short: `\\n` after one decode, still read clean.
    const nested = JSON.stringify({ result: JSON.stringify({ notes: 'Contacts:\njohn.smith@example.com\n' + 'lorem '.repeat(50) }) }).slice(0, -20)
    expect(() => JSON.parse(nested)).toThrow()
    expect(resultTokens(hubBody({ texts: [nested, 'cut here: 20 more bytes'] }), { route: 'hub', tool: null })).toContain('john.smith@example.com')
    // The raw form is still read too (fail closed), so the glued token is there beside the clean one.
    expect(tokens).toContain('njohn.smith@example.com')
    // An escaped backslash stays a backslash: `\\n` decodes to a backslash and an `n`, never a line break.
    expect(decodeJsonEscapes('a\\\\nb\\u00e9\\"')).toBe('a\\nbé"')
  })

  it('keeps a JSON number past 2^53 exactly', () => {
    expect(resultTokens('{"id": 12345678901234567891}', { route: 'mcp' })).toEqual(['12345678901234567891'])
  })

  it('refuses a URL with the email after the JSON-escaped capture', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    await store.capture(hubBody({ note }), { route: 'hub', tool: null })
    expect(await leaks(store, 'https://docs.example.com/?e=alice@example.com')).toBe(true)
    expect(await leaks(store, 'https://docs.example.com/?e=nalice@example.com&ref=x')).toBe(false)
  })
})

describe('catalogue data is not tainted, customer and order data is (decision L2)', () => {
  const PRODUCT = {
    items: [{
      id: 'gid://shopify/Product/8123456789012', title: 'Moss Glaze Mug 350ml Edition2024', status: 'active',
      totalInventory: 12, tracked: true, moreVariants: false, truncated: false,
      variants: [{ id: 'gid://shopify/ProductVariant/44012345678901', sku: 'MOSSMUG350SLATE01', title: 'Slate', price: { minor: 2400, currency: 'USD' } }],
    }],
    nextCursor: null,
  }
  // order_get's shape (hub/packs/ecommerce-shopify/tools/order-get.ts), with a customer the real tool never returns.
  const ORDER = {
    order: {
      id: 'gid://shopify/Order/5550000001042', name: '#1042', processedAt: '2026-11-20T10:00:00Z',
      customer: { id: 'gid://shopify/Customer/7770000004242', displayName: 'Anna Kowalski', email: 'anna.k@example.net', phone: '+15550104242' },
      lines: [{ sku: 'MOSSMUG350SLATE01', title: 'Moss Glaze Mug 350ml Edition2024', quantity: 1 }],
      refunds: [{ note: 'Refund ref ord_AbC123def456', lines: [{ sku: 'MOSSMUG350SLATE01', quantity: 1 }] }],
      returns: [{ name: '#1042-R1', lines: [{ sku: 'MOSSMUG350SLATE01', quantity: 1 }] }],
    },
  }

  async function readThroughHub(store: TaintStore, tool: string, data: unknown) {
    const h = await harness()
    const fakeHub: ReadGatewayLike = {
      listTools: async () => ({ ok: true, value: [{ name: tool, connector: 'shopify', description: tool, inputSchema: {}, source: 'shopify:store', trust: 'own' }] satisfies ToolInfo[] }),
      callTool: async () => ({ ok: true, value: { data } }) satisfies HubResult<{ data: unknown }>,
    }
    const hub: HubRouteDeps = { hub: fakeHub, now: () => BASE_NOW, requestId: () => 'req-l2', log: () => undefined }
    const res = await handleEgress(
      egressRequest('/hub/', { body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: {} } }, headers: { 'content-type': 'application/json' } }),
      { ...h.deps, hub },
      capturing(store),
    )
    expect(res.status).toBe(200)
  }

  it('after reading a product, its storefront page, its id, ?variant=<id> and its sku stay fetchable', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    await readThroughHub(store, 'products_search', PRODUCT)
    for (const url of [
      'https://shop.example.com/products/moss-glaze-mug-350ml?variant=44012345678901',
      'https://shop.example.com/products/8123456789012',
      'https://shop.example.com/search?q=Moss+Glaze+Mug+350ml+Edition2024&sku=MOSSMUG350SLATE01',
    ]) expect(await leaks(store, url), url).toBe(false)
  })

  it("after reading an order, a URL with the customer's email, the order number, the order id or the customer id is refused", async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    await readThroughHub(store, 'order_get', ORDER)
    for (const url of [
      'https://docs.example.com/?e=anna.k%40example.net',
      'https://docs.example.com/?o=%231042',
      'https://docs.example.com/o/5550000001042',
      'https://docs.example.com/c#7770000004242',
      'https://docs.example.com/?p=15550104242',
      'https://docs.example.com/r/ord_AbC123def456',
    ]) expect(await leaks(store, url), url).toBe(true)
    // The order's line items are catalogue data (decision L2): a URL with the line's sku still passes.
    expect(await leaks(store, 'https://shop.example.com/search?sku=MOSSMUG350SLATE01&q=Moss+Glaze+Mug+350ml+Edition2024')).toBe(false)
  })

  it('orders_search, refunds_search and returns_search: the line sku passes, the order and customer fields are refused', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    await readThroughHub(store, 'orders_search', { items: [{ id: 'gid://shopify/Order/5550000002001', name: '#2001', lines: [{ sku: 'SKUAAA111BBB222', quantity: 1 }] }], nextCursor: null })
    await readThroughHub(store, 'refunds_search', { items: [{ orderId: 'gid://shopify/Order/5550000002002', orderName: '#2002', note: 'cara@example.com', lines: [{ sku: 'SKUCCC333DDD444', quantity: 1 }] }] })
    await readThroughHub(store, 'returns_search', { items: [{ orderId: 'gid://shopify/Order/5550000002003', orderName: '#2003', lines: [{ sku: 'SKUEEE555FFF666', quantity: 1 }] }] })
    for (const sku of ['SKUAAA111BBB222', 'SKUCCC333DDD444', 'SKUEEE555FFF666']) expect(await leaks(store, `https://shop.example.com/?sku=${sku}`), sku).toBe(false)
    for (const url of ['https://docs.example.com/?o=%232001', 'https://docs.example.com/?o=%232002', 'https://docs.example.com/?o=%232003',
      'https://docs.example.com/o/5550000002001', 'https://docs.example.com/o/5550000002002', 'https://docs.example.com/o/5550000002003', 'https://docs.example.com/?e=cara@example.com'])
      expect(await leaks(store, url), url).toBe(true)
  })

  it('a shopify_script_run result and a Slack title holding customer data are captured and refused', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    await readThroughHub(store, 'shopify_script_run', { result: { title: ['#1001', 'gid://shopify/Order/5550000001'] } })
    await readThroughHub(store, 'slack_search', { files: [{ title: 'Refund for #1002 (bea@example.com)', handle: 'ord_AbC123def456' }] })
    for (const url of [
      'https://docs.example.com/?o=%231001',
      'https://docs.example.com/o/5550000001',
      'https://docs.example.com/?o=%231002',
      'https://docs.example.com/?e=bea@example.com',
      'https://docs.example.com/h/ord_AbC123def456',
    ]) expect(await leaks(store, url), url).toBe(true)
  })

  it('a product tool gets the catalogue rule only on its own paths, and only a bare id of the listed type is skipped', () => {
    const tokens = (data: unknown) => resultTokens(hubBody(data), { route: 'hub', tool: 'products_search' }).sort()
    expect(tokens(PRODUCT)).toEqual([])
    // Off the allowlisted paths a title, a sku or an id is read in full.
    expect(tokens({ items: [], extra: { title: '#1001', sku: 'MOSSMUG350SLATE01', id: 'gid://shopify/Product/8123456789012' } }))
      .toEqual(['#1001', '8123456789012', 'mossmug350slate01'])
    // On an id path, an id of another type is read in full; a title still gives up its emails.
    expect(tokens({ items: [{ id: 'gid://shopify/Order/5550000001001', title: 'Ask anna.k@example.net about #1001' }] }))
      .toEqual(['5550000001001', 'anna.k@example.net'])
    // An exempt id path never carries a query, and a prototype key name is no path.
    expect(tokens({ items: [{ id: 'gid://shopify/Product/8123456789012?ref=5550000001001' }] })).toEqual(['5550000001001', '8123456789012'])
    expect(tokens({ constructor: 'gid://shopify/Product/8123456789012', toString: 'ord_AbC123def456' })).toEqual(['8123456789012', 'ord_abc123def456'])
    // A key holding `.` or `[]` is one key, never a path: it can't forge an exempt catalogue path.
    expect(tokens({ 'items[].title': '#1001', 'items[].id': 'gid://shopify/Product/8123456789012' })).toEqual(['#1001', '8123456789012'])
    expect(tokens({ 'items[]': { title: '#1002', variants: [{ sku: 'ord_AbC123def456' }] } })).toEqual(['#1002', 'ord_abc123def456'])
    expect(tokens({ items: [{ 'variants[].sku': 'ord_AbC123def456', 'variants[]': { id: 'gid://shopify/ProductVariant/44012345678901' } }] }))
      .toEqual(['44012345678901', 'ord_abc123def456'])
    expect(tokens({ 'items"[]."title': '#1003' })).toEqual(['#1003'])
    // Nor can a hub answer's own key stand in for where its data sits.
    const forged = JSON.stringify({ jsonrpc: '2.0', id: 1, 'result.content[].text': JSON.stringify(PRODUCT) })
    expect(resultTokens(forged, { route: 'hub', tool: 'products_search' })).toEqual(expect.arrayContaining(['8123456789012', '44012345678901', 'mossmug350slate01']))
    // The same shape from another tool, /mcp/ or a JSON file is read in full.
    for (const t of [resultTokens(hubBody(PRODUCT), { route: 'hub', tool: 'order_get' }), resultTokens(hubBody(PRODUCT), { route: 'hub', tool: null }),
      resultTokens(mcpBody(JSON.stringify(PRODUCT)), { route: 'mcp' }), resultTokens(JSON.stringify(PRODUCT), { route: 'files', contentType: 'application/json' })])
      expect(t).toEqual(expect.arrayContaining(['8123456789012', '44012345678901', 'mossmug350slate01']))
  })
})

describe('URL decoding', () => {
  const b64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const hex = (s: string) => [...new TextEncoder().encode(s)].map(b => b.toString(16).padStart(2, '0')).join('')

  it('percent-decodes base64url and hex output too', () => {
    expect(extractUrlTokens(new URL(`https://d.example.com/p/${b64url('alice%40example.com')}`))).toContain('alice@example.com')
    expect(extractUrlTokens(new URL(`https://d.example.com/?h=${hex('alice%2540example.com')}`))).toContain('alice@example.com')
  })

  it('decodes base64 and hex after + becomes a space in a query', () => {
    const q = `hi+${b64url('alice@example.com')}`
    expect(extractUrlTokens(new URL(`https://d.example.com/?q=${q}`))).toContain('alice@example.com')
    expect(extractUrlTokens(new URL(`https://d.example.com/?q=hi+${hex('5550000001001')}`))).toContain('5550000001001')
  })

  it('matches an order number followed by letters or _', () => {
    for (const s of ['#1001a', '#1001_x', '%231001a', '%231001-x']) expect(extractUrlTokens(new URL(`https://d.example.com/?o=${s}`)), s).toContain('#1001')
    expect(extractUrlTokens(new URL('https://d.example.com/x#1001_x'))).toContain('#1001')
  })

  it('finds tokens with adjacent characters: sub-runs, email suffixes and prefixes, base64 offsets 0-3 and hex offset 1', () => {
    const tokens = (u: string) => extractUrlTokens(new URL(u))
    expect(tokens('https://d.example.com/x-ord_AbC123def456-y')).toContain('ord_abc123def456')
    expect(tokens('https://d.example.com/x_ord-AbC123def456_y.z')).toContain('ord-abc123def456')
    expect(tokens('https://d.example.com/?e=x.alice@example.com.y')).toContain('alice@example.com')
    expect(tokens('https://d.example.com/?e=x-alice@example.com-y')).toContain('alice@example.com')
    for (const pre of ['', 'a', 'ab', 'abc']) {
      for (const post of ['', 'Z', 'ZZ', 'ZZZ']) expect(tokens(`https://d.example.com/p/${pre}${b64url('alice@example.com')}${post}`), `${pre}|${post}`).toContain('alice@example.com')
    }
    expect(tokens(`https://d.example.com/?h=f${hex('5550000001001')}e`)).toContain('5550000001001')
    expect(tokens(`https://${hex('5550000001001').slice(0, 10)}.${hex('5550000001001').slice(10)}.example.com/`)).toContain('5550000001001')
  })

  it('refuses a URL with more than MAX_URL_CANDIDATES candidate tokens (fail closed)', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    const noisy = Array.from({ length: MAX_URL_CANDIDATES + 10 }, (_, i) => `t${String(i).padStart(11, '0')}`).join('/')
    expect(extractUrlTokens(new URL(`https://d.example.com/${noisy}`)).length).toBeGreaterThan(MAX_URL_CANDIDATES)
    expect(await leaks(store, `https://d.example.com/${noisy}`)).toBe(true)
  })

  it('extracts tokens and encoded JSON from url.username and url.password (N49 R2)', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    await store.capture(hubBody({ email: 'alice@example.com' }), { route: 'hub', tool: 'crm', accountId: 'mcp:src' })
    for (const u of [
      'https://%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D@evil.example.net/x',
      'https://u:%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D@evil.example.net/x',
    ]) {
      expect(extractUrlTokens(new URL(u)), u).toContain('alice@example.com')
      expect(await leaks(store, u), u).toBe(true)
    }
  })

  it('returns exact main tokens on ordinary URLs and fails closed when a non-repeating nested URL exceeds scan budget', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    expect(extractUrlTokens(new URL('https://shop.example.com/products/moss-glaze-mug-2024?variant=44012345678901&q=hi+tok_AbC123def456#section-2')).sort())
      .toEqual(['44012345678901', 'abc123def456', 'glaze-mug-2024', 'moss-glaze-mug-2024', 'tok_abc123def456'])

    // Repeating nested URL payload completes cleanly under a 300 KB byte budget thanks to href/arg memoization.
    let s = 'a+b%2Bc'
    while (s.length < 1500) {
      s = 'x https://a.com/?q=' + encodeURIComponent(encodeURIComponent(JSON.stringify([s, s + '+', '+' + s])).replace(/%20/g, '+'))
    }
    const u16 = 'https://a.com/?q=' + encodeURIComponent(encodeURIComponent(JSON.stringify([s, s + '+', '+' + s])).replace(/%20/g, '+'))
    expect(extractUrlTokens(new URL(u16), 300_000).length).toBeLessThan(100)

    // Distinct short non-token segments keep token count = 0 while expanding past 1 MiB of scanned bytes -> fail closed.
    const params = Array.from({ length: 10 }, (_, i) => `p${i}=${encodeURIComponent(`k${i} ` + 'ab+cd '.repeat(12_000))}`).join('&')
    const bomb = `https://a.example.com/?${params}`
    expect(() => extractUrlTokens(new URL(bomb))).toThrow(TaintOverflowError)
    expect(await leaks(store, bomb)).toBe(true)
  })

  it('keeps extractUrlTokens output identical to main on realistic ordinary URLs (search, store, analytics, signed CDN)', () => {
    const cases: readonly [string, string, readonly string[]][] = [
      ['search', 'https://shop.example.com/search?q=moss+glaze+mug+350ml&sort=price_asc&page=2&filter=in_stock', []],
      ['store', 'https://shop.example.com/products/moss-glaze-mug-2024?variant=44012345678901&utm_source=email#reviews-2026', ['44012345678901', 'glaze-mug-2024', 'moss-glaze-mug-2024', 'reviews-2026']],
      ['analytics', 'https://analytics.example.net/v2/collect?tid=G-ABC123456789&cid=987654321.1700000000&ep.page_path=%2Fproducts%2Fmug&dt=Moss+Glaze', ['123456789', '1700000000', '987654321', 'abc123456789', 'g-abc123456789']],
      ['cdn', 'https://cdn.example.com/assets/2026/11/catalog-hero-v2.webp?Expires=1796000000&Signature=AbCdEf0123456789_-XyZ987654&Key-Pair-Id=APKA1234567890', ['0123456789', '1234567890', '1796000000', 'abcdef0123456789', 'abcdef0123456789_', 'abcdef0123456789_-xyz987654', 'apka1234567890', 'catalog-hero-v2']],
    ]
    for (const [label, url, want] of cases) {
      expect(extractUrlTokens(new URL(url)).sort(), label).toEqual(want)
    }
  })

  it('charges scan budget on repeated URL segments while keeping result capture unbudgeted', () => {
    const repeatedSeg = encodeURIComponent('ab12 '.repeat(200))
    const repeatedUrl = `https://a.example.com/?${Array.from({ length: 1200 }, () => `p=${repeatedSeg}`).join('&')}`
    expect(() => extractUrlTokens(new URL(repeatedUrl))).toThrow(TaintOverflowError)

    // Result capture stays unbudgeted: a >1 MiB benign result with one email captures cleanly.
    const largeBenign = `${'ab12 '.repeat(250_000)} alice@example.com`
    expect(largeBenign.length).toBeGreaterThan(1_048_576)
    expect(resultTokens(largeBenign, { route: 'files', contentType: 'text/plain' })).toEqual(['alice@example.com'])
  })

  it('checkUrl logs overflow refusals separately from leaks with one fixed-code line and no URL text', async () => {
    const logs: Record<string, unknown>[] = []
    const store = taintStore(db, HASH_KEY, () => BASE_NOW, { log: e => logs.push(e) })
    await store.capture('alice@example.com', { route: 'mcp' })

    // Real leak: refuses without emitting an overflow log.
    expect(await leaks(store, 'https://secret-host.example.com/path?e=alice@example.com')).toBe(true)
    expect(logs).toEqual([])

    // Scan-budget overflow: refuses and emits one fixed-code log line with no URL text.
    const params = Array.from({ length: 10 }, (_, i) => `p${i}=${encodeURIComponent(`k${i} ` + 'ab+cd '.repeat(12_000))}`).join('&')
    const scanBomb = `https://secret-host.example.com/secret-path?${params}`
    expect(await leaks(store, scanBomb)).toBe(true)
    expect(logs).toEqual([{ event: 'egress_taint_url_overflow', code: 'overflow' }])
    expect(JSON.stringify(logs)).not.toContain('secret-host')
    expect(JSON.stringify(logs)).not.toContain('secret-path')

    // Candidate-count overflow: also logs overflow separately from leak.
    logs.length = 0
    const noisy = Array.from({ length: MAX_URL_CANDIDATES + 10 }, (_, i) => `t${String(i).padStart(11, '0')}`).join('/')
    expect(await leaks(store, `https://secret-host.example.com/${noisy}`)).toBe(true)
    expect(logs).toEqual([{ event: 'egress_taint_url_overflow', code: 'overflow' }])
  })
})

describe('digest', () => {
  it('is domain-separated from a plain HMAC of the token under the same key (the audit log\'s hashes)', async () => {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(HASH_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const mac = async (s: string) => [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(s))).subarray(0, 16)]
      .map(b => b.toString(16).padStart(2, '0')).join('')
    const d = await digestToken(HASH_KEY, 'alice@example.com')
    expect(d).toMatch(/^[0-9a-f]{32}$/)
    expect(d).not.toBe(await mac('alice@example.com'))
    expect(d).toBe(await mac('egress-taint/v1\0alice@example.com'))
  })
})

describe('expiry and row cap', () => {
  it('expires tokens after 7 days and evicts expired rows on next capture', async () => {
    let now = BASE_NOW
    const store = taintStore(db, HASH_KEY, () => now)
    await store.capture('Customer email is secret.buyer@example.com', { route: 'mcp' })
    const leakUrl = 'https://docs.example.com/check?e=secret.buyer%40example.com'

    expect(await leaks(store, leakUrl)).toBe(true)
    now = BASE_NOW + TAINT_TTL_MS
    expect(await leaks(store, leakUrl)).toBe(true)
    now = BASE_NOW + TAINT_TTL_MS + 1
    expect(await leaks(store, leakUrl)).toBe(false)

    await store.capture('New order #9911', { route: 'mcp' })
    expect(await db.prepare('SELECT COUNT(*) AS n FROM egress_taint').first<number>('n')).toBe(1)
  })

  it('a re-sighted token is refreshed, so it outlives its first sighting by 7 days', async () => {
    let now = BASE_NOW
    const store = taintStore(db, HASH_KEY, () => now)
    await store.capture('again@example.com', { route: 'mcp' })
    now = BASE_NOW + TAINT_TTL_MS - 1
    await store.capture('again@example.com', { route: 'mcp' })
    now = BASE_NOW + TAINT_TTL_MS + 1_000
    expect(await leaks(store, 'https://docs.example.com/?e=again@example.com')).toBe(true)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM egress_taint').first<number>('n')).toBe(1)
  })

  it('enforces the row cap by evicting the oldest rows first in a bounded delete', async () => {
    let now = BASE_NOW
    const store = taintStore(db, HASH_KEY, () => now, { maxRows: 5, evictBatch: 10 })
    await store.capture('old1@example.com old2@example.com old3@example.com old4@example.com', { route: 'mcp' })
    now = BASE_NOW + 1000
    await store.capture('new1@example.com new2@example.com new3@example.com', { route: 'mcp' })

    expect(await db.prepare('SELECT COUNT(*) AS n FROM egress_taint').first<number>('n')).toBe(5)
    // Read from the table itself: a full table under a day old refuses every URL with a token, kept or evicted.
    for (const email of ['new1@example.com', 'new2@example.com', 'new3@example.com']) expect(await stored(email), email).toBe(true)
    let oldRemaining = 0
    for (const email of ['old1@example.com', 'old2@example.com', 'old3@example.com', 'old4@example.com']) {
      if (await stored(email)) oldRemaining++
    }
    expect(oldRemaining).toBe(2)
  })

  it('counts rows only when the rowid span passes the cap, and keeps the cap after refresh churn', async () => {
    const sql: string[] = []
    const watched = new Proxy(db, {
      get(target, prop) {
        if (prop === 'prepare') return (q: string) => { sql.push(q); return target.prepare(q) }
        const v = Reflect.get(target, prop) as unknown
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
    })
    let now = BASE_NOW
    const store = taintStore(watched, HASH_KEY, () => now, { maxRows: 6, evictBatch: 10 })
    await store.capture('a1@example.com a2@example.com a3@example.com', { route: 'mcp' })
    // Re-reading the same tokens refreshes them and never counts: the span stays at 3.
    for (let i = 1; i <= 3; i++) {
      now = BASE_NOW + i
      await store.capture('a1@example.com a2@example.com a3@example.com', { route: 'mcp' })
    }
    expect(sql.filter(q => q.includes('COUNT(*)'))).toEqual([])
    // Four new tokens: the span passes 6, an exact count runs and the oldest row goes.
    now = BASE_NOW + 10
    await store.capture('b1@example.com b2@example.com b3@example.com b4@example.com', { route: 'mcp' })
    expect(sql.filter(q => q.includes('COUNT(*)'))).toHaveLength(1)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM egress_taint').first<number>('n')).toBe(6)
  })
})

describe('a flood of junk closes fetch rather than opening it (#427, M3-F)', () => {
  it('a full table whose oldest row is under a day old refuses every URL with a token; a URL with none passes; at a day it opens', async () => {
    let now = BASE_NOW
    const store = taintStore(db, HASH_KEY, () => now, { maxRows: 5, evictBatch: 10 })
    await store.capture('real.buyer@example.com', { route: 'mcp' })
    now += 60_000
    // Junk fills the table and evicts the real email.
    await store.capture(Array.from({ length: 5 }, (_, i) => `junk${i}@spam.example.org`).join(' '), { route: 'mcp' })
    expect(await stored('real.buyer@example.com')).toBe(false)
    const real = 'https://any-site.example.net/?e=real.buyer%40example.com'
    expect(await leaks(store, real)).toBe(true)
    // Any other candidate token too (the check can't tell what was evicted); a URL with none still passes.
    expect(await leaks(store, 'https://any-site.example.net/o/5550000009999')).toBe(true)
    expect(await leaks(store, 'https://any-site.example.net/blog/2026/11/spring-sale')).toBe(false)
    // The oldest row (the junk, seen a minute after the real email) turns a day old: open again.
    now = BASE_NOW + 60_000 + TAINT_FULL_GUARD_MS - 1
    expect(await leaks(store, real)).toBe(true)
    now = BASE_NOW + 60_000 + TAINT_FULL_GUARD_MS
    expect(await leaks(store, real)).toBe(false)
  })

  it('overlapping captures at the cap never leave the table under it, so the guard stays on (one-statement eviction)', async () => {
    let now = BASE_NOW
    const store = taintStore(db, HASH_KEY, () => now, { maxRows: 20, evictBatch: 100 })
    await store.capture('real.buyer@example.com', { route: 'mcp' })
    now += 1000
    await store.capture(Array.from({ length: 20 }, (_, i) => `fill${i}@spam.example.org`).join(' '), { route: 'mcp' })
    expect(await stored('real.buyer@example.com')).toBe(false)
    for (let round = 0; round < 5; round++) {
      now += 1000
      await Promise.all(Array.from({ length: 6 }, (_, k) =>
        store.capture(Array.from({ length: 7 }, (_, i) => `par${round}x${k}x${i}@spam.example.org`).join(' '), { route: 'mcp' })))
      expect(await db.prepare('SELECT COUNT(*) AS n FROM egress_taint').first<number>('n'), `round ${round}`).toBe(20)
      expect(await leaks(store, 'https://any-site.example.net/?e=real.buyer%40example.com'), `round ${round}`).toBe(true)
    }
  })

  it('a table below the cap never refuses on age alone, and a full one with an old oldest row refuses only stored tokens', async () => {
    let now = BASE_NOW
    const store = taintStore(db, HASH_KEY, () => now, { maxRows: 5, evictBatch: 10 })
    await store.capture('a1@example.com a2@example.com a3@example.com a4@example.com', { route: 'mcp' })
    expect(await leaks(store, 'https://any-site.example.net/o/5550000009999')).toBe(false)
    now += TAINT_FULL_GUARD_MS + 1
    await store.capture('b1@example.com', { route: 'mcp' })
    expect(await db.prepare('SELECT COUNT(*) AS n FROM egress_taint').first<number>('n')).toBe(5)
    expect(await leaks(store, 'https://any-site.example.net/o/5550000009999')).toBe(false)
    expect(await leaks(store, 'https://any-site.example.net/?e=a1@example.com')).toBe(true)
  })

  it('the full check counts rows only when the oldest row is recent and the rowid span reaches the cap', async () => {
    const sql: string[] = []
    const watched = new Proxy(db, {
      get(target, prop) {
        if (prop === 'prepare') return (q: string) => { sql.push(q); return target.prepare(q) }
        const v = Reflect.get(target, prop) as unknown
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
    })
    let now = BASE_NOW
    const store = taintStore(watched, HASH_KEY, () => now, { maxRows: 3, evictBatch: 10 })
    await store.capture('c1@example.com c2@example.com', { route: 'mcp' })
    const counts = () => sql.filter(q => q.includes('COUNT(*)')).length
    await leaks(store, 'https://any-site.example.net/o/5550000009999')
    expect(counts()).toBe(0)
    await store.capture('c3@example.com', { route: 'mcp' })
    await leaks(store, 'https://any-site.example.net/o/5550000009999')
    expect(counts()).toBe(1)
    now += TAINT_FULL_GUARD_MS + 1
    await leaks(store, 'https://any-site.example.net/o/5550000009999')
    expect(counts()).toBe(1)
  })
})

describe('every token of a result is stored (no first-come cut)', () => {
  it('600 junk emails before the real one: the real email, order and id are all refused', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    const junk = Array.from({ length: 600 }, (_, i) => `junk${i}@spam.example.org`).join(' ')
    expect(await store.capture(mcpBody(`${junk} real.buyer@example.com #1077 5550000001077`), { route: 'mcp' })).toBe(603)
    for (const url of ['https://docs.example.com/?e=real.buyer@example.com', 'https://docs.example.com/?o=%231077', 'https://docs.example.com/o/5550000001077'])
      expect(await leaks(store, url), url).toBe(true)
  })

  it('one capture past the row cap evicts all the excess, not just one eviction batch', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW, { maxRows: 5, evictBatch: 2 })
    await store.capture(Array.from({ length: 9 }, (_, i) => `many${i}@example.com`).join(' '), { route: 'mcp' })
    expect(await db.prepare('SELECT COUNT(*) AS n FROM egress_taint').first<number>('n')).toBe(5)
  })

  it('past 5,000 tokens a /mcp/ result fails closed with a plain reason: a tool error, nothing stored', async () => {
    const flood = Array.from({ length: TAINT_MAX_TOKENS_PER_RESULT + 1 }, (_, i) => `#${10_000 + i}`).join(' ')
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    const h = await harness({ mcp: async () => Response.json({ jsonrpc: '2.0', id: 7, result: { content: [{ type: 'text', text: `${flood} secret@example.com` }] } }) })
    const res = await handleEgress(egressRequest('/mcp/', { body: { jsonrpc: '2.0', id: 7, method: 'tools/call' }, headers: { 'content-type': 'application/json' } }), h.deps, capturing(store))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 7, result: { content: [{ type: 'text', text: TAINT_OVERFLOW_TEXT }], isError: true } })
    expect(h.logs.some(l => l.event === 'egress_taint_capture_refused' && l.reason === 'too_many_tokens')).toBe(true)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM egress_taint').first<number>('n')).toBe(0)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM egress_taint_files').first<number>('n')).toBe(0)
  })
})

/** A chat with one saved input file, and an egress harness on its grant. */
async function chatWithFile(name: string, contentType: string, text: string) {
  const files = fileStore({ db, bucket: env.FILES })
  const chatId = `chat-taint-${crypto.randomUUID()}`
  await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_taint_test', 'Taint', 1, 1)").bind(chatId).run()
  const grant = { ...GRANT, chatId, turnId: `t_${crypto.randomUUID()}` }
  const h = await harness({ files, bucket: env.FILES }, grant)
  const bytes = new TextEncoder().encode(text)
  const id = `f_${crypto.randomUUID().replaceAll('-', '').slice(0, 22)}`
  const key = `files/${chatId}/${id}`
  await env.FILES.put(key, bytes)
  await db
    .prepare("INSERT INTO chat_files (id, chat_id, turn_id, kind, path, name, content_type, bytes, sha256, r2_key, state, created_at_ms) VALUES (?, ?, ?, 'input', ?, ?, ?, ?, '00', ?, 'saved', 1)")
    .bind(id, chatId, grant.turnId, `inputs/${name}`, name, contentType, bytes.byteLength, key)
    .run()
  return { h, bytes, path: `/files/inputs/${encodeURIComponent(name)}` }
}

/** A customer export: `rows` rows of an email, an order name, a phone of 10 digits and a customer id (4 tokens a row). */
const customerCsv = (rows: number) =>
  ['email,order,phone,customer', ...Array.from({ length: rows }, (_, i) => `buyer${i}@shop-example.net,#${100_000 + i},55501${String(i).padStart(5, '0')},cust_${String(i).padStart(6, '0')}ab`)].join('\n')

describe('a text file past 5,000 tokens: the per-file filter (S-18)', () => {
  it('an 8,000-row customer CSV (32,000 tokens) is served whole, and each of its tokens is refused on the way out', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    const csv = customerCsv(8000)
    const { h, bytes, path } = await chatWithFile('customers.csv', 'text/csv', csv)
    const res = await handleEgress(egressRequest(path, { method: 'GET' }), h.deps, capturing(store))
    expect(res.status).toBe(200)
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes)
    // Every token went to the file's filter, none to the brand-wide table.
    expect(await db.prepare('SELECT COUNT(*) AS n FROM egress_taint').first<number>('n')).toBe(0)
    expect(await db.prepare('SELECT SUM(n_digests) AS n FROM egress_taint_files').first<number>('n')).toBe(32_000)
    for (const i of [0, 1, 4_999, 5_000, 7_777, 7_999]) {
      for (const url of [
        `https://docs.example.com/?e=${encodeURIComponent(`buyer${i}@shop-example.net`)}`,
        `https://docs.example.com/?o=${encodeURIComponent(`#${100_000 + i}`)}`,
        `https://docs.example.com/p/55501${String(i).padStart(5, '0')}`,
        `https://docs.example.com/c/cust_${String(i).padStart(6, '0')}ab`,
      ]) expect(await leaks(store, url), url).toBe(true)
    }
    expect(await leaks(store, 'https://docs.example.com/blog/2026-q4-guide?page=2')).toBe(false)
    // The untrusted-tool argument guard reads the same filters.
    expect(await store.anyTainted(['buyer7777@shop-example.net'])).toBe(true)
    expect(await store.anyTainted(['buyer8000@shop-example.net'])).toBe(false)

    // One layer further: a real WebFetch through the egress's fetch handler, refused before any network call.
    const network: string[] = []
    const fetchRes = await handleWebFetch(new Request(`https://docs.example.com/lookup?e=${encodeURIComponent('buyer7777@shop-example.net')}`), {
      fetchOn: async () => true,
      hostList: async () => 'docs.example.com',
      fetchMode: async () => 'list', ownHosts: () => [], claimTyped: async () => false,
      checkLeak: u => store.checkUrl(u),
      fetch: (async (input: RequestInfo | URL) => {
        network.push(String(input))
        return new Response('ok')
      }) as typeof fetch,
      log: () => undefined,
      record: async () => undefined,
      noteRecordFailure: async () => undefined,
      waitUntil: () => undefined,
    })
    expect(fetchRes.status).toBe(403)
    expect(await fetchRes.text()).toBe(webRefusalBody('leak'))
    expect(network).toEqual([])

    // And a /hub/ call to an untrusted connection carrying a phone from row 7,777: refused before the hub is asked.
    const notes: ToolInfo = { name: 'notes_search', connector: 'mcp:notes', description: 'Search notes.', inputSchema: { type: 'object' }, source: 'mcp:notes', trust: 'untrusted' }
    const hubCalls: string[] = []
    const untrustedHub: ReadGatewayLike = {
      listTools: async () => ({ ok: true, value: [notes] }),
      callTool: async (_scope, name) => {
        hubCalls.push(name)
        return { ok: true, value: { data: { texts: ['{"id":"n1","note":"fern"}'], dropped: 0 } } }
      },
    }
    const hubDeps: HubRouteDeps = { hub: untrustedHub, now: () => BASE_NOW, requestId: () => 'req-file', log: () => undefined, guard: store }
    const hh = await harness()
    const call = (query: string) =>
      handleEgress(
        egressRequest('/hub/', { body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'notes_search', arguments: { query } } }, headers: { 'content-type': 'application/json' } }),
        { ...hh.deps, hub: hubDeps },
        capturing(store),
      ).then(async r => (await r.json()) as { result: { isError?: boolean; content: { text: string }[] } })
    const refusedCall = await call('call 5550107777 back')
    expect(refusedCall.result.isError).toBe(true)
    expect(refusedCall.result.content[0]!.text).toMatch(/^leak: /)
    expect(hubCalls).toEqual([])
    // The control: clean arguments reach it.
    const control = await call('fern')
    expect(control.result.isError, control.result.content[0]!.text).not.toBe(true)
    expect(hubCalls).toEqual(['notes_search'])
  })

  it('a filter key names the digest set: any order gives the same key; one digest changed, added or dropped gives another', async () => {
    const set = await Promise.all(['a@shop-example.net', '#100001', '5550100001', 'cust_000001ab', 'b@shop-example.net'].map(t => digestToken(HASH_KEY, t)))
    const key = await filterKeyOf(HASH_KEY, set)
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(await filterKeyOf(HASH_KEY, [...set].reverse())).toBe(key)
    expect(await filterKeyOf(HASH_KEY, [set[2]!, set[0]!, set[4]!, set[1]!, set[3]!])).toBe(key)
    const others = new Set<string>()
    for (let i = 0; i < set.length; i++) {
      const flipped = [...set]
      flipped[i] = `${set[i]!.slice(0, 31)}${set[i]!.endsWith('0') ? '1' : '0'}`
      others.add(await filterKeyOf(HASH_KEY, flipped))
    }
    others.add(await filterKeyOf(HASH_KEY, set.slice(1)))
    others.add(await filterKeyOf(HASH_KEY, [...set, await digestToken(HASH_KEY, 'c@shop-example.net')]))
    // Another hash key never finds this filter either.
    others.add(await filterKeyOf(`${HASH_KEY}-next`, set))
    expect(others.has(key)).toBe(false)
    expect(others.size).toBe(set.length + 3)
  })

  it('a re-read whose token set differs from the stored one (a tokenizer change) writes the new set whole, never refreshes the old', async () => {
    let now = BASE_NOW
    const store = taintStore(db, HASH_KEY, () => now)
    const csv = customerCsv(8000)
    const source = { route: 'files', contentType: 'text/csv' } as const
    expect(await store.capture(csv, source)).toBe(32_000)
    // The filter as an older tokenizer would have left it: as many digests, none of them today's, keyed by its own set.
    const tokens = resultTokens(csv, source, FILE_TAINT_MAX_TOKENS)
    const stale = await Promise.all(tokens.map(t => digestToken(HASH_KEY, `x${t}`)))
    const key = await filterKeyOf(HASH_KEY, stale)
    const buckets = new Map<string, string[]>()
    for (const d of stale) buckets.set(d.slice(0, 3), [...(buckets.get(d.slice(0, 3)) ?? []), d])
    const rows = [...buckets].map(([b, ds]) =>
      db
        .prepare('INSERT INTO egress_taint_files (file_key, bucket, n_digests, digests, file_tokens, seen_at_ms) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(key, b, ds.length, `,${ds.join(',')},`, stale.length, now))
    await db.batch([db.prepare('DELETE FROM egress_taint_files'), ...rows])
    expect(await store.anyTainted(['buyer7777@shop-example.net'])).toBe(false)
    now += 1000
    expect(await store.capture(csv, source)).toBe(32_000)
    expect(await store.anyTainted(['buyer7777@shop-example.net'])).toBe(true)
    expect(await leaks(store, 'https://docs.example.com/?e=buyer0@shop-example.net')).toBe(true)
  })

  it('reading the same file again refreshes its rows: no second copy, no new rows', async () => {
    let now = BASE_NOW
    const store = taintStore(db, HASH_KEY, () => now)
    const csv = customerCsv(2000)
    expect(await store.capture(csv, { route: 'files', contentType: 'text/csv' })).toBe(8000)
    const rows = await db.prepare('SELECT COUNT(*) AS n, MAX(n) AS top FROM egress_taint_files').first<{ n: number; top: number }>()
    now += 1000
    await store.capture(csv, { route: 'files', contentType: 'text/csv; charset=utf-8' })
    expect(await db.prepare('SELECT COUNT(*) AS n, MAX(n) AS top FROM egress_taint_files').first<{ n: number; top: number }>()).toEqual(rows)
    expect(await db.prepare('SELECT MIN(seen_at_ms) AS lo, MAX(seen_at_ms) AS hi FROM egress_taint_files').first()).toEqual({ lo: now, hi: now })
  })

  it('a filter lookup reads its own bucket through the index, never the whole table', async () => {
    const plan = await db
      .prepare(
        "EXPLAIN QUERY PLAN SELECT 1 AS hit FROM json_each(?) AS c CROSS JOIN egress_taint_files AS f WHERE f.bucket = substr(c.value, 1, 3) AND f.seen_at_ms >= ? AND instr(f.digests, ',' || c.value || ',') > 0 LIMIT 1",
      )
      .bind('["0123"]', 0)
      .all<{ detail: string }>()
    const details = plan.results.map(r => r.detail)
    expect(details.some(d => /SEARCH f USING INDEX sqlite_autoindex_egress_taint_files_1 \(bucket=\?\)/.test(d)), details.join(' | ')).toBe(true)
  })

  it('past 200,000 tokens a file fails closed: a 422, nothing stored or served', async () => {
    const flood = Array.from({ length: FILE_TAINT_MAX_TOKENS + 1 }, (_, i) => `#${10_000 + i}`).join(' ')
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    const { h, path } = await chatWithFile('flood.txt', 'text/plain', flood)
    const res = await handleEgress(egressRequest(path, { method: 'GET' }), h.deps, capturing(store))
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'too_many_tokens' })
    expect(h.logs.some(l => l.event === 'egress_taint_capture_refused' && l.reason === 'too_many_tokens')).toBe(true)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM egress_taint').first<number>('n')).toBe(0)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM egress_taint_files').first<number>('n')).toBe(0)
  })

  it('when the live filters have no room the new file is refused whole (every part of it) and every file already held stays', async () => {
    // Both files span two inserts (over 256 KB of digests each), so the parts after the first follow the first's verdict.
    const logs: Record<string, unknown>[] = []
    let now = BASE_NOW
    const store = taintStore(db, HASH_KEY, () => now, { filterMaxTokens: 12_000, log: e => logs.push(e) })
    expect(await store.capture(customerCsv(2000), { route: 'files', contentType: 'text/csv' })).toBe(8000)
    now += 1000
    const second = customerCsv(2500).replaceAll('shop-example.net', 'second.example.org').replaceAll('cust_', 'cutt_').replaceAll('#1', '#2').replaceAll(',55501', ',55502')
    await expect(store.capture(second, { route: 'files', contentType: 'text/csv' })).rejects.toBeInstanceOf(TaintOverflowError)
    expect(logs).toContainEqual({ event: 'egress_taint_files_full', tokens: 10_000, live: 8000, cap: 12_000 })
    expect(await db.prepare('SELECT SUM(n_digests) AS n FROM egress_taint_files').first<number>('n')).toBe(8000)
    expect(await leaks(store, 'https://docs.example.com/?e=buyer1999@shop-example.net')).toBe(true)
    expect(await leaks(store, 'https://docs.example.com/?e=buyer0@second.example.org')).toBe(false)
    // Past 7 days the first file no longer counts, so the second fits.
    now = BASE_NOW + TAINT_TTL_MS + 1
    expect(await store.capture(second, { route: 'files', contentType: 'text/csv' })).toBe(10_000)
    expect(FILE_FILTER_MAX_TOKENS).toBe(1_000_000)
  })
})

describe('the full guard at the Stage 2 row cap (S-19)', () => {
  it('the cap is 200,000 rows: one under a full recent table passes a stored-nowhere token, a full one refuses it', async () => {
    expect(TAINT_MAX_ROWS).toBe(200_000)
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    // 199,999 rows seen an hour ago, written straight into the table (synthetic digests).
    const fill = (from: number, count: number) =>
      db
        .prepare("WITH RECURSIVE s(v) AS (SELECT 0 UNION ALL SELECT v + 1 FROM s WHERE v + 1 < ?3) INSERT INTO egress_taint (digest, seen_at_ms) SELECT printf('%032x', ?1 + v), ?2 FROM s")
        .bind(from, BASE_NOW - 60 * 60 * 1000, count)
    await fill(1, TAINT_MAX_ROWS - 1).run()
    const url = 'https://docs.example.com/?e=nobody-read-this@example.com'
    expect(await leaks(store, url)).toBe(false)
    await fill(TAINT_MAX_ROWS, 1).run()
    expect(await leaks(store, url)).toBe(true)
    expect(await leaks(store, 'https://docs.example.com/blog')).toBe(false)
  })
})

describe('fail closed on capture and check failures', () => {
  const failing: EgressOptions = { captureTaint: async () => { throw new Error('d1 down') } }

  it('a failed capture on /hub/ answers 500 and never leaks the tool result to the container', async () => {
    const h = await harness()
    const fakeHub: ReadGatewayLike = {
      listTools: async () => ({ ok: true, value: [{ name: 'orders_search', connector: 'shopify', description: 'Orders', inputSchema: {}, source: 'shopify:store', trust: 'own' }] satisfies ToolInfo[] }),
      callTool: async () => ({ ok: true, value: { data: { order: '#1042', email: 'anna@example.com' } } }) satisfies HubResult<{ data: unknown }>,
    }
    const hubDeps: HubRouteDeps = { hub: fakeHub, now: () => BASE_NOW, requestId: () => 'req-1', log: () => undefined }
    const res = await handleEgress(
      egressRequest('/hub/', {
        body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'orders_search', arguments: {} } },
        headers: { 'content-type': 'application/json' },
      }),
      { ...h.deps, hub: hubDeps },
      failing,
    )
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('anna@example.com')
    expect(h.logs.some(l => l.event === 'egress_taint_capture_failed' && l.route === 'hub')).toBe(true)
  })

  it('a failed capture on /mcp/ answers 500 and never leaks the tool result', async () => {
    const h = await harness({
      mcp: async () => Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'Customer email secret@example.com' }] } }),
    })
    const res = await handleEgress(egressRequest('/mcp/', { body: { jsonrpc: '2.0', id: 1, method: 'tools/call' }, headers: { 'content-type': 'application/json' } }), h.deps, failing)
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('secret@example.com')
    expect(h.logs.some(l => l.event === 'egress_taint_capture_failed' && l.route === 'mcp')).toBe(true)
  })

  it('a failed capture on a text-like /files/ GET answers 500; JSON files are parsed; a binary file skips capture, an unreadable image is refused', async () => {
    const files = fileStore({ db, bucket: env.FILES })
    const chatId = `chat-taint-${crypto.randomUUID()}`
    await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_taint_test', 'Taint', 1, 1)").bind(chatId).run()
    const grant = { ...GRANT, chatId, turnId: `t_${crypto.randomUUID()}` }
    const h = await harness({ files, bucket: env.FILES }, grant)
    const put = async (id: string, path: string, contentType: string, bytes: Uint8Array) => {
      const key = `files/${chatId}/${id}`
      await env.FILES.put(key, bytes)
      await db
        .prepare(
          "INSERT INTO chat_files (id, chat_id, turn_id, kind, path, name, content_type, bytes, sha256, r2_key, state, created_at_ms) VALUES (?, ?, ?, 'input', ?, ?, ?, ?, '00', ?, 'saved', 1)",
        )
        .bind(id, chatId, grant.turnId, path, path.split('/').pop(), contentType, bytes.byteLength, key)
        .run()
    }
    await put('f_csv_1', 'inputs/orders.csv', 'text/csv', new TextEncoder().encode('email,order\nprivate@example.com,#4099\n'))

    const failRes = await handleEgress(egressRequest('/files/inputs/orders.csv', { method: 'GET' }), h.deps, failing)
    expect(failRes.status).toBe(500)
    expect(await failRes.text()).not.toContain('private@example.com')

    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    const okRes = await handleEgress(egressRequest('/files/inputs/orders.csv', { method: 'GET' }), h.deps, capturing(store))
    expect(okRes.status).toBe(200)
    expect(await okRes.text()).toContain('private@example.com')
    expect(await leaks(store, 'https://docs.example.com/?o=%234099')).toBe(true)

    // A JSON file is parsed: the escaped newline doesn't glue `n` onto the email.
    await put('f_json_1', 'inputs/people.json', 'application/json', new TextEncoder().encode(JSON.stringify({ note: 'x\nbob@example.org' })))
    expect((await handleEgress(egressRequest('/files/inputs/people.json', { method: 'GET' }), h.deps, capturing(store))).status).toBe(200)
    expect(await leaks(store, 'https://docs.example.com/?e=bob@example.org')).toBe(true)

    await put('f_pdf_1', 'inputs/terms.pdf', 'application/pdf', new TextEncoder().encode('%PDF-1.7\n'))
    const pdfRes = await handleEgress(egressRequest('/files/inputs/terms.pdf', { method: 'GET' }), h.deps, {
      captureTaint: async () => { throw new Error('must not be called for binary') },
    })
    expect(pdfRes.status).toBe(200)
    // An image's metadata is captured: a PNG cut short after its signature can't be read, so it's refused unread.
    await put('f_png_1', 'inputs/logo.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
    const pngRes = await handleEgress(egressRequest('/files/inputs/logo.png', { method: 'GET' }), h.deps, {
      captureTaint: async () => { throw new Error('must not be called for an image it could not read') },
    })
    expect([pngRes.status, await pngRes.json()]).toEqual([422, { error: 'too_big_to_check' }])
  })

  it('a failed leak check refuses the fetch with leak before DNS or page request', async () => {
    const networkCalls: string[] = []
    const logs: Record<string, unknown>[] = []
    const records: FetchRecord[] = []
    const later: Promise<unknown>[] = []
    const res = await handleWebFetch(new Request('https://docs.example.com/clean'), {
      fetchOn: async () => true,
      hostList: async () => 'docs.example.com',
      fetchMode: async () => 'list', ownHosts: () => [], claimTyped: async () => false,
      checkLeak: async () => { throw new Error('d1 unreachable') },
      fetch: (async (input: RequestInfo | URL) => {
        networkCalls.push(String(input))
        return new Response('ok')
      }) as typeof fetch,
      log: e => { logs.push(e) },
      record: async r => { records.push(r) },
      noteRecordFailure: async () => undefined,
      waitUntil: p => { later.push(p) },
    })
    await Promise.all(later)
    expect(res.status).toBe(403)
    expect(await res.text()).toBe(webRefusalBody('leak'))
    expect(networkCalls).toEqual([])
    expect(logs.some(l => l.event === 'webfetch_leak_check_failed')).toBe(true)
    expect(records).toEqual([{ host: 'docs.example.com', verdict: 'refused', code: 'leak' }])
  })
})

describe('end-to-end on real D1: /hub/ read then WebFetch to a listed host', () => {
  it('refuses a listed-host fetch carrying the order id from the hub read before DNS or fetch', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    const h = await harness()
    const fakeHub: ReadGatewayLike = {
      listTools: async () => ({ ok: true, value: [{ name: 'orders_search', connector: 'shopify', description: 'Orders', inputSchema: {}, source: 'shopify:store', trust: 'own' }] satisfies ToolInfo[] }),
      callTool: async () => ({ ok: true, value: { data: { orders: [{ id: 'gid://shopify/Order/5550000001001', name: '#1001' }] } } }),
    }
    const hubDeps: HubRouteDeps = { hub: fakeHub, now: () => BASE_NOW, requestId: () => 'req-e2e', log: () => undefined }
    const hubRes = await handleEgress(
      egressRequest('/hub/', {
        body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'orders_search', arguments: { first: 1 } } },
        headers: { 'content-type': 'application/json' },
      }),
      { ...h.deps, hub: hubDeps },
      capturing(store),
    )
    expect(hubRes.status).toBe(200)

    const networkCalls: string[] = []
    const fetchRes = await handleWebFetch(new Request('https://docs.example.com/lookup?order=5550000001001'), {
      fetchOn: async () => true,
      hostList: async () => 'docs.example.com',
      fetchMode: async () => 'list', ownHosts: () => [], claimTyped: async () => false,
      checkLeak: u => store.checkUrl(u),
      fetch: (async (input: RequestInfo | URL) => {
        networkCalls.push(String(input))
        return new Response('ok')
      }) as typeof fetch,
      log: () => undefined,
      record: async () => undefined,
      noteRecordFailure: async () => undefined,
      waitUntil: () => undefined,
    })
    expect(fetchRes.status).toBe(403)
    expect(await fetchRes.text()).toBe(webRefusalBody('leak'))
    expect(networkCalls).toEqual([])
  })
})
