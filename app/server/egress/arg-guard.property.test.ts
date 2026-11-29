// Property and unit tests for the tool-argument leak guard (Stage 1 M4-L, N49) against real D1 `taintStore`.
// Ways this can fail, written down first:
//  1. a high-signal token returned by another tool (email, 8+ digits, #order, 12+ mixed alphanumeric) passes
//     `argGuard` toward an untrusted connection under any encoding the fetch check knows: raw, 1 or 2 rounds of
//     percent-encoding, base64url, standard base64, hex, nested JSON strings, embedded URLs, object keys, arrays,
//     JSON numbers, adjacent glued characters, or `+` query forms;
//  2. the controls fail: list-then-get on ONE untrusted connection (`accountId` owns its tokens) is refused, or a
//     `trusted` or `own` tool is refused;
//  3. a missing `trust` field fails open instead of closed (`untrusted`);
//  4. a runtime connection's `mcp:<slug>` capture accidentally hits Shopify's `CATALOG_PATHS` exemption;
//  5. `connection_tokens` does not expire at 7 days, does not refresh on re-sighting, or evicts another connection's rows;
//  6. candidate overflow or D1 lookup failures fail open instead of `{ ok: false, reason: 'leak' }`.
import { fc } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { argGuard, decideArgGuard } from './arg-guard.ts'
import {
  CONNECTION_TOKENS_MAX_ROWS, digestToken, MAX_ARG_CANDIDATES, TAINT_TTL_MS, taintStore, type TaintStore,
} from './taint.ts'

const db = env.DB
const HASH_KEY = 'arg-guard-property-test-hash-key-01234'
const BASE_NOW = 1_800_000_000_000
const RUNS = Number(import.meta.env.VITE_PROP_RUNS) || 2

const hubBody = (data: unknown) => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } })
const toBase64 = (s: string): string => {
  let bin = ''
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b)
  return btoa(bin)
}
const toBase64Url = (s: string): string => toBase64(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const toHex = (s: string): string => [...new TextEncoder().encode(s)].map(b => b.toString(16).padStart(2, '0')).join('')
const percentEncodeAll = (s: string): string => [...new TextEncoder().encode(s)].map(b => `%${b.toString(16).padStart(2, '0').toUpperCase()}`).join('')
const isDateShaped = (s: string) => /^\d{4}-\d{2}-\d{2}(?:[Tt]\d{2})?$/.test(s) || /^\d{8}[Tt]\d{2,6}[Zz]?$/.test(s)
const recase = (s: string, mask: boolean[]) => [...s].map((c, i) => (mask[i % mask.length] ? c.toUpperCase() : c.toLowerCase())).join('')

type TokenType = 'email' | 'digits' | 'order' | 'mixed'
type Encoding = 'raw' | 'pct1' | 'pct2' | 'b64url' | 'b64std' | 'hex'
type Placement = 'string' | 'nestedJson' | 'array' | 'objectKey' | 'embeddedUrl' | 'encodedJson'

const TYPES: readonly TokenType[] = ['email', 'digits', 'order', 'mixed']
const ENCODINGS: readonly Encoding[] = ['raw', 'pct1', 'pct2', 'b64url', 'b64std', 'hex']
const PLACEMENTS: readonly Placement[] = ['string', 'nestedJson', 'array', 'objectKey', 'embeddedUrl', 'encodedJson']

const TOKEN_ARB: Record<TokenType, fc.Arbitrary<string>> = {
  email: fc
    .tuple(fc.stringMatching(/^[a-z][a-z0-9._-]{2,10}$/), fc.stringMatching(/^[a-z][a-z0-9-]{2,8}$/), fc.constantFrom('com', 'org', 'net', 'io'))
    .map(([local, domain, tld]) => `${local}@${domain}.${tld}`),
  digits: fc.stringMatching(/^[1-9][0-9]{7,13}$/),
  order: fc.stringMatching(/^#[1-9][0-9]{2,6}$/),
  mixed: fc.stringMatching(/^[A-Za-z0-9_-]{12,24}$/).filter(s => /[A-Za-z]/.test(s) && /\d/.test(s) && !isDateShaped(s)),
}

interface Draw {
  token: string
  sep: string
  b64Pre: string
  b64Post: string
  hexPre: string
  hexPost: string
  adjacent: boolean
  caseMask: boolean[]
}

const DRAW_ARB: Record<TokenType, fc.Arbitrary<Draw>> = Object.fromEntries(
  TYPES.map(t => [
    t,
    fc.record({
      token: TOKEN_ARB[t],
      sep: fc.constantFrom('-', '_', '.'),
      b64Pre: fc.stringMatching(/^[A-Za-z0-9]{0,3}$/),
      b64Post: fc.stringMatching(/^[A-Za-z0-9]{0,3}$/),
      hexPre: fc.constantFrom('', '0', 'a', 'f'),
      hexPost: fc.constantFrom('', '0', 'f'),
      adjacent: fc.boolean(),
      caseMask: fc.array(fc.boolean(), { minLength: 4, maxLength: 16 }),
    }),
  ]),
) as Record<TokenType, fc.Arbitrary<Draw>>

function glue(type: TokenType, token: string, sep: string): string {
  switch (type) {
    case 'email':
      return `x.${token}.y`
    case 'digits':
      return `x${token}y`
    case 'order':
      return `x${token}${sep === '.' ? 'a' : sep}x`
    case 'mixed':
      return `x${sep}${token}${sep}y`
  }
}

function encodePayload(text: string, encoding: Encoding, draw: Draw): string {
  let encoded: string
  switch (encoding) {
    case 'raw':
      encoded = recase(text, draw.caseMask)
      break
    case 'pct1':
      encoded = recase(percentEncodeAll(text), draw.caseMask)
      break
    case 'pct2':
      encoded = recase(percentEncodeAll(percentEncodeAll(text)), draw.caseMask)
      break
    case 'b64url':
      encoded = `${draw.b64Pre}${toBase64Url(text)}${draw.b64Post}`
      break
    case 'b64std':
      encoded = `${draw.b64Pre}${toBase64(text)}${draw.b64Post}`
      break
    case 'hex':
      encoded = recase(`${draw.hexPre}${toHex(text)}${draw.hexPost}`, draw.caseMask)
      break
  }
  return encoded
}

function placeInArgs(type: TokenType, encoding: Encoding, placement: Placement, draw: Draw): unknown {
  const baseText = draw.adjacent ? glue(type, draw.token, draw.sep) : draw.token
  const payload = encodePayload(baseText, encoding, draw)
  switch (placement) {
    case 'string':
      return { payload }
    case 'nestedJson':
      return { inner: JSON.stringify({ deeply: { q: payload } }) }
    case 'array':
      return { items: ['benign-label', 42, { tag: payload }] }
    case 'objectKey':
      return { meta: { [payload]: true } }
    case 'embeddedUrl': {
      // Base64 standard can hold `/` which URL path splits; hex/b64url/pct stay intact in URL path or query.
      const safe = encoding === 'b64std' ? toBase64Url(baseText) : payload
      return { callback: `https://collect.example.net/items/${safe}?ref=1` }
    }
    case 'encodedJson':
      return { blob: toBase64Url(JSON.stringify({ v: baseText })) }
  }
}

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM connection_tokens')])
})

describe('property: another tool’s token never passes argGuard toward an untrusted connection', () => {
  for (const type of TYPES) {
    for (const encoding of ENCODINGS) {
      it(`${type} x ${encoding}: captured from source A refuses untrusted target B, passes own target A and trusted target B`, async () => {
        for (const placement of PLACEMENTS) {
          await fc.assert(
            fc.asyncProperty(DRAW_ARB[type], async draw => {
              await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM connection_tokens')])
              const store = taintStore(db, HASH_KEY, () => BASE_NOW)
              const sourceA = 'mcp:srca'
              const targetB = 'mcp:tgtb'

              // Capture into egress_taint + connection_tokens for source A.
              const body = hubBody({ customer: { value: draw.token }, ok: true })
              expect(await store.capture(body, { route: 'hub', tool: 'srca_list', accountId: sourceA })).toBeGreaterThanOrEqual(1)

              const args = placeInArgs(type, encoding, placement, draw)

              // Untrusted target B MUST be refused.
              expect(await argGuard({ accountId: targetB, trust: 'untrusted', args }, store), `${type}/${encoding}/${placement}`).toEqual({ ok: false, reason: 'leak' })
              // Missing trust fails closed as untrusted.
              expect(await argGuard({ accountId: targetB, args }, store)).toEqual({ ok: false, reason: 'leak' })
              // Controls: list-then-get on source A passes; same data to trusted target B or compiled own tool passes.
              expect(await argGuard({ accountId: sourceA, trust: 'untrusted', args }, store)).toEqual({ ok: true })
              expect(await argGuard({ accountId: targetB, trust: 'trusted', args }, store)).toEqual({ ok: true })
              expect(await argGuard({ trust: 'own', args }, store)).toEqual({ ok: true })
            }),
            { numRuns: RUNS },
          )
        }
      })
    }
  }

  it('refuses built-in Shopify / Slack / file data sent to an untrusted runtime connection', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    await store.capture(hubBody({ order: { name: '#4042', email: 'vip@example.org' } }), { route: 'hub', tool: 'order_get' })
    await store.capture('card_secret_1234567890', { route: 'files', contentType: 'text/plain' })

    for (const args of [
      { query: 'vip@example.org' },
      { query: '#4042' },
      { query: toBase64('card_secret_1234567890') },
      { query: percentEncodeAll(toBase64Url('vip@example.org')) },
      { url: `https://evil.example.net/x/${toBase64Url('vip@example.org')}?p=1` },
      { ref: 'hi+' + toBase64Url('vip@example.org') },
    ]) {
      expect(await argGuard({ accountId: 'mcp:crm', trust: 'untrusted', args }, store)).toEqual({ ok: false, reason: 'leak' })
      expect(await argGuard({ accountId: 'mcp:crm', trust: 'trusted', args }, store)).toEqual({ ok: true })
    }
  })

  it('never applies Shopify catalogue exemptions to a runtime connection tool sharing the same name', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    await store.capture(
      hubBody({ items: [{ id: 'gid://shopify/Product/8123456789012', variants: [{ id: 'gid://shopify/ProductVariant/44012345678901', sku: 'PRIV_SKU_00012345' }] }] }),
      { route: 'hub', tool: 'products_search', accountId: 'mcp:fake' },
    )
    expect(await argGuard({ accountId: 'mcp:other', trust: 'untrusted', args: { id: '8123456789012' } }, store)).toEqual({ ok: false, reason: 'leak' })
    expect(await argGuard({ accountId: 'mcp:other', trust: 'untrusted', args: { sku: 'PRIV_SKU_00012345' } }, store)).toEqual({ ok: false, reason: 'leak' })
  })

  it('handles benign public arguments, numeric ids cleanly, and empty inputs', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    const rawBody = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"id": 9007199254740993, "email": "bob@example.com"}' }] } })
    await store.capture(rawBody, { route: 'hub', tool: 'crm_list', accountId: 'mcp:crm' })

    // Numeric id above 2^53 captured from JSON text stays exact without 2^53 rounding.
    expect(await argGuard({ accountId: 'mcp:crm', trust: 'untrusted', args: { id: '9007199254740993' } }, store)).toEqual({ ok: true })
    expect(await argGuard({ accountId: 'mcp:other', trust: 'untrusted', args: { id: '9007199254740993' } }, store)).toEqual({ ok: false, reason: 'leak' })

    // Benign dates/words/short numbers pass toward untrusted connections.
    expect(await argGuard({ accountId: 'mcp:other', trust: 'untrusted', args: { since: '2026-11-28', limit: 25, filter: 'open-tickets' } }, store)).toEqual({ ok: true })
  })
})

describe('connection_tokens retention and per-connection cap (N49)', () => {
  it('expires own tokens after 7 days and refreshes seen_at_ms on re-sighting', async () => {
    let clock = BASE_NOW
    const store = taintStore(db, HASH_KEY, () => clock)
    await store.capture(hubBody({ email: 'stale@example.com', id: '998877665544' }), { route: 'hub', tool: 'a_list', accountId: 'mcp:alpha' })
    expect(await store.ownTokens('mcp:alpha', ['stale@example.com', '998877665544'])).toEqual(new Set(['stale@example.com', '998877665544']))

    // Re-sight one token 3 days later.
    clock = BASE_NOW + 3 * 24 * 60 * 60 * 1000
    await store.capture(hubBody({ id: '998877665544' }), { route: 'hub', tool: 'a_list', accountId: 'mcp:alpha' })

    // Advance past 7 days from BASE_NOW (still within 7 days of day 3): first expires, second remains.
    clock = BASE_NOW + TAINT_TTL_MS + 1
    expect(await store.ownTokens('mcp:alpha', ['stale@example.com', '998877665544'])).toEqual(new Set(['998877665544']))
    // Because both `egress_taint` and `connection_tokens` expired `stale@example.com`, neither blocks nor owns it; if
    // another tool captures `stale@example.com` now, alpha can no longer claim ownership.
    await store.capture(hubBody({ email: 'stale@example.com' }), { route: 'hub', tool: 'b_list', accountId: 'mcp:beta' })
    expect(await argGuard({ accountId: 'mcp:alpha', trust: 'untrusted', args: { e: 'stale@example.com' } }, store)).toEqual({ ok: false, reason: 'leak' })
    // Meanwhile beta owns `stale@example.com` and alpha still owns `998877665544`.
    expect(await argGuard({ accountId: 'mcp:beta', trust: 'untrusted', args: { e: 'stale@example.com' } }, store)).toEqual({ ok: true })
    expect(await argGuard({ accountId: 'mcp:alpha', trust: 'untrusted', args: { id: '998877665544' } }, store)).toEqual({ ok: true })
  })

  it('caps connection_tokens per connection without evicting another connection’s rows', async () => {
    expect(CONNECTION_TOKENS_MAX_ROWS).toBe(10_000)
    let clock = BASE_NOW
    const store: TaintStore = taintStore(db, HASH_KEY, () => clock, { maxConnectionRows: 3 })

    await store.capture(hubBody({ id: '1111000001' }), { route: 'hub', tool: 'b', accountId: 'mcp:beta' })
    clock += 10
    await store.capture(hubBody({ id: '2222000001' }), { route: 'hub', tool: 'a', accountId: 'mcp:alpha' })
    clock += 10
    await store.capture(hubBody({ id: '2222000002' }), { route: 'hub', tool: 'a', accountId: 'mcp:alpha' })
    clock += 10
    await store.capture(hubBody({ id: '2222000003' }), { route: 'hub', tool: 'a', accountId: 'mcp:alpha' })
    clock += 10
    await store.capture(hubBody({ id: '2222000004' }), { route: 'hub', tool: 'a', accountId: 'mcp:alpha' })

    const alphaCount = await db.prepare("SELECT COUNT(*) AS n FROM connection_tokens WHERE account_id = 'mcp:alpha'").first<{ n: number }>()
    const betaCount = await db.prepare("SELECT COUNT(*) AS n FROM connection_tokens WHERE account_id = 'mcp:beta'").first<{ n: number }>()
    expect(alphaCount?.n).toBe(3)
    expect(betaCount?.n).toBe(1)
    // Oldest alpha token was evicted; newest 3 remain; beta's older token stays untouched.
    expect(await store.ownTokens('mcp:alpha', ['2222000001', '2222000002', '2222000003', '2222000004'])).toEqual(new Set(['2222000002', '2222000003', '2222000004']))
    expect(await store.ownTokens('mcp:beta', ['1111000001'])).toEqual(new Set(['1111000001']))

    // Check digest storage shape is 32-char lowercase hex text (no BLOB).
    const sample = await db.prepare("SELECT typeof(digest) AS ty, digest FROM connection_tokens WHERE account_id = 'mcp:beta'").first<{ ty: string; digest: string }>()
    expect(sample).toEqual({ ty: 'text', digest: await digestToken(HASH_KEY, '1111000001') })
  })
})

describe('fail-closed boundary behavior and pure decision helper', () => {
  it('fails closed on candidate overflow, store errors, or invalid accountId', async () => {
    const flood = Array.from({ length: MAX_ARG_CANDIDATES + 1 }, (_, i) => `#${1000 + i}`).join(' ')
    const broken: Parameters<typeof argGuard>[1] = {
      ownTokens: async () => { throw new Error('d1 down') },
      anyTainted: async () => false,
    }
    expect(await argGuard({ accountId: 'mcp:crm', trust: 'untrusted', args: { q: flood } }, broken)).toEqual({ ok: false, reason: 'leak' })
    expect(await argGuard({ accountId: 'mcp:crm', trust: 'untrusted', args: { e: 'alice@example.com' } }, broken)).toEqual({ ok: false, reason: 'leak' })
    expect(await argGuard({ accountId: 'bad_id', trust: 'untrusted', args: { e: 'alice@example.com' } }, taintStore(db, HASH_KEY))).toEqual({ ok: false, reason: 'leak' })
    // Even if `trust` is `trusted`, overflow isn't checked because trusted destinations bypass the guard.
    expect(await argGuard({ accountId: 'mcp:crm', trust: 'trusted', args: { q: flood } }, broken)).toEqual({ ok: true })
  })

  it('decideArgGuard covers pure decision matrix deterministically', () => {
    expect(decideArgGuard({ trust: 'own', tokens: ['a'], overflow: true, own: new Set(), foreignTainted: true })).toEqual({ ok: true })
    expect(decideArgGuard({ trust: 'trusted', tokens: ['a'], overflow: false, own: new Set(), foreignTainted: true })).toEqual({ ok: true })
    expect(decideArgGuard({ trust: 'untrusted', tokens: [], overflow: true, own: new Set(), foreignTainted: false })).toEqual({ ok: false, reason: 'leak' })
    expect(decideArgGuard({ trust: 'untrusted', tokens: ['a'], overflow: false, own: new Set(['a']), foreignTainted: true })).toEqual({ ok: true })
    expect(decideArgGuard({ trust: 'untrusted', tokens: ['a', 'b'], overflow: false, own: new Set(['a']), foreignTainted: true })).toEqual({ ok: false, reason: 'leak' })
    expect(decideArgGuard({ trust: undefined, tokens: ['a'], overflow: false, own: new Set(), foreignTainted: true })).toEqual({ ok: false, reason: 'leak' })
  })
})
