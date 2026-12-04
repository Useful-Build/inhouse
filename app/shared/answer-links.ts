// Where a chat answer's text can carry a web address, as the chat's Markdown (CommonMark plus GFM) reads it (Stage 2
// S-26). Pure, no imports: the egress runs every address found here through the leak check before the answer is stored
// (server/egress/answer-links.ts), and the chat's tests render what it leaves.
//
// The scan follows the renderer, not a plain regex, so a token can't hide in the form the browser opens:
// - a link or image destination `[label](dest "title")`, plain or in angle brackets (a space allowed inside `<...>`), and
//   a reference definition `[1]: dest`: each checked as written and as CommonMark resolves it (backslash escapes dropped,
//   character references decoded), each read on its own and against the page, so `https:host`, `https:/host` and
//   `//host` count;
// - an autolink `<scheme:...>`, whole, balanced parentheses included;
// - a bare address (`http:`, `https:` or `www.`) anywhere else, code spans included, to the next space or `<`, with the
//   trailing punctuation GFM leaves out of a link (`.`, `,`, `:`, `!`, `?`, `*`, `_`, `~`, an unbalanced `)` or `]`)
//   and a code span's closing backtick left outside it, so `https://[2001:db8::1]/` and `https://en.wikipedia.org/wiki/Foo_(bar)` are kept whole.
// A destination or bare address that names the web but won't parse, or holds a named character reference this file
// doesn't know, can't be checked: it counts as leaking (fail closed). Everything that resolves to the app's own page (a
// relative path, `#note`) or to another scheme (`mailto:`) isn't a web address and isn't checked.
export const LINK_REMOVED = '[link removed]'
/**
 * The mark the egress puts on each assistant text block it checked (replacing anything the runner sent under that key).
 * The BrandAgent carries it to the text part as `linksChecked: true`, and the chat prints a blocked link's address only
 * for such a part: an answer stored before the check (or by any other path) shows its label alone.
 */
export const LINKS_CHECKED = 'inhouse_links_checked'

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
 * The forms of one place: as written and as CommonMark resolves it, each read on its own (`https:host` names `host`) and
 * against the page (as a browser resolves it there), each distinct address once. One that names the web but can't be read,
 * or holds a named reference this file doesn't know, is a form with no address (fail closed). Empty: no web address (a
 * relative path, an in-app route, another scheme).
 */
function formsOf(raw: string): AddressForm[] {
  const forms: AddressForm[] = []
  const add = (text: string, url: URL | null) => {
    if (!forms.some(f => f.text === text && (f.url?.href ?? null) === (url?.href ?? null))) forms.push({ text, url })
  }
  const resolved = resolveMarkdown(raw)
  for (const [text, unknown] of [[raw, false], [resolved.text, resolved.unknown]] as const) {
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
  }
  return forms
}

/** Where a link destination ends, CommonMark's way: `<...>` on one line, or a run with balanced parentheses and no space. */
function destinationAt(text: string, from: number): { start: number; end: number; after: number } | null {
  if (text[from] === '<') {
    for (let i = from + 1; i < text.length; i++) {
      const c = text[i]!
      if (c === '\\' && i + 1 < text.length) { i++; continue }
      if (c === '\n' || c === '<') return null
      if (c === '>') return { start: from + 1, end: i, after: i + 1 }
    }
    return null
  }
  let depth = 0
  let i = from
  for (; i < text.length; i++) {
    const c = text[i]!
    if (c === '\\' && i + 1 < text.length && /[!-/:-@[-`{-~]/.test(text[i + 1]!)) { i++; continue }
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c < ' ') break
    if (c === '(') depth++
    else if (c === ')') { if (depth === 0) break; depth-- }
  }
  return i === from || depth !== 0 ? null : { start: from, end: i, after: i }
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

/** A link title (`"..."`, `'...'` or `(...)`) at `i`, as the index after it, or null. */
function titleEnd(text: string, i: number): number | null {
  const open = text[i]
  const close = open === '"' ? '"' : open === "'" ? "'" : open === '(' ? ')' : null
  if (close === null) return null
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') { j++; continue }
    if (text[j] === close) return j + 1
    if (open === '(' && text[j] === '(') return null
  }
  return null
}

/** The `[` that opens the label closed by the `]` at `close`, or -1 (escapes skipped, brackets balanced, no blank line). */
function labelOpener(text: string, close: number): number {
  let depth = 0
  for (let i = close - 1; i >= 0 && close - i <= 1000; i--) {
    const c = text[i]
    if (c === '\n' && text[i - 1] === '\n') return -1
    let slashes = 0
    for (let j = i - 1; j >= 0 && text[j] === '\\'; j--) slashes++
    if (slashes % 2 === 1) continue
    if (c === ']') depth++
    else if (c === '[') { if (depth === 0) return i; depth-- }
  }
  return -1
}

/** Trailing characters GFM leaves out of a bare link, and a code span's closing backtick. */
const TRAIL = /[.,:;!?*_~'"`]/
/** A bare address's end, GFM's way: punctuation off the end, and a `)` or `]` only when it closes nothing in the link. */
function trimBare(run: string): string {
  let s = run
  for (;;) {
    const last = s[s.length - 1]
    if (last === undefined) return s
    if (TRAIL.test(last)) { s = s.slice(0, -1); continue }
    const pair = last === ')' ? '(' : last === ']' ? '[' : last === '}' ? '{' : null
    if (pair !== null && s.split(pair).length < s.split(last).length) { s = s.slice(0, -1); continue }
    return s
  }
}

const BARE_START = /https?:|(?<![\w.@/-])www\./gi

/** Every place in `text` that can carry a web address, in order of where it starts. Spans never overlap. */
export function addressCandidates(text: string): AddressCandidate[] {
  const found: AddressCandidate[] = []
  // What the bare scan reads: link syntax (destination, title, brackets) masked out, so a label reads as its own text.
  const masked = text.split('')
  const mask = (from: number, to: number) => { for (let i = from; i < to; i++) if (masked[i] !== '\n') masked[i] = ' ' }
  const destination = (start: number, end: number) => {
    const forms = formsOf(text.slice(start, end))
    if (forms.length > 0) found.push({ start, end, forms })
  }

  // Reference definitions: `[label]: dest "title"` at a line's start.
  for (const m of text.matchAll(/^ {0,3}\[(?:[^\\[\]\n]|\\.){1,999}\]:/gm)) {
    const d = destinationAt(text, skipSpace(text, m.index + m[0].length))
    if (d === null) continue
    destination(d.start, d.end)
    let end = d.after
    const t = titleEnd(text, skipSpace(text, end))
    if (t !== null) end = t
    mask(m.index, end)
  }
  // Inline links and images: `](` after a label, then the destination, an optional title and `)`.
  for (let i = text.indexOf(']('); i >= 0; i = text.indexOf('](', i + 1)) {
    if (masked[i] === ' ' || labelOpener(text, i) < 0) continue
    const d = destinationAt(text, skipSpace(text, i + 2))
    if (d === null) continue
    let j = skipSpace(text, d.after)
    if (text[j] !== ')') {
      const t = titleEnd(text, j)
      if (t === null) continue
      j = skipSpace(text, t)
      if (text[j] !== ')') continue
    }
    destination(d.start, d.end)
    mask(i, j + 1)
  }
  // Autolinks: `<scheme:...>`, whole.
  for (const m of masked.join('').matchAll(/<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/g)) {
    destination(m.index + 1, m.index + 1 + m[1]!.length)
    mask(m.index, m.index + m[0].length)
  }
  // Bare addresses in what's left.
  const rest = masked.join('')
  for (const m of rest.matchAll(BARE_START)) {
    if (masked[m.index] === ' ') continue
    let end = m.index
    while (end < rest.length && !/[\s<]/.test(rest[end]!)) end++
    const run = trimBare(rest.slice(m.index, end))
    // A scheme with nothing after it ("https:" in a sentence) names no address.
    if (!/[A-Za-z0-9]/.test(run.slice(m[0].length))) continue
    const forms = formsOf(run)
    if (forms.length > 0) found.push({ start: m.index, end: m.index + run.length, forms })
    mask(m.index, m.index + run.length)
  }
  return found.sort((a, b) => a.start - b.start)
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
const MD_LINK = new RegExp(`!?\\[([^\\]\\n]*)\\]\\(\\s*<?${ESCAPED}>?(?:\\s+(?:"[^"\\n]*"|'[^'\\n]*'|\\([^()\\n]*\\)))?\\s*\\)`, 'g')
const ANGLE = new RegExp(`<${ESCAPED}>`, 'g')
const tidy = (text: string) => text.replace(MD_LINK, (_, label: string) => (label.trim() === '' ? LINK_REMOVED : `${label} ${LINK_REMOVED}`)).replace(ANGLE, LINK_REMOVED)
