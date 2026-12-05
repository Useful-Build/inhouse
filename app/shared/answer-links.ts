// Where a chat answer's text can carry a web address, as the chat's Markdown (CommonMark plus GFM) links or shows it
// (Stage 2 S-26). The egress runs every address found here through the leak check before the answer is stored
// (server/egress/answer-links.ts), re-scans what it leaves, and the chat's tests render the result.
//
// Rounds 1 to 3 of PR #921 found a link's address with a hand-written scan of the Markdown, and each round it read some
// text differently from the renderer (a CRLF, a quote mark on a continued line, a space inside `<...>`). Since round 4
// the text is parsed by the renderer's own parser, the same packages and options Streamdown's remark step runs
// (mdast-util-from-markdown with micromark's GFM, after the renderer's one rewrite of the text, `keepBareGreaterThan`),
// and an address is read from what that parser produced:
// - every link, image and reference definition's address, as the parser decoded it and as it was written, read on its
//   own and against the page (so `https:host`, `https:/host`, `//host` and `\\host` count), at the place the parser's
//   own destination token names;
// - every string the parser produced (a text, a code span or block, raw HTML, a title, an alt text, a label, a fence's
//   language), scanned for a bare address.
// Two scans of the text itself stay beside the parser, as written and as CommonMark decodes it (backslash escapes
// dropped, character references decoded from the parser's own list): text the renderer shows as it was written (an
// unresolved reference, raw HTML) carries an address the way the text spells it. In all of these a bare address starts
// at every `http:`, `https:` or `www.` (any case, after any character) and runs to the next space, with the trailing
// punctuation GFM leaves out of a link left outside it. The part of a link the renderer never shows as text, its
// `(destination "title")`, is left out of the two text scans: the parser read it.
//
// Places that overlap are one place: replaced whole when any of its forms leaks. A form that names the web but won't
// parse can't be checked: it counts as leaking (fail closed). Everything that resolves to the app's own page (a relative
// path, `#note`) or to another scheme (`mailto:`) isn't a web address and isn't checked. A place the parser produced
// with no position of its own (GFM's second pass over a text) is found in the text around it, or that whole text is
// the place.
//
// Two budgets bound the work, and a text past either is reported as overflowing (the egress replaces the whole answer
// with `ANSWER_REMOVED`):
// - the parser is fast on ordinary text and quadratic on hostile text (thousands of nested `*`, `[` or `>`), so a text
//   is parsed only when `parseCost`, a bound on the parser's time computed from the text in one pass, fits what is left
//   of the batch's `PARSE_BUDGET`. A text with no `http:`, `https:` or `www.` in it (written or decoded), and no `//` in
//   a text that could hold a link, has no address and is never parsed (`mayHoldAddress`);
// - everything else is linear and charged step by step against `workBudget`, the merge included.
import { decodeNamedCharacterReference } from 'decode-named-character-reference'
import { fromMarkdown, type CompileContext, type Extension, type Token } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import { keepBareGreaterThan } from './markdown-quote.ts'

export const LINK_REMOVED = '[link removed]'
/**
 * The mark the egress puts on each assistant text block it checked (replacing anything the runner sent under that key).
 * The BrandAgent carries it to the text part as `linksChecked: true`, and the chat prints a blocked link's address only
 * for such a part: an answer stored before the check (or by any other path) shows its label alone.
 */
export const LINKS_CHECKED = 'inhouse_links_checked'
/** What an answer becomes when its text is past a scan budget: no part of it can be checked, so none is kept. */
export const ANSWER_REMOVED = '[answer removed: it held more links than Inhouse could check]'

/**
 * One form of a place in the text: a spelling and the web address it opens (null: it names the web but can't be read).
 * The leak check reads both: the URL parser can change what a spelling holds (a `..` segment dropped, a user name set
 * apart from its host), so the address alone doesn't say everything the spelling does.
 */
export interface AddressForm { text: string; url: URL | null }
/** A place in the text that holds an address: the span to replace when one of its forms leaks, and every form to check. */
export interface AddressCandidate { start: number; end: number; forms: AddressForm[] }

/** What relative destinations resolve against: the app's own page, never a web host an answer can name. */
const PAGE = 'https://app.invalid/'
const PAGE_HOST = 'app.invalid'

/** `text` without the spaces and control characters it starts with: the URL parser drops them. */
function dropLeading(text: string): string {
  let i = 0
  while (i < text.length && text.charCodeAt(i) <= 32) i++
  return text.slice(i)
}
/** The start of an address as the URL parser reads it: tabs and line breaks dropped, then leading spaces and controls. */
const urlStart = (text: string) => dropLeading(text.replace(/[\t\n\r]/g, ''))
/** Whether an address names the web on its own: a scheme of http or https (any case, any slashes), two slashes (or backslashes, which the URL parser reads as slashes) or `www.`. */
const NAMES_WEB = /^(?:https?:|[/\\]{2}|www\.)/i

const isWeb = (u: URL | null): u is URL => u !== null && (u.protocol === 'http:' || u.protocol === 'https:')
const parse = (href: string, base?: string): URL | null => {
  try {
    return new URL(href, base)
  } catch {
    return null
  }
}

/**
 * The forms of one spelling: read on its own (`https:host` names `host`) and against the page (as a browser resolves
 * it there: `//host` and `\\host` name `host`), each distinct address once. A spelling that names the web but can't be
 * read is a form with no address (fail closed). Empty: no web address (a relative path, an in-app route, another scheme).
 */
function formsOf(text: string): AddressForm[] {
  const start = urlStart(text)
  const names = NAMES_WEB.test(start)
  const href = /^www\./i.test(start) ? `https://${dropLeading(text)}` : text
  const own = parse(href)
  const onPage = parse(href, PAGE)
  // Resolved against the page it leaves the page: an address with no scheme that still names a host.
  const off = isWeb(onPage) && onPage.host !== PAGE_HOST
  if (!names && !isWeb(own) && !off) return []
  if (!isWeb(own) && !isWeb(onPage)) return [{ text, url: null }]
  const forms: AddressForm[] = []
  if (isWeb(own)) forms.push({ text, url: own })
  // The page's own address (a path under it) too when the text named the web: `https:host/p` read on an https page.
  if (isWeb(onPage) && (names || off) && onPage.href !== own?.href) forms.push({ text, url: onPage })
  return forms
}

/** The most work a scan of `length` characters may do outside the parser, in steps (a character read, or four per character parsed as a URL). */
export const workBudget = (length: number) => 256 * length + 10_000

class Overflow extends Error {}
/** A place the parser produced that has no span in the text: the text can't be cleaned, so it is reported as overflowing (fail closed). */
class Unmapped extends Error {
  override name = 'AnswerScanUnmapped'
}

/** A view of a text and, for each of its characters, the span of the text it came from. */
interface View { text: string; from: Int32Array; to: Int32Array }

const REFERENCE = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z0-9]{1,31}));/y
const isAsciiPunctuation = (c: number) => (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126)

/** A numeric character reference's character, as micromark decodes it (a control, a surrogate or a non-character is U+FFFD). */
function numericReference(code: number): string {
  if (code < 9 || code === 11 || (code > 13 && code < 32) || (code > 126 && code < 160) || (code > 55295 && code < 57344)
    || (code > 64975 && code < 65008) || (code & 65535) === 65535 || (code & 65535) === 65534 || code > 1114111) return '\uFFFD'
  return String.fromCodePoint(code)
}

/**
 * `text` as CommonMark decodes a text or a destination (backslash escapes dropped, character references decoded: named
 * ones from the parser's own list, `decode-named-character-reference`), mapped back character by character.
 */
function decodedView(text: string): View {
  const n = text.length
  // A decoded character never takes more room than what spelled it, so the view is never longer than the text.
  const from = new Int32Array(n + 1)
  const to = new Int32Array(n + 1)
  const parts: string[] = []
  let length = 0
  let run = 0
  const flush = (end: number) => {
    if (end <= run) return
    parts.push(text.slice(run, end))
    for (let k = run; k < end; k++) { from[length] = k; to[length] = k + 1; length++ }
  }
  const emit = (s: string, a: number, b: number) => {
    flush(a)
    parts.push(s)
    for (let k = 0; k < s.length; k++) { from[length] = a; to[length] = b; length++ }
    run = b
  }
  for (let i = 0; i < n;) {
    const c = text.charCodeAt(i)
    if (c === 92 /* \ */ && i + 1 < n && isAsciiPunctuation(text.charCodeAt(i + 1))) {
      emit(text[i + 1]!, i, i + 2)
      i += 2
      continue
    }
    if (c === 38 /* & */) {
      REFERENCE.lastIndex = i
      const m = REFERENCE.exec(text)
      if (m !== null) {
        const [whole, dec, hex, name] = m
        const value = name !== undefined ? decodeNamedCharacterReference(name) : numericReference(dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex!, 16))
        if (value !== false) {
          emit(value, i, i + whole.length)
          i += whole.length
          continue
        }
      }
    }
    i++
  }
  flush(n)
  return { text: parts.join(''), from, to }
}

const WEB = /https?:|www\./i
const SLASHES = /[/\\]{2}/
const DESTINATION = /\](?:\(|:)/
/** A text as the URL parser reads through it: tabs and line breaks dropped. */
const squeeze = (text: string) => text.replace(/[\t\n\r]/g, '')

/**
 * Whether `text` can hold a web address at all, read in one pass with no parser: `http:`, `https:` or `www.` (any case)
 * in the text as written or as CommonMark decodes it, or two slashes (or backslashes) in a text that could hold a link
 * destination (`](` or `]:`), which is how an address with no scheme names a host. Tabs and line breaks are dropped
 * first, as the URL parser drops them. A text this turns away has no place a scan would find, so it is never parsed.
 */
export function mayHoldAddress(text: string): boolean {
  const written = squeeze(text)
  if (WEB.test(written)) return true
  const decoded = squeeze(decodedView(text).text)
  if (WEB.test(decoded)) return true
  return DESTINATION.test(text) && (SLASHES.test(written) || SLASHES.test(decoded))
}

/**
 * The parser's time on one batch, in `parseCost` units of about 4 nanoseconds on a developer laptop: 3 seconds there.
 * One batch's texts and their re-scans share it (`parseBudget`), so a push is answered in bounded time.
 */
export const PARSE_BUDGET = 750_000_000
/** What is left of a batch's parse budget. */
export interface ParseBudget { left: number }
export const parseBudget = (): ParseBudget => ({ left: PARSE_BUDGET })

/**
 * A bound on the time the Markdown parser takes on `text`, computed in one pass. micromark is linear on ordinary text
 * and quadratic on hostile text, and what it is quadratic in is the characters that can start or end a construct
 * (punctuation, line starts), not the letters between them. So with a mark being any ASCII character that is not a
 * letter, a digit or a space, plus one per line, the bound is: for each run of lines with no blank line between them,
 * its marks times its length (a paragraph's emphasis, links and lazy lines); the text's marks times its length (what
 * crosses paragraphs: setext headings, quotes and lists between blank lines); and the length. Fitted to the parser's
 * worst measured inputs with room to spare (checked against the parser on over 50,000 generated hostile texts of 4,000
 * to 40,000 characters: none took longer than this bound, most under half of it). Ordinary answers cost a small share of
 * the budget (shared/answer-links.test.ts holds a table of 80 linked rows and 60 paragraphs to under a third of it,
 * together).
 */
export function parseCost(text: string): number {
  const n = text.length
  let runs = 0
  let marks = 0
  let runMarks = 0
  let runLength = 0
  let lineMarks = 0
  let lineLength = 0
  let blank = true
  const endLine = () => {
    if (blank) {
      runs += runMarks * runLength
      runMarks = 0
      runLength = 0
      marks += 1
    } else {
      runMarks += lineMarks + 1
      runLength += lineLength + 1
      marks += lineMarks + 1
    }
    blank = true
    lineMarks = 0
    lineLength = 0
  }
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i)
    if (c === 10) { endLine(); continue }
    if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) i++
      endLine()
      continue
    }
    lineLength++
    if (c !== 32 && c !== 9) blank = false
    if (c < 128 && c !== 32 && !((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122))) lineMarks++
  }
  endLine()
  runs += runMarks * runLength
  return 5 * runs + marks * n + 1250 * n
}

/** A node of the parser's tree (mdast), read by shape: its string fields are what the renderer shows or puts in an attribute. */
interface TreeNode {
  type: string
  position?: { start: { offset?: number }; end: { offset?: number } }
  children?: TreeNode[]
  [field: string]: unknown
}
type Span = readonly [start: number, end: number]
/** A destination token: where it is in the source, and the characters the parser itself read for it. */
interface Destination { span: Span; read: string }

/**
 * What the parser leaves out of its offsets at the start of `source`: micromark drops a byte order mark that starts the
 * text (one, and only there) and counts every offset from after it. Each offset it gives is moved on by this much
 * before it is used, and each span that yields a spelling or a mask is then held against what the parser read there
 * (`scanAddresses`), so a prefix this doesn't know of fails closed.
 */
const skippedByParser = (source: string) => (source.charCodeAt(0) === 0xfeff ? 1 : 0)
const NUL = String.fromCharCode(0)
const REPLACEMENT = String.fromCharCode(0xfffd)
/** `text` as the parser hands it on: a NUL character is the replacement character. */
const asParsed = (text: string) => (text.includes(NUL) ? text.split(NUL).join(REPLACEMENT) : text)

/**
 * The parser's tree for `source`, each link, image and definition's destination token, and each link's
 * `(destination "title")` part, with every token offset moved on by `shift` (`skippedByParser`). A node's own position
 * is still the parser's: `scanAddresses` moves it on when it reads it.
 */
function parseMarkdown(source: string, shift: number): { tree: TreeNode; destinations: Map<unknown, Destination>; resources: Span[] } {
  const destinations = new Map<unknown, Destination>()
  const resources: Span[] = []
  // The destination's own token: mdast keeps the decoded address, not where it was written. The node it belongs to is
  // the one open when the token starts (the link, image or definition).
  function destination(this: CompileContext, token: Token) {
    destinations.set(this.stack[this.stack.length - 1], { span: [token.start.offset + shift, token.end.offset + shift], read: this.sliceSerialize(token) })
  }
  const spans: Extension = {
    enter: {
      resource(token: Token) { resources.push([token.start.offset + shift, token.end.offset + shift]) },
      resourceDestination: destination,
      definitionDestination: destination,
    },
  }
  // What Streamdown's remark step runs: remark-parse (`fromMarkdown`) with remark-gfm's two halves at their defaults.
  const tree = fromMarkdown(source, { extensions: [gfm()], mdastExtensions: [spans, gfmFromMarkdown()] }) as unknown as TreeNode
  return { tree, destinations, resources }
}

const BARE_START = /https?:|www\./gi
/** Trailing characters GFM leaves out of a bare link, plus quotes, a code span's closing backtick and an autolink's `>`. */
const TRAIL = new Set([...'.,:;!?*_~\'"`>'])
const CLOSERS: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' }
/**
 * Whether a bare address ends at this character: a space, a tab or a line break, and nothing else. That is where
 * remark-gfm ends one (`[^ \t\r\n]*`), and the URL parser reads on through everything else JavaScript's `\s` matches (a
 * no-break space, a byte order mark, a form feed, a line separator), so ending there would leave the rest unchecked.
 */
const endsAddress = (c: number) => c === 32 || c === 9 || c === 10 || c === 13
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u
/** A letter or a digit of any script (half of a surrogate pair counts: a letter outside the basic plane). */
const namesSomething = (c: number, character: string) =>
  c < 128 ? (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) : (c >= 0xd800 && c <= 0xdfff) || LETTER_OR_DIGIT.test(character)

/** The bare addresses in one view, as spans of the view: linear, with every step charged to the budget. */
function bareSpans(view: string, charge: (n: number) => void): { start: number; end: number }[] {
  const n = view.length
  // Where the run from each position ends (`endsAddress`: remark-gfm links a bare address in a decoded text node that
  // far, a `<` included), and running counts of each bracket and of the letters and digits.
  const stop = new Int32Array(n + 1)
  stop[n] = n
  for (let i = n - 1; i >= 0; i--) stop[i] = endsAddress(view.charCodeAt(i)) ? i : stop[i + 1]!
  const counts: Record<string, Int32Array> = {}
  for (const b of '()[]{}') counts[b] = new Int32Array(n + 1)
  const alnum = new Int32Array(n + 1)
  for (let i = 0; i < n; i++) {
    for (const b of '()[]{}') counts[b]![i + 1] = counts[b]![i]! + (view[i] === b ? 1 : 0)
    alnum[i + 1] = alnum[i]! + (namesSomething(view.charCodeAt(i), view[i]!) ? 1 : 0)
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
    // A scheme with no letter or digit after it, in any script ("https:" in a sentence), names no address.
    if (end <= s + m[0].length || alnum[end]! - alnum[s + m[0].length]! === 0) continue
    spans.push({ start: s, end })
  }
  return spans
}

/** The first index of `list` (ascending) that is at least `value`. */
function lowerBound(list: Int32Array, length: number, value: number): number {
  let lo = 0
  let hi = length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (list[mid]! < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** The text a node with no position stands for: its own, or its children's (a link GFM's second pass made holds one text). */
const labelOf = (node: TreeNode) => (typeof node.value === 'string' ? node.value : (node.children ?? []).map(c => (typeof c.value === 'string' ? c.value : '')).join(''))

/** A scan: the places that can carry an address (merged where they overlap, in order), the work it took, and whether it ran out of budget. */
export interface Scan {
  candidates: AddressCandidate[]
  steps: number
  overflow: boolean
  /** Why a text overflowed when it wasn't a budget: the name of an error the parser threw (other than its stack running out), or `AnswerScanUnmapped`. Neither has been seen; the egress logs it. */
  error?: string
}

export interface ScanOptions {
  /** The steps the scan may take outside the parser (`workBudget` of the text by default). */
  budget?: number
  /** The batch's parse budget, shared by its texts and re-scans (a fresh `PARSE_BUDGET` by default). */
  parse?: ParseBudget
  /** Parse even a text `mayHoldAddress` turns away (tests only: to show it turns away nothing with a place). */
  always?: boolean
  /** What the parser is taken to leave out of its offsets, in place of `skippedByParser` (tests only: to show a span that doesn't map back to the text is reported, never read). */
  skipped?: number
}

/** Every place in `text` that can carry a web address, within the budgets. */
export function scanAddresses(text: string, options: ScanOptions = {}): Scan {
  const budget = options.budget ?? workBudget(text.length)
  const parseLeft = options.parse ?? parseBudget()
  let steps = 0
  const charge = (k: number) => {
    steps += k
    if (steps > budget) throw new Overflow()
  }
  const found: AddressCandidate[] = []
  const place = (start: number, end: number, forms: AddressForm[]) => { if (forms.length > 0) found.push({ start, end, forms }) }
  const formsFor = (spelling: string) => {
    charge(4 * spelling.length)
    return formsOf(spelling)
  }
  try {
    charge(2 * text.length)
    if (options.always !== true && !mayHoldAddress(text)) return { candidates: [], steps, overflow: false }

    // The text the renderer parses, and each of its offsets back in `text` (the rewrite only puts a `\` before a `>`).
    const source = keepBareGreaterThan(text)
    charge(source.length)
    const back = new Int32Array(source.length + 1)
    let at = 0
    for (let j = 0; j < source.length; j++) {
      back[j] = at
      if (source[j] === text[at]) at++
    }
    back[source.length] = at
    if (at !== text.length) throw new Unmapped()

    charge(text.length)
    const cost = parseCost(source)
    if (cost > parseLeft.left) throw new Overflow()
    parseLeft.left -= cost
    const skipped = options.skipped ?? skippedByParser(source)
    let parsed: ReturnType<typeof parseMarkdown>
    try {
      parsed = parseMarkdown(source, skipped)
    } catch (e) {
      // Deep nesting inside the budget can still run the parser out of stack: the text can't be read, so it isn't kept.
      // Anything else the parser throws is reported with its name (the egress logs it) and treated the same way: a
      // throw here would fail the push, and the runner would send the same batch again without end.
      if (e instanceof RangeError) return { candidates: [], steps, overflow: true }
      return { candidates: [], steps, overflow: true, error: e instanceof Error ? e.name : 'Error' }
    }
    const { tree, destinations, resources } = parsed
    // A span the parser gave has to be a span of the source: one that isn't can't be read or replaced (fail closed).
    const inSource = (start: number, end: number) => { if (!(start >= 0 && start <= end && end <= source.length)) throw new Unmapped() }
    const slice = (start: number, end: number) => (inSource(start, end), text.slice(back[start]!, back[end]!))
    const placeAt = (start: number, end: number, forms: AddressForm[]) => (inSource(start, end), place(back[start]!, back[end]!, forms))

    // 1. The parser's tree: each address it links or loads, and each string it shows.
    const visit = (node: TreeNode, [a, b]: Span) => {
      charge(1)
      // GFM writes `http://` before a bare `www.` address: the address is the `www.` text (the chat opens it as https).
      let wwwLiteral = false
      if (typeof node.url === 'string') {
        // Each span that gives a spelling is held against the parser's own reading before it is used: the characters
        // there are the ones the parser read, and they decode to the address it gave the node. If not, the span isn't
        // where the address was written, and the text is reported unmapped (never read from the wrong place).
        const token = destinations.get(node)
        if (token !== undefined) {
          const [ts, te] = token.span
          inSource(ts, te)
          charge(4 * (te - ts))
          if (asParsed(source.slice(ts, te)) !== token.read) throw new Unmapped()
          const angle = source[ts] === '<' && source[te - 1] === '>' && te - ts >= 2
          const [s, e] = angle ? [ts + 1, te - 1] : [ts, te]
          if (asParsed(decodedView(source.slice(s, e)).text) !== node.url) throw new Unmapped()
          placeAt(s, e, [...formsFor(slice(s, e)), ...formsFor(node.url)])
        } else if (node.position !== undefined && source[a] === '<' && source[b - 1] === '>' && b - a >= 2) {
          // An autolink: the address is what stands between the brackets (an email's gets `mailto:` before it).
          charge(b - a)
          const inner = asParsed(source.slice(a + 1, b - 1))
          if (node.url !== inner && node.url !== `mailto:${inner}`) throw new Unmapped()
          placeAt(a + 1, b - 1, [...formsFor(slice(a + 1, b - 1)), ...formsFor(node.url)])
        } else {
          const label = labelOf(node)
          // A bare address the parser linked itself: its text is the address as written. (A link with an empty
          // destination, `[x]()`, has no address and no token.)
          if (node.position !== undefined && node.url !== '') {
            charge(b - a)
            if (asParsed(source.slice(a, b)) !== label) throw new Unmapped()
          }
          wwwLiteral = /^www\./i.test(label) && node.url === `http://${label}`
          placeAt(a, b, wwwLiteral ? formsFor(label) : [...(node.position !== undefined ? formsFor(slice(a, b)) : []), ...formsFor(node.url)])
        }
      }
      for (const field of Object.keys(node)) {
        const value = node[field]
        if (typeof value !== 'string' || field === 'type' || (wwwLiteral && field === 'url')) continue
        charge(value.length)
        if (!WEB.test(value)) continue
        const literals = bareSpans(value, charge)
        if (literals.length === 0) continue
        // Where each literal is in the node's own text: as the parser decoded it, else as written, else the whole node.
        const raw = source.slice(a, b)
        charge(3 * raw.length)
        const view = decodedView(raw)
        let viewFrom = 0
        for (const l of literals) {
          const literal = value.slice(l.start, l.end)
          const forms = formsFor(literal)
          if (forms.length === 0) continue
          let s = 0
          let e = raw.length
          const inView = view.text.indexOf(literal, viewFrom)
          charge(literal.length + (inView < 0 ? view.text.length - viewFrom : inView - viewFrom))
          if (inView >= 0) {
            s = view.from[inView]!
            e = view.to[inView + literal.length - 1]!
            viewFrom = inView + literal.length
          } else {
            const rawFrom = viewFrom < view.text.length ? view.from[viewFrom]! : raw.length
            const inRaw = raw.indexOf(literal, rawFrom)
            charge(literal.length + (inRaw < 0 ? raw.length - rawFrom : inRaw - rawFrom))
            if (inRaw >= 0) {
              s = inRaw
              e = inRaw + literal.length
              viewFrom = lowerBound(view.from, view.text.length, e)
            }
          }
          placeAt(a + s, a + e, forms)
        }
      }
    }
    // Depth first with a list, not recursion: the tree is as deep as the text nests.
    const todo: { node: TreeNode; span: Span }[] = [{ node: tree, span: [0, source.length] }]
    while (todo.length > 0) {
      const { node, span } = todo.pop()!
      visit(node, span)
      const children = node.children
      if (!Array.isArray(children) || children.length === 0) continue
      const spans: Span[] = new Array<Span>(children.length)
      const own = (c: TreeNode): Span | null => {
        if (typeof c.position?.start.offset !== 'number' || typeof c.position.end.offset !== 'number') return null
        // The parser's offsets, moved on past what it left out of them.
        const position: Span = [c.position.start.offset + skipped, c.position.end.offset + skipped]
        inSource(position[0], position[1])
        return position
      }
      for (let i = 0; i < children.length;) {
        const position = own(children[i]!)
        if (position !== null) {
          spans[i++] = position
          continue
        }
        // A run of children with no position (GFM's second pass split one text into texts and links): together they
        // are the text between the positioned children around them. Each is found there in turn, as the parser decoded
        // it; from the first one that isn't, each is the whole of that text (fail closed: more is removed, never less).
        let j = i
        while (j < children.length && own(children[j]!) === null) j++
        const gapStart = i > 0 ? spans[i - 1]![1] : span[0]
        const gapEnd = j < children.length ? own(children[j]!)![0] : span[1]
        if (gapEnd < gapStart) throw new Unmapped()
        charge(3 * (gapEnd - gapStart))
        const view = decodedView(source.slice(gapStart, gapEnd))
        let cursor = 0
        let tiled = true
        for (let k = i; k < j; k++) {
          const label = labelOf(children[k]!)
          charge(label.length)
          let from = tiled && label.length > 0 && view.text.startsWith(label, cursor) ? cursor : -1
          // Before the first piece there can be the parent's own opening (an emphasis mark).
          if (from < 0 && tiled && k === i && label.length > 0) {
            charge(view.text.length)
            from = view.text.indexOf(label)
          }
          if (from >= 0) {
            spans[k] = [gapStart + view.from[from]!, gapStart + view.to[from + label.length - 1]!]
            cursor = from + label.length
          } else {
            if (label.length > 0) tiled = false
            spans[k] = [gapStart, gapEnd]
          }
        }
        i = j
      }
      for (let i = children.length - 1; i >= 0; i--) todo.push({ node: children[i]!, span: spans[i]! })
    }

    // 2. The text itself, with each link's `(destination "title")` blanked (the parser read it; the renderer never shows
    // it as text): bare addresses as written, and as CommonMark decodes the text, each mapped back to where it came from.
    let shown = text
    if (resources.length > 0) {
      charge(resources.length + text.length)
      const parts: string[] = []
      let done = 0
      for (const [s, e] of [...resources].sort((x, y) => x[0] - y[0])) {
        // What is blanked is a link's `(` to its `)`, where the parser read them: anything else would hide text from this scan.
        inSource(s, e)
        if (source[s] !== '(' || source[e - 1] !== ')') throw new Unmapped()
        const start = Math.max(back[s]!, done)
        const end = back[e]!
        if (end <= start) continue
        parts.push(text.slice(done, start), ' '.repeat(end - start))
        done = end
      }
      parts.push(text.slice(done))
      shown = parts.join('')
    }
    for (const l of bareSpans(shown, charge)) place(l.start, l.end, formsFor(text.slice(l.start, l.end)))
    charge(2 * shown.length)
    const view = decodedView(shown)
    if (view.text !== shown) {
      for (const l of bareSpans(view.text, charge)) {
        const start = view.from[l.start]!
        const end = view.to[l.end - 1]!
        place(start, end, [...formsFor(text.slice(start, end)), ...formsFor(view.text.slice(l.start, l.end))])
      }
    }
    return { candidates: mergeCandidates(found, charge), steps, overflow: false }
  } catch (e) {
    if (e instanceof Overflow) return { candidates: [], steps, overflow: true }
    if (e instanceof Unmapped) return { candidates: [], steps, overflow: true, error: e.name }
    throw e
  }
}

/**
 * Places that overlap, as one place over their union with each of their forms once. Linear after the sort, and every
 * step is charged: `charge` throws when the scan's budget runs out.
 */
export function mergeCandidates(found: readonly AddressCandidate[], charge: (steps: number) => void): AddressCandidate[] {
  charge(found.length * (1 + Math.ceil(Math.log2(found.length + 1))))
  const sorted = [...found].sort((a, b) => a.start - b.start || b.end - a.end)
  const out: AddressCandidate[] = []
  let last: AddressCandidate | undefined
  let seen = new Set<string>()
  for (const c of sorted) {
    charge(1 + c.forms.length)
    if (last === undefined || c.start >= last.end) {
      last = { start: c.start, end: c.end, forms: [] }
      out.push(last)
      seen = new Set()
    } else if (c.end > last.end) {
      last.end = c.end
    }
    for (const f of c.forms) {
      const key = `${f.url === null ? '' : f.url.href}\n${f.text}`
      if (seen.has(key)) continue
      seen.add(key)
      last.forms.push(f)
    }
  }
  return out
}

/** Every place in `text` that can carry a web address; throws on a text past a budget (use `scanAddresses` to handle it). */
export function addressCandidates(text: string): AddressCandidate[] {
  const scan = scanAddresses(text)
  if (scan.overflow) throw new Error('addressCandidates: past the scan budget')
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
