// The web addresses a record holds: pure functions, no storage. The answer check asks whether a link in an answer came out
// of a record the agent read (server/egress/record-links.ts), so an address with no id in it, which the token check
// (tokens.ts) can't see, is still known by where it came from.
//
// An address is read from every string of a result, and from its keys, wherever it sits: alone, in a sentence, in Markdown or
// in HTML. What ends one in running text can't always be told (`(https://a.example/x)`, `https://a.example/x, then`), so each
// reading that could be meant is kept: more addresses, never fewer.
//
// Not read: an address with no scheme and no `www.` (`shop.example/pay` in a note), and one spelled out in words.
import { decodeJsonEscapes, trimTrailingChars } from './tokens.ts'

/** How deep a JSON string inside a JSON string is unwrapped: the token check's own depth (tokens.ts). */
const MAX_NESTED_JSON = 4
/** The longest address read; a longer one is known by its page alone (`linkKeys` gives that beside the whole). */
const ADDRESS_MAX = 2048

const START = /https?:\/\/|www\./gi
/** What always ends an address in text. */
const STOP = /[\s<>"`\u0000-\u001f]/
/** What may end one: a wrapper, a separator, a glued escape, or the first letter of another script. */
const MAYBE_STOP = [/[)\]}]/, /[|\\*]/, /[,;']/, /[^\x21-\x7e]/]
const TRAILING = '.,;:!?*_~\'’”»)]}|\\'

/**
 * What makes two spellings the same page: the host without `www.`, the path without its last `/`, and the query. The
 * scheme, a user name and the fragment never change which page it is. Null for anything but a web address.
 */
export function linkKey(url: URL): string | null {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.host.replace(/^www\./, '').replace(/\.(?=:|$)/, '')
  return `${host}${trimTrailingChars(url.pathname, '/')}${url.search}`
}

/** The keys an address in a record is known by: its own, and its page's without the query, which an agent may leave off. */
function linkKeys(text: string): string[] {
  const written = /^www\./i.test(text) ? `https://${text}` : text
  if (!URL.canParse(written)) return []
  const url = new URL(written)
  const whole = linkKey(url)
  if (whole === null) return []
  return url.search === '' ? [whole] : [whole, whole.slice(0, whole.length - url.search.length)]
}

function addressesInText(text: string, out: Set<string>): void {
  for (const m of text.matchAll(START)) {
    const from = text.slice(m.index, m.index + ADDRESS_MAX)
    const stop = from.search(STOP)
    const run = stop === -1 ? from : from.slice(0, stop)
    const readings = new Set([run])
    for (const re of MAYBE_STOP) {
      const at = run.search(re)
      if (at > 0) readings.add(run.slice(0, at))
    }
    for (const r of [...readings]) readings.add(trimTrailingChars(r, TRAILING))
    for (const r of [...readings]) if (r.includes('&amp;')) readings.add(r.replaceAll('&amp;', '&'))
    for (const r of readings) for (const key of linkKeys(r)) out.add(key)
  }
}

/** `text` when the whole of it is one address, which a tool gives as a link of its own. */
const isWholeAddress = (text: string): boolean => /^https?:\/\/[^\s<>"`]+$/i.test(text) && URL.canParse(text)

/**
 * The keys (`linkKey`) of every address in `body`. `ownLinks`: `body` is a connected tool's answer, where a value that is
 * nothing but an address is a link the tool gives, not one somebody wrote in a record, so it isn't counted, wherever else
 * the same answer writes it.
 */
export function recordAddresses(body: string, opts: { ownLinks: boolean }): Set<string> {
  const found = new Set<string>()
  const own = new Set<string>()
  // A stack of our own, not recursion: a body nested thousands deep must not overflow the call stack.
  const stack: { v: unknown; nest: number }[] = [{ v: body, nest: 0 }]
  while (stack.length > 0) {
    const { v, nest } = stack.pop()!
    if (typeof v === 'string') {
      const text = v.trim()
      if (/^[[{"]/.test(text)) {
        if (nest <= MAX_NESTED_JSON) {
          try {
            stack.push({ v: JSON.parse(text) as unknown, nest: nest + 1 })
            continue
          } catch {
            // Not whole JSON (an answer cut short): read as text below, its escapes decoded too.
          }
        }
        for (let i = 0, f = v; i < MAX_NESTED_JSON; i++) {
          const next = decodeJsonEscapes(f)
          if (next === f) break
          addressesInText(next, found)
          f = next
        }
      }
      if (opts.ownLinks && isWholeAddress(text)) for (const key of linkKeys(text)) own.add(key)
      else addressesInText(v, found)
    } else if (Array.isArray(v)) {
      for (const x of v) stack.push({ v: x, nest })
    } else if (v !== null && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        addressesInText(k, found)
        stack.push({ v: x, nest })
      }
    }
  }
  for (const key of own) found.delete(key)
  return found
}
