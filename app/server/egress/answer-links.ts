// The answer-side link check (Stage 2 S-26, PR-8). Since prompt v11 the agent may give a source's address (a page web
// search returned or web fetch opened in the chat, a link in an approved brand fact or a team skill); the prompt says it
// never repeats one from a record, file or message. That rule only guides the agent: this check is the guard. Every web
// address in an answer's text goes through the fetch leak check's own `taint.checkUrl` (egress/taint.ts) before the
// answer is stored, and one that carries a token the brand's tools, files or messages returned in the last 7 days is
// replaced with "[link removed]". It runs in the `/events/` route, on each pushed batch before the BrandAgent ingests
// it, so the stored events, the chat, the D1 copy and everything read from them only ever hold the cleaned text.
//
// What counts as an address: an `http://` or `https://` URL, or one starting `www.` (GFM links that one too), in any
// case. An address runs to the next space, `<`, `>`, backtick or the next address's start; trailing punctuation that
// can't carry data (`.`, `)`, `]`, `*` and the like) is left outside it, so Markdown around it stays intact. An address
// that doesn't parse is removed too (fail closed). A removed link's Markdown is tidied: `[label]([link removed])`
// becomes `label [link removed]`, and `<[link removed]>` becomes `[link removed]`.
//
// Known gaps (beyond the leak check's own, egress/taint.ts): an address with no scheme and no `www.`
// (`evil.example/p?e=...`); an address spelled with HTML character references or split across Markdown; a link inside
// a file the agent makes (the file skills' rule is prompt only); and a token-free address copied from a record, which
// the prompt forbids and the chat shows as text unless its host is on the brand's web list.
import type { RunEvent } from '../../shared/protocol/index.ts'

export const LINK_REMOVED = '[link removed]'

/** Where each address starts: a scheme, or a `www.` that doesn't continue a word or another address. */
const ADDRESS_START = /https?:\/\/|(?<![\w.@/-])www\./gi
/** Characters that end an address: what ends a GFM autolink, plus the backtick of a code span. */
const ADDRESS_END = /[\s<>`]/
/** Trailing characters left outside an address: punctuation and Markdown marks, none of which carries data. */
const TRAILING = /[.,;:!?'"()[\]{}*_~|]+$/

export interface AddressSpan { start: number; end: number; address: string }

/** Every address in `text`, in order, as its span (the trailing punctuation left out). */
export function answerAddresses(text: string): AddressSpan[] {
  const starts = [...text.matchAll(ADDRESS_START)].map(m => m.index)
  const spans: AddressSpan[] = []
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i]!
    if (spans.length > 0 && start < spans[spans.length - 1]!.end) continue
    let end = start
    const limit = i + 1 < starts.length ? starts[i + 1]! : text.length
    while (end < limit && !ADDRESS_END.test(text[end]!)) end++
    const address = text.slice(start, end).replace(TRAILING, '')
    spans.push({ start, end: start + address.length, address })
  }
  return spans
}

/** The address as the browser would open it, or null when it doesn't parse (or names nothing past its scheme). */
function addressUrl(address: string): URL | null {
  const href = /^www\./i.test(address) ? `https://${address}` : address
  if (/^https?:\/\/$/i.test(href)) return null
  try {
    return new URL(href)
  } catch {
    return null
  }
}

/** Whether an address leaks: true when the leak check refuses it, and when it doesn't parse (fail closed). */
export type CheckAddress = (url: URL) => Promise<boolean>

/**
 * The text with every leaking address replaced by `LINK_REMOVED`, and how many were. Scheme-only text (`https://`
 * alone) is no address and stays. Each distinct address is checked once; a check that throws fails the whole clean.
 */
export async function cleanAnswerLinks(text: string, leaks: CheckAddress): Promise<{ text: string; removed: number }> {
  const spans = answerAddresses(text).filter(s => !/^(?:https?:\/\/|www\.)$/i.test(s.address))
  if (spans.length === 0) return { text, removed: 0 }
  const verdicts = new Map<string, Promise<boolean>>()
  const verdict = (address: string): Promise<boolean> => {
    let v = verdicts.get(address)
    if (v === undefined) {
      const url = addressUrl(address)
      v = url === null ? Promise.resolve(true) : leaks(url)
      verdicts.set(address, v)
    }
    return v
  }
  const removed = await Promise.all(spans.map(s => verdict(s.address)))
  if (!removed.includes(true)) return { text, removed: 0 }
  let out = ''
  let at = 0
  spans.forEach((s, i) => {
    if (!removed[i]) return
    out += text.slice(at, s.start) + LINK_REMOVED
    at = s.end
  })
  out += text.slice(at)
  return { text: tidy(out), removed: removed.filter(Boolean).length }
}

const ESCAPED = LINK_REMOVED.replace(/[[\]]/g, m => `\\${m}`)
/** `[label](<removed> "title")` (or an image's `![alt](...)`) to `label [link removed]`; `<[link removed]>` to `[link removed]`. */
const MD_LINK = new RegExp(`!?\\[([^\\]\\n]*)\\]\\(\\s*<?${ESCAPED}>?(?:\\s+(?:"[^"\\n]*"|'[^'\\n]*'))?\\s*\\)`, 'g')
const ANGLE = new RegExp(`<${ESCAPED}>`, 'g')
const tidy = (text: string) => text.replace(MD_LINK, (_, label: string) => (label.trim() === '' ? LINK_REMOVED : `${label} ${LINK_REMOVED}`)).replace(ANGLE, LINK_REMOVED)

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * A pushed batch with every assistant text block cleaned (the blocks that become an answer's text parts,
 * brand-agent/map-events.ts), and how many addresses were removed. Every other event, and every other field of an
 * assistant message, is passed on as it came.
 */
export async function cleanPushedAnswers(events: RunEvent[], leaks: CheckAddress): Promise<{ events: RunEvent[]; removed: number }> {
  let removed = 0
  const out = await Promise.all(events.map(async ev => {
    if (ev.type !== 'sdk' || ev.message.type !== 'assistant' || !isRecord(ev.message.message) || !Array.isArray(ev.message.message.content)) return ev
    const inner = ev.message.message
    const content = inner.content as unknown[]
    let changed = false
    const blocks = await Promise.all(content.map(async block => {
      if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') return block
      const clean = await cleanAnswerLinks(block.text, leaks)
      if (clean.removed === 0) return block
      removed += clean.removed
      changed = true
      return { ...block, text: clean.text }
    }))
    return changed ? { ...ev, message: { ...ev.message, message: { ...inner, content: blocks } } } : ev
  }))
  return { events: out, removed }
}
