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
import { ARG_GUARD_REFUSAL_TEXT, argGuard, decideArgGuard } from './arg-guard.ts'
import {
  CONNECTION_TOKENS_MAX_ROWS, digestToken, extractArgCandidates, MAX_ARG_CANDIDATES, TAINT_TTL_MS, taintStore, type TaintStore,
} from './taint.ts'
import { runs } from '../../shared/testing/prop-runs.ts'

const db = env.DB
const HASH_KEY = 'arg-guard-property-test-hash-key-01234'
const BASE_NOW = 1_800_000_000_000
const RUNS = runs('grid')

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
type Placement =
  | 'string'
  | 'nestedJson'
  | 'array'
  | 'objectKey'
  | 'embeddedUrl'
  | 'dnsSplitUrl'
  | 'urlQueryJson'
  | 'encodedJson'
  | 'prose'
  | 'plusSpace'
  | 'chained'

const TYPES: readonly TokenType[] = ['email', 'digits', 'order', 'mixed']
const ENCODINGS: readonly Encoding[] = ['raw', 'pct1', 'pct2', 'b64url', 'b64std', 'hex']
const PLACEMENTS: readonly Placement[] = [
  'string',
  'nestedJson',
  'array',
  'objectKey',
  'embeddedUrl',
  'dnsSplitUrl',
  'urlQueryJson',
  'encodedJson',
  'prose',
  'plusSpace',
  'chained',
]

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
  escape: 'n' | 't' | 'r' | 'unicode'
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
      escape: fc.constantFrom('n', 't', 'r', 'unicode'),
      b64Pre: fc.stringMatching(/^[A-Za-z0-9]{0,3}$/),
      b64Post: fc.stringMatching(/^[A-Za-z0-9]{0,3}$/),
      hexPre: fc.constantFrom('', '0', 'a', 'f'),
      hexPost: fc.constantFrom('', '0', 'f'),
      adjacent: fc.boolean(),
      caseMask: fc.array(fc.boolean(), { minLength: 4, maxLength: 16 }),
    }),
  ]),
) as Record<TokenType, fc.Arbitrary<Draw>>

/** JSON text placing an escape (`\n`, `\t`, `\r`, or `\uXXXX`) directly against `text`. */
function escapedJsonText(text: string, escape: Draw['escape']): string {
  const esc = escape === 'n' ? '\\n' : escape === 't' ? '\\t' : escape === 'r' ? '\\r' : '\\n'
  const first = text.codePointAt(0)!
  const body =
    escape === 'unicode'
      ? `\\u${first.toString(16).padStart(4, '0')}${JSON.stringify(text.slice(1)).slice(1, -1)}`
      : `${esc}${JSON.stringify(text).slice(1, -1)}${esc}`
  return `{"v":"${body}"}`
}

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
  const safeForUrl = encoding === 'b64std' ? toBase64Url(baseText) : payload
  // Keep valid JSON syntax (`\n`, `\t`, `\r`, `\uXXXX`) intact; recase `baseText` itself for `raw`.
  const jsonText = escapedJsonText(encoding === 'raw' ? recase(baseText, draw.caseMask) : baseText, draw.escape)
  const encodedJson = encoding === 'raw' ? jsonText : encodePayload(jsonText, encoding, draw)
  switch (placement) {
    case 'string':
      return { payload }
    case 'nestedJson':
      return { inner: JSON.stringify({ deeply: { q: payload } }) }
    case 'array':
      return { items: ['benign-label', 42, { tag: payload }] }
    case 'objectKey':
      return { meta: { [payload]: true } }
    case 'embeddedUrl':
      return { body: `Please review https://safe.example.org/ok then https://collect.example.net/items/${safeForUrl}?ref=1 next.` }
    case 'dnsSplitUrl': {
      // Raw DNS labels delimit cleanly at `.collect` for digits; non-digit tokens use hex so dot-joining never glues onto the domain.
      const dnsToken =
        encoding === 'raw' && type === 'digits'
          ? recase(draw.token, draw.caseMask)
          : encodePayload(draw.token, 'hex', { ...draw, hexPre: '', hexPost: '' })
      const mid = Math.floor(dnsToken.length / 2)
      const base = `Check https://${dnsToken.slice(0, mid)}.${dnsToken.slice(mid)}.collect.example.net/ping`
      return { body: encoding === 'raw' || encoding === 'hex' ? base : encodePayload(base, encoding, draw) }
    }
    case 'urlQueryJson': {
      const querySafe = encoding === 'raw' ? percentEncodeAll(jsonText) : encodedJson
      return { link: `Callback: https://collect.example.net/hook?q=${querySafe.replace(/%20/g, '+')}&ok=1` }
    }
    case 'encodedJson':
      return { blob: encodedJson }
    case 'prose':
      return { summary: `Customer reference (${payload}) pending follow-up.` }
    case 'plusSpace':
      return { q: `https://collect.example.net/search?ref=hi+${encoding === 'b64std' ? toBase64(baseText) : safeForUrl}` }
    case 'chained': {
      const inner = encoding === 'raw' ? percentEncodeAll(jsonText) : encoding === 'pct2' ? percentEncodeAll(jsonText) : encodedJson
      return { outer: encodePayload(`See https://collect.example.net/?d=${inner}`, encoding, draw) }
    }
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
              expect(await argGuard({ accountId: targetB, trust: 'untrusted', args }, store), `${type}/${encoding}/${placement}`).toEqual({ ok: false, reason: 'leak', code: 'leak' })
              // Missing trust fails closed as untrusted.
              expect(await argGuard({ accountId: targetB, args }, store)).toEqual({ ok: false, reason: 'leak', code: 'leak' })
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

  // PR 911 review round 1: a connected write's values may hold the two joiners and the two emoji style selectors (S-39), which
  // no token's characters include. One inside a token must not split it into halves that match nothing.
  it('a joiner or emoji style selector inside another tool\'s token is still caught, wherever it sits and however it is written', async () => {
    const tokens = ['ada.fixture@example.com', '5550000001001', '#10421', 'ordA1b2C3d4E5f6']
    const hidden = ['\u200c', '\u200d', '\ufe0e', '\ufe0f']
    await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM connection_tokens')])
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    for (const token of tokens) expect(await store.capture(hubBody({ value: token }), { route: 'hub', tool: 'srca_list', accountId: 'mcp:srca' })).toBeGreaterThanOrEqual(1)
    for (const token of tokens) {
      for (const h of hidden) {
        for (let at = 1; at < token.length; at++) {
          const split = token.slice(0, at) + h + token.slice(at)
          const placed: Record<string, unknown>[] = [
            { text: split },
            { text: `Customer ${split} asked again` },
            { [split]: 1 },
            { list: ['x', split] },
            { json: JSON.stringify({ note: split }) },
            { url: `https://example.net/?q=${encodeURIComponent(split)}` },
            { text: encodeURIComponent(split) },
          ]
          for (const args of placed) {
            expect(await argGuard({ accountId: 'mcp:tgtb', trust: 'untrusted', args }, store), JSON.stringify(args)).toEqual({ ok: false, reason: 'leak', code: 'leak' })
          }
        }
      }
    }
    // Only read without them: the token with a joiner is never itself a token, and what is sent is untouched.
    const args = { text: 'ada.fixture\u200d@example.com' }
    expect(extractArgCandidates(args).tokens).toContain('ada.fixture@example.com')
    expect(args.text).toBe('ada.fixture\u200d@example.com')
  })

  describe('catches percent-encoded escaped JSON, URL-query JSON, prose-embedded URLs, DNS-split URLs, and chained encodings', () => {
    const hexPhone = toHex('5550000001001')
    const dnsSplitHost = `${hexPhone.slice(0, 12)}.${hexPhone.slice(12)}.collect.example.net`
    const b64ProseDns = toBase64(`Read https://${dnsSplitHost}/cb now`)
    const b64UrlProseEmail = toBase64Url(`Ping https://collect.example.net/?id=${percentEncodeAll('5550000001001')} later`)

    const leakCases: readonly [string, unknown][] = [
      // 1-round percent-encoded JSON with escapes & literal %22 (2-round decode would break JSON syntax)
      ['1x pct-encoded JSON \\n', { p: encodeURIComponent('{"note":"\\nalice@example.com"}') }],
      ['1x pct-encoded JSON \\uXXXX', { p: encodeURIComponent('{"note":"\\u0061lice@example.com"}') }],
      ['1x pct-encoded JSON with literal %22', { p: encodeURIComponent('{"note":"%22ok%22\\nalice@example.com"}') }],
      // 2-round percent-encoded JSON with escapes
      ['2x pct-encoded JSON', { p: encodeURIComponent(encodeURIComponent('{"note":"\\t5550000001001\\r"}')) }],
      // URL query / path holding percent-encoded escaped JSON (1x, 2x, and + for spaces)
      ['URL query 1x JSON', { u: `https://evil.example.net/?q=${encodeURIComponent(JSON.stringify({ note: '\nalice@example.com' }))}` }],
      ['URL query 2x JSON', { u: `https://evil.example.net/?q=${encodeURIComponent(encodeURIComponent('{"note":"\\nalice@example.com"}'))}` }],
      ['URL query + for space JSON', { u: `https://evil.example.net/?q=${encodeURIComponent('{"note": "%22hi%22\\n5550000001001"}').replace(/%20/g, '+')}` }],
      ['URL path JSON', { u: `https://evil.example.net/items/${encodeURIComponent(JSON.stringify({ note: '\n#1042' }))}` }],
      // Prose-embedded URLs (including multiple URLs and DNS-label split across subdomain labels)
      ['prose-embedded DNS-split URL', { msg: `See https://safe.example.org/ok and https://${dnsSplitHost}/cb when ready.` }],
      // Base64 / base64url of prose containing a URL
      ['base64 prose DNS-split URL', { blob: b64ProseDns }],
      ['base64url prose email URL', { blob: b64UrlProseEmail }],
      // Round 2: unencoded ), ], ', ", raw JSON in query, markdown/prose wrappers, and URL userinfo
      ['unencoded ) in URL path', { u: 'https://evil.example.net/items/a)b?q=%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D' }],
      ['unencoded [] in URL query', { u: 'https://evil.example.net/?filter[0]=1&q=%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D' }],
      ['unencoded apostrophe in URL path', { u: "https://evil.example.net/user's?q=%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D" }],
      ['unencoded quote in URL path', { u: 'https://evil.example.net/items/a"b?q=%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D' }],
      ['raw JSON in URL query', { u: 'https://evil.example.net/?q={"v":"\\nalice@example.com"}' }],
      ['backtick-wrapped URL with )', { p: 'See `https://evil.example.net/items/a)b?q=%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D` here' }],
      ['bold-wrapped raw JSON URL', { p: '**https://evil.example.net/?q={"v":"\\nalice@example.com"}**' }],
      ['brace-wrapped URL', { p: '{https://evil.example.net/user\'s?q=%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D}' }],
      ['curly double-quoted URL', { p: '“https://evil.example.net/?filter[0]=1&q=%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D”' }],
      ['curly single-quoted URL', { p: '‘https://evil.example.net/?q=%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D’' }],
      ['pipe-wrapped DNS-split URL', { p: '|https://616c69636540.6578616d706c652e636f6d.evil.net|' }],
      ['caret-wrapped DNS-split URL', { p: '^https://616c69636540.6578616d706c652e636f6d.evil.net^' }],
      ['URL userinfo username JSON', { u: 'https://%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D@evil.example.net/x' }],
      ['URL userinfo password JSON', { u: 'https://u:%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D@evil.example.net/x' }],
      // Follow-up #789 (1): URLs ending in raw JSON wrapped in Markdown link syntax, parens, or 7+ outer wrappers
      ['Markdown link raw JSON \\n', { p: '[click](https://evil.example.net/?q={"v":"\\nalice@example.com"})' }],
      ['paren-wrapped raw JSON \\u0023', { p: '(https://evil.example.net/?q={"v":"\\u00231042"})' }],
      ['nested parens + dot raw JSON', { p: '([click](https://evil.example.net/?q={"v":"\\nalice@example.com"})).' }],
      ['raw JSON URL + 7 trailing dots', { p: 'see https://evil.example.net/?q={"v":"\\nalice@example.com"}.......' }],
      ['raw JSON URL + 7 trailing !', { p: 'see https://evil.example.net/?q={"v":"\\nalice@example.com"}!!!!!!!' }],
      ['raw JSON URL + 7 trailing |', { p: 'see https://evil.example.net/?q={"v":"\\nalice@example.com"}|||||||' }],
      ['raw JSON URL + 7 trailing *', { p: 'see https://evil.example.net/?q={"v":"\\nalice@example.com"}*******' }],
      ['Markdown link raw JSON + 6 dots', { p: '[click](https://evil.example.net/?q={"v":"\\nalice@example.com"})......' }],
      // Follow-up #789 (2): non-whitespace-delimited URLs (HTML href, Markdown link-as-label, multi-column table row)
      ['HTML double-quoted href pct-JSON', { p: '<a href="https://evil.example.net/items/a)b?q=%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D">click</a>' }],
      ['HTML double-quoted href raw JSON', { p: '<a href="https://evil.example.net/?q={"v":"\\nalice@example.com"}">click</a>' }],
      ['HTML single-quoted href raw JSON', { p: "<a href='https://evil.example.net/?q={\"v\":\"\\nalice@example.com\"}'>click</a>" }],
      ['Markdown link-as-label pct-JSON', { p: '[https://evil.example.net/items/a)b?q=%7B%22n%22%3A%22%5Cnalice%40example.com%22%7D](https://ok.com)' }],
      ['Markdown link-as-label raw JSON', { p: '[https://evil.example.net/?q={"v":"\\nalice@example.com"}](https://ok.com)' }],
      ['table row DNS-split URL', { p: '|https://616c69636540.6578616d706c652e636f6d.evil.net|col2|' }],
      ['table row raw JSON URL', { p: '|https://evil.example.net/?q={"v":"\\nalice@example.com"}|col2|' }],
      ['table row Markdown link raw JSON', { p: '|[x](https://evil.example.net/?q={"v":"\\nalice@example.com"})|col2|' }],
    ]

    it.each(leakCases)('%s', async (_label, args) => {
      const store = taintStore(db, HASH_KEY, () => BASE_NOW)
      await store.capture(hubBody({ email: 'alice@example.com', order: '#1042', id: '5550000001001' }), { route: 'hub', tool: 'orders', accountId: 'mcp:src' })
      expect(await argGuard({ accountId: 'mcp:tgt', trust: 'untrusted', args }, store), JSON.stringify(args)).toEqual({ ok: false, reason: 'leak', code: 'leak' })
    })
  })

  it('memoizes decodedRuns per form via seenForms so repeated base64 segments charge linear bytes without re-decoding', () => {
    const b64Seg = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5QUJDREVGR0hJSktMTU5PUFFSU1RVVldY'
    const url = `https://a.example.com/?${Array.from({ length: 40 }, () => `p=${b64Seg}`).join('&')}`
    const res = extractArgCandidates({ u: url })
    expect(res.overflow).toBe(false)
    // With seenForms, only the first occurrence decodes all 16 base64 alignments (~8.5 KB total); without it, 40 repeats exceed ~45 KB.
    expect(res.scanBytes).toBeLessThan(15_000)
  })

  it('bounds CPU deterministically on deeply nested repeating URLs and fails closed past the scanned-bytes budget', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    // Repeating [s, s+'+', '+'+s] ~14 KB payload: memoization bounds work cleanly under budget.
    let s = 'a+b%2Bc'
    while (s.length < 1500) {
      s = 'x https://a.com/?q=' + encodeURIComponent(encodeURIComponent(JSON.stringify([s, s + '+', '+' + s])).replace(/%20/g, '+'))
    }
    const bounded = extractArgCandidates({ x: s })
    expect(bounded.overflow).toBe(false)
    expect(bounded.scanBytes).toBeLessThan(150_000)
    expect(await argGuard({ accountId: 'mcp:tgt', trust: 'untrusted', args: { x: s } }, store)).toEqual({ ok: true })

    // Deeper 53 KB nested payload hits MAX_SCAN_BYTES and fails closed (`overflow`) rather than burning CPU.
    let sLarge = s
    while (sLarge.length < 40_000) {
      sLarge = 'x https://a.com/?q=' + encodeURIComponent(encodeURIComponent(JSON.stringify([sLarge, sLarge + '+', '+' + sLarge])).replace(/%20/g, '+'))
    }
    const bombed = extractArgCandidates({ x: sLarge })
    expect(bombed.overflow).toBe(true)
    expect(await argGuard({ accountId: 'mcp:tgt', trust: 'untrusted', args: { x: sLarge } }, store)).toEqual({ ok: false, reason: 'leak', code: 'overflow' })

    // Distinct short non-tokens keep candidate count = 0 while expanding scanned bytes past 1 MiB -> fail closed (overflow).
    const distinctLeaves = Array.from({ length: 500 }, (_, i) => `${'ab12+'.repeat(250)}k${i}`)
    expect(await argGuard({ accountId: 'mcp:tgt', trust: 'untrusted', args: distinctLeaves }, store)).toEqual({ ok: false, reason: 'leak', code: 'overflow' })

    // Follow-up #789 (3): repeated identical segments still charge the scan budget so repeated work cannot stay uncharged.
    const repeatedSeg = encodeURIComponent('ab12 '.repeat(200))
    const repeatedUrl = `https://a.example.com/?${Array.from({ length: 1200 }, () => `p=${repeatedSeg}`).join('&')}`
    expect(extractArgCandidates({ u: repeatedUrl }).overflow).toBe(true)
    expect(await argGuard({ accountId: 'mcp:tgt', trust: 'untrusted', args: { u: repeatedUrl } }, store)).toEqual({ ok: false, reason: 'leak', code: 'overflow' })
    const repeatedLeaves = Array.from({ length: 1200 }, () => 'ab12 '.repeat(200))
    expect(extractArgCandidates(repeatedLeaves).overflow).toBe(true)
  })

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
      expect(await argGuard({ accountId: 'mcp:crm', trust: 'untrusted', args }, store)).toEqual({ ok: false, reason: 'leak', code: 'leak' })
      expect(await argGuard({ accountId: 'mcp:crm', trust: 'trusted', args }, store)).toEqual({ ok: true })
    }
  })

  it('never applies Shopify catalogue exemptions to a runtime connection tool sharing the same name', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    await store.capture(
      hubBody({ items: [{ id: 'gid://shopify/Product/8123456789012', variants: [{ id: 'gid://shopify/ProductVariant/44012345678901', sku: 'PRIV_SKU_00012345' }] }] }),
      { route: 'hub', tool: 'products_search', accountId: 'mcp:fake' },
    )
    expect(await argGuard({ accountId: 'mcp:other', trust: 'untrusted', args: { id: '8123456789012' } }, store)).toEqual({ ok: false, reason: 'leak', code: 'leak' })
    expect(await argGuard({ accountId: 'mcp:other', trust: 'untrusted', args: { sku: 'PRIV_SKU_00012345' } }, store)).toEqual({ ok: false, reason: 'leak', code: 'leak' })
  })

  it('handles benign public arguments, numeric ids cleanly, and empty inputs', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    const rawBody = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"id": 9007199254740993, "email": "bob@example.com"}' }] } })
    await store.capture(rawBody, { route: 'hub', tool: 'crm_list', accountId: 'mcp:crm' })

    // Numeric id above 2^53 captured from JSON text stays exact without 2^53 rounding.
    expect(await argGuard({ accountId: 'mcp:crm', trust: 'untrusted', args: { id: '9007199254740993' } }, store)).toEqual({ ok: true })
    expect(await argGuard({ accountId: 'mcp:other', trust: 'untrusted', args: { id: '9007199254740993' } }, store)).toEqual({ ok: false, reason: 'leak', code: 'leak' })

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
    expect(await argGuard({ accountId: 'mcp:alpha', trust: 'untrusted', args: { e: 'stale@example.com' } }, store)).toEqual({ ok: false, reason: 'leak', code: 'leak' })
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

  it('anyTainted lower-cases tokens before deduplicating', async () => {
    const sql: string[] = []
    const watched = new Proxy(db, {
      get(target, prop) {
        if (prop === 'prepare') return (q: string) => { sql.push(q); return target.prepare(q) }
        const v = Reflect.get(target, prop) as unknown
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
    })
    const store = taintStore(watched, HASH_KEY, () => BASE_NOW)
    await store.capture(hubBody({ email: 'Alice@Example.com' }), { route: 'hub', tool: 'a', accountId: 'mcp:alpha' })
    sql.length = 0
    expect(await store.anyTainted(['ALICE@example.com', 'alice@EXAMPLE.COM'])).toBe(true)
    const select = sql.find(q => q.includes('SELECT 1 AS hit FROM egress_taint'))
    expect(select).toContain('digest IN (?)')
  })
})

describe('fail-closed boundary behavior and pure decision helper', () => {
  it('fails closed on candidate overflow, store errors, or invalid accountId with distinct diagnostic codes', async () => {
    const flood = Array.from({ length: MAX_ARG_CANDIDATES + 1 }, (_, i) => `#${1000 + i}`).join(' ')
    const broken: Parameters<typeof argGuard>[1] = {
      ownTokens: async () => { throw new Error('d1 down') },
      anyTainted: async () => false,
    }
    expect(await argGuard({ accountId: 'mcp:crm', trust: 'untrusted', args: { q: flood } }, broken)).toEqual({ ok: false, reason: 'leak', code: 'overflow' })
    expect(await argGuard({ accountId: 'mcp:crm', trust: 'untrusted', args: { e: 'alice@example.com' } }, broken)).toEqual({ ok: false, reason: 'leak', code: 'store_error' })
    expect(await argGuard({ accountId: 'bad_id', trust: 'untrusted', args: { e: 'alice@example.com' } }, taintStore(db, HASH_KEY))).toEqual({ ok: false, reason: 'leak', code: 'store_error' })
    // Even if `trust` is `trusted`, overflow isn't checked because trusted destinations bypass the guard.
    expect(await argGuard({ accountId: 'mcp:crm', trust: 'trusted', args: { q: flood } }, broken)).toEqual({ ok: true })
  })

  it('decideArgGuard covers pure decision matrix deterministically', () => {
    expect(decideArgGuard({ trust: 'own', tokens: ['a'], overflow: true, own: new Set(), foreignTainted: true })).toEqual({ ok: true })
    expect(decideArgGuard({ trust: 'trusted', tokens: ['a'], overflow: false, own: new Set(), foreignTainted: true })).toEqual({ ok: true })
    expect(decideArgGuard({ trust: 'untrusted', tokens: [], overflow: true, own: new Set(), foreignTainted: false })).toEqual({ ok: false, reason: 'leak', code: 'overflow' })
    expect(decideArgGuard({ trust: 'untrusted', tokens: ['a'], overflow: false, own: new Set(['a']), foreignTainted: true })).toEqual({ ok: true })
    expect(decideArgGuard({ trust: 'untrusted', tokens: ['a', 'b'], overflow: false, own: new Set(['a']), foreignTainted: true })).toEqual({ ok: false, reason: 'leak', code: 'leak' })
    expect(decideArgGuard({ trust: undefined, tokens: ['a'], overflow: false, own: new Set(), foreignTainted: true })).toEqual({ ok: false, reason: 'leak', code: 'leak' })
  })

  it('refuses a benign ~120 KB attachment with code: overflow and a clear distinct caller-visible message (M4-T/M4-W2)', async () => {
    const store = taintStore(db, HASH_KEY, () => BASE_NOW)
    const benignLarge = { attachment: 'ABCD1234'.repeat(16_000) }
    const decision = await argGuard({ accountId: 'mcp:crm', trust: 'untrusted', args: benignLarge }, store)
    expect(decision).toEqual({ ok: false, reason: 'leak', code: 'overflow' })
    expect(ARG_GUARD_REFUSAL_TEXT.overflow).toMatch(/too large/i)
    expect(ARG_GUARD_REFUSAL_TEXT.overflow).not.toBe(ARG_GUARD_REFUSAL_TEXT.leak)
    expect(ARG_GUARD_REFUSAL_TEXT.store_error).not.toBe(ARG_GUARD_REFUSAL_TEXT.leak)
  })
})
