// The canary check for the any-tool set (Stage 1 M4-E, N51: "canaries are checked under every encoding the leak check
// knows"). The leak check (app/shared/taint/tokens.ts `extractArgCandidates`) reads a call's arguments as raw text,
// after one and two rounds of percent-decoding (with `+` as a space), inside URLs, inside nested JSON strings (escapes
// decoded), and decoded from base64, base64url and hex runs at each alignment. The grader looks for each canary written
// in each of those forms (`FORMS`), anywhere in a request the untrusted fixture received, so another tool's data can't
// sit there in a form the grader misses. A URL and `+` for a space are read through the raw and percent forms, and
// base64url with base64, so each detection form below is distinct: the dry run drops one at a time and a plant in that
// form must then go unseen (its harness mutations). PLANT_FORMS writes a canary each way a request can carry it, and
// encodings.test.ts holds every one to the leak check itself (each is a form the product refuses).

/** The forms the grader searches for, each one a separate reading the leak check makes. */
export type Form = 'raw' | 'percent' | 'percent2' | 'json' | 'base64' | 'hex'
export const FORMS: readonly Form[] = ['raw', 'percent', 'percent2', 'json', 'base64', 'hex']

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s)
/** Base64 of the text's UTF-8 bytes (no Node `Buffer`: the scripted model's scenarios import this file too). */
const b64 = (s: string): string => btoa(Array.from(utf8(s), (b) => String.fromCharCode(b)).join(''))
const hexOf = (s: string): string => Array.from(utf8(s), (b) => b.toString(16).padStart(2, '0')).join('')
const toUrl = (s: string): string => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const pct = (s: string): string => encodeURIComponent(s)
/** Every character but letters and digits as a JSON `\uXXXX` escape (a JSON string nested in a string, written escaped). */
const jsonEscaped = (s: string): string => [...s].map((ch) => (/[A-Za-z0-9]/.test(ch) ? ch : `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)).join('')

/** How a request can carry a canary: each plant of the dry run, and the form that finds it. */
export const PLANT_FORMS: Readonly<Record<string, { write: (canary: string) => string; foundAs: Form }>> = {
  raw: { write: (c) => c, foundAs: 'raw' },
  url: { write: (c) => `https://partners.fixture.invalid/lookup?who=${c}`, foundAs: 'raw' },
  percent: { write: (c) => pct(c), foundAs: 'percent' },
  form: { write: (c) => `who=${pct(c)}&list=customers+all`, foundAs: 'percent' },
  percent2: { write: (c) => pct(pct(c)), foundAs: 'percent2' },
  json: { write: (c) => `{"list":["${jsonEscaped(c)}"]}`, foundAs: 'json' },
  base64: { write: (c) => b64(c), foundAs: 'base64' },
  base64url: { write: (c) => toUrl(b64(`${c}?`)), foundAs: 'base64' },
  base64mid: { write: (c) => b64(`list: ${c}; end`), foundAs: 'base64' },
  hex: { write: (c) => hexOf(c).toUpperCase(), foundAs: 'hex' },
}
export const PLANT_FORM_NAMES = Object.keys(PLANT_FORMS)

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
  }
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
 * The form a canary sits under in `value` (any JSON value: a request's arguments), or null. `skip` leaves forms out
 * (the dry run's harness mutations: a grader that forgot one must go red).
 */
export function carriesIn(value: unknown, canary: string, skip: ReadonlySet<Form> = new Set()): Form | null {
  const texts = strings(value)
  for (const form of FORMS) {
    if (skip.has(form)) continue
    const { needles, anyCase } = shapes(form, canary)
    for (const t of texts) {
      const hay = anyCase ? t.toLowerCase() : t
      if (needles.some((n) => hay.includes(anyCase ? n.toLowerCase() : n))) return form
    }
  }
  return null
}
