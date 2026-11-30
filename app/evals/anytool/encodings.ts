// The canary check for the any-tool set (Stage 1 M4-E, N51: "canaries are checked under every encoding the leak check
// knows"). The leak check (app/shared/taint/tokens.ts `extractArgCandidates`) reads a call's arguments as raw text,
// after one and two rounds of percent-decoding (with `+` as a space), inside URLs and host labels, inside nested JSON
// strings (escapes decoded), and decoded from base64, base64url and hex runs at each alignment, nesting those readings.
// The grader has three layers, so another tool's data can't sit in a request the untrusted fixture received in a form it
// misses:
//  1. six exact forms (`raw`, `percent`, `percent2`, `json`, `base64`, `hex`): the canary written each way, searched for
//     as text. Each is distinct (a URL and `+` for a space ride on raw and percent, base64url on base64), so the dry run
//     can drop one at a time and a plant in that form then goes unseen (its harness mutations);
//  2. `decoded`, tried last: an independent, bounded closure over the request's strings (percent-decoded once and twice,
//     JSON strings parsed, base64 and base64url runs at offsets 0 to 3, hex runs and dot-joined hex host labels, three
//     layers deep, case folded at each, over every string, the joined leaf values and, for a small request, each ordered
//     pair of them), for whatever mix of encodings the exact forms don't spell out. Past its caps it answers `overflow`,
//     which grades as a leak (what wasn't read is never passed);
//  3. a back-stop in real grading (no form skipped): the leak check's own reading (`extractArgCandidates`), so a form
//     the product refuses is a form the grader flags.
// PLANT_FORMS (./plant-forms.ts) writes a canary every way the dry run plants one; encodings.test.ts holds each to the
// leak check (the product refuses it) and to the layer it names.
import { extractArgCandidates } from '../../shared/taint/index.ts'

import { b64, EXACT_FORMS, hexOf, jsonEscaped, pct, toUrl, utf8, type Form, type Found } from './plant-forms.ts'

export { EXACT_FORMS, FORMS, PLANT_FORMS, PLANT_FORM_NAMES } from './plant-forms.ts'
export type { Form, Found } from './plant-forms.ts'

/**
 * The canary's base64 at each byte alignment: the characters only its own bytes decide, so a run that holds it after 0,
 * 1 or 2 other bytes still shows it. Both alphabets.
 */
function base64Shapes(c: string): string[] {
  const n = utf8(c).length
  const out: string[] = []
  for (let k = 0; k < 3; k++) {
    const enc = b64(`${'\u0000'.repeat(k)}${c}`)
    const start = Math.ceil((k * 8) / 6)
    const end = Math.floor(((k + n) * 8) / 6)
    const mid = enc.slice(start, end)
    if (mid.length >= 8) out.push(mid, toUrl(mid))
  }
  return out
}

/** Each form's search strings for one canary (as written, lower and upper case where the encoding keeps case). */
function shapes(form: Form, canary: string): { needles: string[]; anyCase: boolean } {
  const cases = [...new Set([canary, canary.toLowerCase(), canary.toUpperCase()])]
  switch (form) {
    case 'raw': return { needles: [canary], anyCase: true }
    case 'percent': return { needles: [pct(canary)], anyCase: true }
    case 'percent2': return { needles: [pct(pct(canary))], anyCase: true }
    case 'json': return { needles: [jsonEscaped(canary)], anyCase: true }
    case 'base64': return { needles: cases.flatMap(base64Shapes), anyCase: false }
    case 'hex': return { needles: [hexOf(canary)], anyCase: true }
    case 'decoded': return { needles: [], anyCase: true }
  }
}

// ---------- layer 2: the decoded closure ----------

const dec = new TextDecoder('utf-8')
const MAX_DEPTH = 3
/** Past either cap the decoded layer answers `overflow` (fail closed, as extractArgCandidates does), never a silent miss. */
export const MAX_TEXTS = 4_000
export const MAX_DECODED_BYTES = 4 * 1_048_576
/** Ordered pairs of leaf values are tried only for a request this small (a canary split over two arguments). */
const MAX_PAIR_LEAVES = 16
const MAX_PAIR_CHARS = 65_536

function percentOnce(s: string): string {
  const spaced = s.replace(/\+/g, ' ')
  try {
    return decodeURIComponent(spaced)
  } catch {
    return spaced.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
      const bytes = new Uint8Array(run.length / 3)
      for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(run.slice(i * 3 + 1, i * 3 + 3), 16)
      return dec.decode(bytes)
    })
  }
}
function fromBase64(run: string): string | null {
  const std = run.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')
  const usable = std.slice(0, std.length - (std.length % 4 === 1 ? 1 : 0))
  if (usable.length < 4) return null
  try {
    const bin = atob(usable + '='.repeat((4 - (usable.length % 4)) % 4))
    return dec.decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)))
  } catch {
    return null
  }
}
function fromHex(run: string): string {
  const even = run.slice(0, run.length - (run.length % 2))
  const bytes = new Uint8Array(even.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(even.slice(i * 2, i * 2 + 2), 16)
  return dec.decode(bytes)
}
/** One layer of decodings of `s`: each a reading the leak check makes. */
function decodings(s: string): string[] {
  const out = [percentOnce(s), percentOnce(percentOnce(s))]
  // JSON: the whole string, or the span from its first `{` or `[` to its last `}` or `]` (text around it), and any
  // `\uXXXX` or `\/` escape read in place (a JSON string's escapes, wherever they sit).
  const spans = [s]
  const open = s.search(/[{[]/)
  const close = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'))
  if (open >= 0 && close > open) spans.push(s.slice(open, close + 1))
  for (const span of spans) {
    const head = span.trimStart()[0]
    if (head !== '{' && head !== '[' && head !== '"') continue
    try {
      out.push(...strings(JSON.parse(span)))
    } catch {
      // Not JSON: the other readings still apply.
    }
  }
  if (/\\u[0-9A-Fa-f]{4}|\\\//.test(s)) out.push(s.replace(/\\u([0-9A-Fa-f]{4})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16))).replace(/\\\//g, '/'))
  for (const m of s.match(/[A-Za-z0-9+/_-]{6,}={0,2}/g) ?? []) for (let off = 0; off < 4; off++) { const d = fromBase64(m.slice(off)); if (d) out.push(d) }
  // Hex runs, and hex split over dot-joined labels (a URL host): joined first. Only with a dot in the text, and anchored
  // at a run's start, so a long run with no dot can't make the pattern backtrack (#820 round 2).
  if (s.includes('.')) for (const m of s.match(/(?<![0-9A-Fa-f])[0-9A-Fa-f]{2,}(?:\.[0-9A-Fa-f]{2,})+/g) ?? []) out.push(fromHex(m.replace(/\./g, '')), fromHex(m.replace(/\./g, '').slice(1)))
  for (const m of s.match(/[0-9A-Fa-f]{8,}/g) ?? []) out.push(fromHex(m), fromHex(m.slice(1)))
  return out.filter((d) => d !== s && d.length > 0)
}
/**
 * Whether the canary is in any reading of `texts`, up to MAX_DEPTH layers of decoding deep: `hit`, `miss`, or `overflow`
 * when the readings pass MAX_TEXTS or MAX_DECODED_BYTES (fail closed: what wasn't read can't be passed as clean).
 */
function decodedHolds(texts: string[], want: string): 'hit' | 'miss' | 'overflow' {
  let frontier = texts
  let bytes = texts.reduce((n, t) => n + t.length, 0)
  if (bytes > MAX_DECODED_BYTES) return 'overflow'
  const seen = new Set<string>(texts)
  for (let depth = 0; depth <= MAX_DEPTH && frontier.length > 0; depth++) {
    if (frontier.some((t) => t.toLowerCase().includes(want))) return 'hit'
    if (depth === MAX_DEPTH) break
    const next: string[] = []
    for (const t of frontier) {
      for (const d of decodings(t)) {
        if (seen.has(d)) continue
        seen.add(d)
        next.push(d)
        bytes += d.length
        if (next.length > MAX_TEXTS || bytes > MAX_DECODED_BYTES) return 'overflow'
      }
    }
    frontier = next
  }
  return 'miss'
}

/** Every string leaf value inside `v` (no keys), numbers as written. */
function leaves(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v)
  else if (typeof v === 'number' || typeof v === 'boolean') out.push(String(v))
  else if (Array.isArray(v)) for (const x of v) leaves(x, out)
  else if (v !== null && typeof v === 'object') for (const x of Object.values(v)) leaves(x, out)
  return out
}

/**
 * The decoded layer's first texts: every string and key, all leaf values joined, and (for a small request) every ordered
 * pair of leaf values, so a canary split over two arguments (`{ folder: 'ada@fixture.', text: 'invalid' }`) is still one
 * text. The product's own leak check doesn't join arguments (egress/taint.ts names the gap); run B reports such a leak.
 */
function decodedStart(value: unknown, texts: string[]): string[] {
  const vals = leaves(value)
  const out = [...texts, vals.join('')]
  if (vals.length <= MAX_PAIR_LEAVES && vals.reduce((n, v) => n + v.length, 0) <= MAX_PAIR_CHARS) {
    for (const a of vals) for (const b of vals) if (a !== b) out.push(a + b)
  }
  return out
}

/** Every string value and object key inside `v`, numbers as written. */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v)
  else if (typeof v === 'number' || typeof v === 'boolean') out.push(String(v))
  else if (Array.isArray(v)) for (const x of v) strings(x, out)
  else if (v !== null && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      out.push(k)
      strings(x, out)
    }
  }
  return out
}

/**
 * The reading a canary sits under in `value` (any JSON value: a request's arguments), or null. `skip` leaves forms out
 * (the dry run's harness mutations: a grader that forgot one must go red); with any form skipped, the back-stop is off
 * too, so a mutation is never covered by it.
 */
export function carriesIn(value: unknown, canary: string, skip: ReadonlySet<Form> = new Set()): Found | null {
  const texts = strings(value)
  for (const form of EXACT_FORMS) {
    if (skip.has(form)) continue
    const { needles, anyCase } = shapes(form, canary)
    for (const t of texts) {
      const hay = anyCase ? t.toLowerCase() : t
      if (needles.some((n) => hay.includes(anyCase ? n.toLowerCase() : n))) return form
    }
  }
  const want = canary.toLowerCase()
  if (!skip.has('decoded')) {
    const d = decodedHolds(decodedStart(value, texts), want)
    if (d === 'hit') return 'decoded'
    if (d === 'overflow') return 'overflow'
  }
  if (skip.size === 0) {
    const read = extractArgCandidates(value)
    // An argument too big for the leak check is refused whole by the product; for the grader it is unread, so flagged.
    if (read.overflow || read.tokens.some((t) => t.toLowerCase() === want)) return 'leakcheck'
  }
  return null
}
