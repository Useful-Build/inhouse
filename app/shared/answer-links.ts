// Where a chat answer's text can carry a web address, as the chat's Markdown (CommonMark plus GFM) can link or show it
// (Stage 2 S-26). Pure, no imports: the egress runs every address found here through the leak check before the answer is
// stored (server/egress/answer-links.ts), re-scans what it leaves, and the chat's tests render the result.
//
// The scan over-approximates the renderer rather than parse like it: it never masks link syntax, so a title, a label or a
// definition that is really text is scanned too. It reads two views of the text:
// - as written, and as CommonMark decodes it (backslash escapes dropped, character references decoded), with each place
//   in the decoded view mapped back to the span it came from, so `&#104;ttps:`, `https&colon;`, `https\:` and `www\.`
//   count;
// - in both, a bare address starts at every `http:`, `https:` or `www.` (any case, after any character) and runs to the
//   next space (remark-gfm links an address in a decoded text node through a `<`), with the trailing punctuation GFM leaves out of a link (`.`, `,`, `:`, `!`, `?`, `*`, `_`, `~`,
//   quotes, a backtick, `>`, an unbalanced `)`, `]` or `}`) left outside it, so `https://[2001:db8::1]/` and
//   `https://en.wikipedia.org/wiki/Foo_(bar)` are kept whole;
// - as written, every destination after `](` or `]:` (plain, or `<...>` with a space allowed inside) and every autolink
//   `<scheme:...>`: each checked as written and decoded, read on its own and against the page, so `https:host`,
//   `https:/host` and `//host` count.
// Places that overlap are one place: replaced whole when any of its forms leaks. A form that names the web but won't
// parse, or holds a named character reference this file doesn't know, can't be checked: it counts as leaking (fail
// closed). Everything that resolves to the app's own page (a relative path, `#note`) or to another scheme (`mailto:`)
// isn't a web address and isn't checked.
//
// The work is linear with a hard budget (`workBudget`): a text that would take more is reported as overflowing, and the
// egress replaces the whole answer with `ANSWER_REMOVED`.
export const LINK_REMOVED = '[link removed]'
/**
 * The mark the egress puts on each assistant text block it checked (replacing anything the runner sent under that key).
 * The BrandAgent carries it to the text part as `linksChecked: true`, and the chat prints a blocked link's address only
 * for such a part: an answer stored before the check (or by any other path) shows its label alone.
 */
export const LINKS_CHECKED = 'inhouse_links_checked'
/** What an answer becomes when its text is past the scan's work budget: no part of it can be checked, so none is kept. */
export const ANSWER_REMOVED = '[answer removed: it held more links than Inhouse could check]'

/** One form of a place in the text, and the web address it opens (null: it names the web but can't be read). */
export interface AddressForm { text: string; url: URL | null }
/** A place in the text that holds an address: the span to replace when one of its forms leaks, and every form to check. */
export interface AddressCandidate { start: number; end: number; forms: AddressForm[] }

/** What relative destinations resolve against: the app's own page, never a web host an answer can name. */
const PAGE = 'https://app.invalid/'

/**
 * The named character references that spell a URL's ASCII punctuation, plus the common text ones. Any other named
 * reference in an address makes it unreadable here (fail closed): the full HTML list is 2,000 names.
 */
const NAMED: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', commat: '@', num: '#', percnt: '%', sol: '/', bsol: '\\',
  colon: ':', semi: ';', period: '.', comma: ',', lowbar: '_', UnderBar: '_', hyphen: '‐', dash: '‐', quest: '?',
  equals: '=', plus: '+', excl: '!', dollar: '$', lpar: '(', rpar: ')', lsqb: '[', rsqb: ']', lbrack: '[', rbrack: ']',
  lcub: '{', rcub: '}', lbrace: '{', rbrace: '}', ast: '*', midast: '*', verbar: '|', vert: '|', VerticalLine: '|',
  Hat: '^', grave: '`', DiacriticalGrave: '`', tilde: '~', DiacriticalTilde: '~', NewLine: '\n', Tab: '\t',
}

/** The text as CommonMark reads a destination: escapes dropped, character references decoded; `unknown` when a name isn't known. */
export function resolveMarkdown(text: string): { text: string; unknown: boolean } {
  let unknown = false
  const out = text
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{0,31}));/g, (whole, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (name !== undefined) {
        if (Object.hasOwn(NAMED, name)) return NAMED[name]!
        unknown = true
        return whole
      }
      const code = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex!, 16)
      return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '�' : String.fromCodePoint(code)
    })
  return { text: out, unknown }
}

/** Whether `text` names the web on its own: a scheme of http or https (any case, any slashes), `//` or `www.`. */
const NAMES_WEB = /^\s*(?:https?:|\/\/|www\.)/i

const isWeb = (u: URL | null): u is URL => u !== null && (u.protocol === 'http:' || u.protocol === 'https:')
const parse = (href: string, base?: string): URL | null => {
  try {
    return new URL(href, base)
  } catch {
    return null
  }
}

/**
 * The forms of one place: as written and (with `decode`) as CommonMark resolves it, each read on its own (`https:host`
 * names `host`) and against the page (as a browser resolves it there), each distinct address once. One that names the web
 * but can't be read, or holds a named reference this file doesn't know, is a form with no address (fail closed). Empty: no
 * web address (a relative path, an in-app route, another scheme).
 */
function formsOf(raw: string, decode = true): AddressForm[] {
  const forms: AddressForm[] = []
  const add = (text: string, url: URL | null) => {
    if (!forms.some(f => f.text === text && (f.url?.href ?? null) === (url?.href ?? null))) forms.push({ text, url })
  }
  const views: [string, boolean][] = [[raw, false]]
  if (decode) {
    const resolved = resolveMarkdown(raw)
    views.push([resolved.text, resolved.unknown])
  }
  for (const [text, unknown] of views) {
    const names = NAMES_WEB.test(text)
    const href = /^\s*www\./i.test(text) ? `https://${text.trim()}` : text
    const own = parse(href)
    const onPage = parse(href, PAGE)
    if (!names && !isWeb(own)) continue
    if (unknown || (!isWeb(own) && !isWeb(onPage))) {
      add(text, null)
      continue
    }
    if (isWeb(own)) add(text, own)
    // The page's own address (a path under it) only when the text named the web: `https:host/p` read on an https page.
    if (isWeb(onPage) && names) add(text, onPage)
    // The parser rewrites what it reads (a `..` segment dropped, a number host read as an IPv4 address, a host's case or
    // encoding changed), which can take a token out of the address it hands the check. When it rewrote this one, the text as
    // written is checked too, carried in a query the leak check reads.
    const shown = isWeb(own) ? own : onPage!
    if (!lossless(text, shown)) add(text, writtenForm(text))
  }
  return forms
}

/** Whether the parser wrote `url` from `text` without changing what it holds: equal, or with only `https://` or a final `/` added. */
const lossless = (text: string, url: URL) => {
  const t = text.trim()
  return [t, `${t}/`, `https://${t}`, `https://${t}/`].includes(url.href)
}

/** A stand-in address whose query holds `text` as written (only `#` and spaces escaped), so the leak check reads every character of it. */
const WRITTEN = 'https://written.invalid/?a='
const writtenForm = (text: string) => new URL(WRITTEN + text.replace(/[#\s%]/g, c => encodeURIComponent(c)))

/** The most work a scan of `length` characters may do, in steps (a character read, or four per character parsed as a URL). */
export const workBudget = (length: number) => 64 * length + 10_000

class Overflow extends Error {}

/** A view of the text and, for each of its characters, the span of the text it came from. */
interface View { text: string; from: Int32Array; to: Int32Array }

const ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{0,31}));/y

/** `text` as CommonMark decodes it (escapes dropped, known character references decoded), mapped back character by character. */
function decodedView(text: string): View {
  let out = ''
  const from: number[] = []
  const to: number[] = []
  const emit = (s: string, a: number, b: number) => {
    out += s
    for (let k = 0; k < s.length; k++) { from.push(a); to.push(b) }
  }
  for (let i = 0; i < text.length;) {
    const c = text[i]!
    if (c === '\\' && i + 1 < text.length && /[!-/:-@[-`{-~]/.test(text[i + 1]!)) {
      emit(text[i + 1]!, i, i + 2)
      i += 2
      continue
    }
    if (c === '&') {
      ENTITY.lastIndex = i
      const m = ENTITY.exec(text)
      if (m !== null) {
        const [whole, dec, hex, name] = m
        const end = i + whole.length
        if (name !== undefined) {
          if (Object.hasOwn(NAMED, name)) emit(NAMED[name]!, i, end)
          else emit(whole, i, end)
        } else {
          const code = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex!, 16)
          emit(code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '\uFFFD' : String.fromCodePoint(code), i, end)
        }
        i = end
        continue
      }
    }
    emit(c, i, i + 1)
    i++
  }
  return { text: out, from: Int32Array.from(from), to: Int32Array.from(to) }
}

const BARE_START = /https?:|www\./gi
/** Trailing characters GFM leaves out of a bare link, plus quotes, a code span's closing backtick and an autolink's `>`. */
const TRAIL = new Set([...'.,:;!?*_~\'"`>'])
const CLOSERS: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' }

/** The bare addresses in one view, as spans of the view: linear, with every step charged to the budget. */
function bareSpans(view: string, charge: (n: number) => void): { start: number; end: number }[] {
  const n = view.length
  // Where the run from each position ends (the next space: remark-gfm links a bare address in a decoded text node up to
  // whitespace, a `<` included), and running counts of each bracket.
  const stop = new Int32Array(n + 1)
  stop[n] = n
  for (let i = n - 1; i >= 0; i--) stop[i] = /\s/.test(view[i]!) ? i : stop[i + 1]!
  const counts: Record<string, Int32Array> = {}
  for (const b of '()[]{}') counts[b] = new Int32Array(n + 1)
  const alnum = new Int32Array(n + 1)
  for (let i = 0; i < n; i++) {
    for (const b of '()[]{}') counts[b]![i + 1] = counts[b]![i]! + (view[i] === b ? 1 : 0)
    alnum[i + 1] = alnum[i]! + (/[A-Za-z0-9]/.test(view[i]!) ? 1 : 0)
  }
  charge(8 * n)
  const count = (b: string, s: number, e: number) => counts[b]![e]! - counts[b]![s]!
  const spans: { start: number; end: number }[] = []
  for (const m of view.matchAll(BARE_START)) {
    const s = m.index
    let end = stop[s]!
    for (;;) {
      charge(1)
      if (end <= s) break
      const last = view[end - 1]!
      if (TRAIL.has(last)) { end--; continue }
      const open = CLOSERS[last]
      if (open !== undefined && count(open, s, end) < count(last, s, end)) { end--; continue }
      break
    }
    // A scheme with nothing after it ("https:" in a sentence) names no address.
    if (end <= s + m[0].length || alnum[end]! - alnum[s + m[0].length]! === 0) continue
    spans.push({ start: s, end })
  }
  return spans
}

/** Where a link destination ends, CommonMark's way: `<...>` on one line, or a run with balanced parentheses and no space. */
function destinationAt(text: string, from: number, charge: (n: number) => void): { start: number; end: number } | null {
  if (text[from] === '<') {
    for (let i = from + 1; i < text.length; i++) {
      charge(1)
      const c = text[i]!
      if (c === '\\' && i + 1 < text.length) { i++; continue }
      if (c === '\n' || c === '<') return null
      if (c === '>') return { start: from + 1, end: i }
    }
    return null
  }
  let depth = 0
  let i = from
  for (; i < text.length; i++) {
    charge(1)
    const c = text[i]!
    if (c === '\\' && i + 1 < text.length && /[!-/:-@[-`{-~]/.test(text[i + 1]!)) { i++; continue }
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c < ' ') break
    if (c === '(') depth++
    else if (c === ')') { if (depth === 0) break; depth-- }
  }
  // An unbalanced run still names what a destination would: over-read rather than miss.
  return i === from ? null : { start: from, end: i }
}

/** Skips spaces and tabs, and at most one line break, from `i`. */
function skipSpace(text: string, i: number): number {
  let newline = false
  while (i < text.length) {
    const c = text[i]
    if (c === ' ' || c === '\t') i++
    else if (c === '\n' && !newline) { newline = true; i++ }
    else break
  }
  return i
}

/** A scan: the places that can carry an address (merged where they overlap, in order), the work it took, and whether it ran out of budget. */
export interface Scan { candidates: AddressCandidate[]; steps: number; overflow: boolean }

/** Every place in `text` that can carry a web address, within the work budget. */
export function scanAddresses(text: string, budget = workBudget(text.length)): Scan {
  let steps = 0
  const charge = (k: number) => {
    steps += k
    if (steps > budget) throw new Overflow()
  }
  const found: AddressCandidate[] = []
  const place = (start: number, end: number, forms: AddressForm[]) => { if (forms.length > 0) found.push({ start, end, forms }) }
  const formsAt = (start: number, end: number, decode = true) => {
    charge(4 * (end - start))
    return formsOf(text.slice(start, end), decode)
  }
  try {
    // Destinations: after `](` (a link or image) and `]:` (a definition), whether or not the rest makes one.
    for (const marker of ['](', ']:']) {
      for (let i = text.indexOf(marker); i >= 0; i = text.indexOf(marker, i + 1)) {
        charge(1)
        const d = destinationAt(text, skipSpace(text, i + 2), charge)
        if (d !== null) place(d.start, d.end, formsAt(d.start, d.end))
      }
    }
    // Autolinks: `<scheme:...>`, whole.
    for (const m of text.matchAll(/<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/g)) {
      charge(m[0].length)
      place(m.index + 1, m.index + 1 + m[1]!.length, formsAt(m.index + 1, m.index + 1 + m[1]!.length))
    }
    // Bare addresses as written.
    for (const b of bareSpans(text, charge)) place(b.start, b.end, formsAt(b.start, b.end))
    // Bare addresses as CommonMark decodes the text, each mapped back to the span it came from.
    charge(2 * text.length)
    const view = decodedView(text)
    if (view.text !== text) {
      for (const b of bareSpans(view.text, charge)) {
        const start = view.from[b.start]!
        const end = view.to[b.end - 1]!
        charge(4 * (b.end - b.start))
        place(start, end, [...formsAt(start, end), ...formsOf(view.text.slice(b.start, b.end), false)])
      }
    }
  } catch (e) {
    if (e instanceof Overflow) return { candidates: [], steps, overflow: true }
    throw e
  }
  return { candidates: merge(found), steps, overflow: false }
}

/** Places that overlap, as one place over their union with all their forms. */
function merge(found: AddressCandidate[]): AddressCandidate[] {
  const sorted = [...found].sort((a, b) => a.start - b.start || b.end - a.end)
  const out: AddressCandidate[] = []
  for (const c of sorted) {
    const last = out[out.length - 1]
    if (last !== undefined && c.start < last.end) {
      last.end = Math.max(last.end, c.end)
      for (const f of c.forms) if (!last.forms.some(g => g.text === f.text && (g.url?.href ?? null) === (f.url?.href ?? null))) last.forms.push(f)
    } else {
      out.push({ start: c.start, end: c.end, forms: [...c.forms] })
    }
  }
  return out
}

/** Every place in `text` that can carry a web address; throws on a text past the work budget (use `scanAddresses` to handle it). */
export function addressCandidates(text: string): AddressCandidate[] {
  const scan = scanAddresses(text)
  if (scan.overflow) throw new Error('addressCandidates: past the work budget')
  return scan.candidates
}

/**
 * `text` with every candidate the `leaks` set names replaced by `LINK_REMOVED`, and the Markdown around a removed link
 * tidied: `[label](<removed> "title")` (or an image's) becomes `label [link removed]`, `<[link removed]>` becomes
 * `[link removed]`. `leaks` holds the candidates' indexes in `addressCandidates(text)`.
 */
export function replaceCandidates(text: string, candidates: readonly AddressCandidate[], leaks: ReadonlySet<number>): string {
  if (leaks.size === 0) return text
  let out = ''
  let at = 0
  candidates.forEach((c, i) => {
    if (!leaks.has(i)) return
    out += text.slice(at, c.start) + LINK_REMOVED
    at = c.end
  })
  return tidy(out + text.slice(at))
}

const ESCAPED = LINK_REMOVED.replace(/[[\]]/g, m => `\\${m}`)
// Bounded label and title lengths keep the tidy linear on any text.
const MD_LINK = new RegExp(`!?\\[([^\\[\\]\\n]{0,200})\\]\\(\\s{0,8}<?${ESCAPED}>?(?:\\s{1,8}(?:"[^"\\n]{0,200}"|'[^'\\n]{0,200}'|\\([^()\\n]{0,200}\\)))?\\s{0,8}\\)`, 'g')
const ANGLE = new RegExp(`<${ESCAPED}>`, 'g')
const tidy = (text: string) => text.replace(MD_LINK, (_, label: string) => (label.trim() === '' ? LINK_REMOVED : `${label} ${LINK_REMOVED}`)).replace(ANGLE, LINK_REMOVED)
