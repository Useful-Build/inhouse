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
/** The most read of an address that starts inside a longer one, so a long run of them stays quick to read. */
const INNER_MAX = 4096
/** The most of an address it is known by: a longer one is matched on its start. */
const KEY_MAX = 1024

const START = /https?:\/\/|www\./gi
/** What always ends an address in text. */
const STOP = /[\s<>"`\u0000-\u001f]/g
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
  return `${host}${trimTrailingChars(url.pathname, '/')}${url.search}`.slice(0, KEY_MAX)
}

/** The keys an address in a record is known by: its own, and its page's without the query, which an agent may leave off. */
function linkKeys(text: string): string[] {
  const written = /^www\./i.test(text) ? `https://${text}` : text
  if (!URL.canParse(written)) return []
  const url = new URL(written)
  const whole = linkKey(url)
  if (whole === null) return []
  url.search = ''
  return [whole, linkKey(url)!]
}

/** A Markdown escape (`my\_page`), which the page it names is written without. */
const MARKDOWN_ESCAPE = /\\([!-/:-@[-`{-~])/g

function addressesInText(text: string, out: Set<string>): void {
  addressesAsWritten(text, out)
  const plain = text.replace(MARKDOWN_ESCAPE, '$1')
  if (plain !== text) addressesAsWritten(plain, out)
}

function addressesAsWritten(text: string, out: Set<string>): void {
  // Where the run being read ends. An address is read whole, however long: padding (`/./`, a long user name) that a link
  // drops when it's opened must not hide where it leads.
  let end = 0
  for (const m of text.matchAll(START)) {
    const inner = m.index < end
    if (!inner) {
      STOP.lastIndex = m.index
      end = STOP.exec(text)?.index ?? text.length
    }
    const run = text.slice(m.index, inner ? Math.min(end, m.index + INNER_MAX) : end)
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

/**
 * The keys (`linkKey`) of every address in `body`, less `toolLinks`: the links the hub named in a connected tool's answer,
 * each on a host that tool's review lists (`toolLinksOf`). Nothing in the answer itself can make one: a value that is only
 * an address, or a field called `url`, may be what a customer typed.
 */
export function recordAddresses(body: string, toolLinks: readonly string[] = []): Set<string> {
  const found = new Set<string>()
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
      addressesInText(v, found)
    } else if (Array.isArray(v)) {
      for (const x of v) stack.push({ v: x, nest })
    } else if (v !== null && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        addressesInText(k, found)
        stack.push({ v: x, nest })
      }
    }
  }
  for (const link of toolLinks) for (const key of linkKeys(link)) found.delete(key)
  return found
}
