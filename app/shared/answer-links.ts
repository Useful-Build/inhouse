// Where a chat answer's text can carry a web address, as the chat's Markdown (CommonMark plus GFM) links or shows it
// (Stage 2 S-26). The egress runs every address found here through the leak check before the answer is stored
// (server/egress/answer-links.ts), re-scans what it leaves, and the chat's tests render the result.
//
// A hand-written scan of the Markdown reads some text differently from the renderer (a CRLF, a quote mark on a continued
// line, a space inside `<...>`), so the text is parsed by the renderer's own parser, the same packages and options
// Streamdown's remark step runs
// (mdast-util-from-markdown with micromark's GFM, after the renderer's one rewrite of the text, `keepBareGreaterThan`),
// and an address is read from what that parser produced:
// - every link, image and reference definition's address, as the parser decoded it and as it was written, read on its
//   own and against the page (so `https:host`, `https:/host`, `//host` and `\\host` count), at the place the parser's
//   own destination token names;
// - every string the parser produced (a text, a code span or block, raw HTML, a title, an alt text, a label, a fence's
//   language), scanned for a bare address;
// - a ```mermaid block also as Mermaid draws its labels (`diagramViews`: its entity codes, `#112;` for p, escapes,
//   directives, tags and marks it draws nothing for, and read through the line breaks it draws). There two slashes
//   start a bare address too, and it is also read with a tab inside a word dropped and an ideographic or fullwidth full
//   stop as a dot, as the URL parser reads them. An address there is a
//   place over the whole block, and the block is unreadable (fail closed) where Mermaid's order or HTML's parser
//   decides what it draws: a scheme that shows only through dropped marks or a `<...>` span, a directive on a line of
//   text, a tag with an attribute or text the sanitizer drops, a `;` in a word on a style line, a `%` d3 drops.
// Two scans of the text itself stay beside the parser, as written and as CommonMark decodes it (backslash escapes
// dropped, character references decoded from the parser's own list): text the renderer shows as it was written (an
// unresolved reference, raw HTML) carries an address the way the text spells it. In all of these a bare address starts
// at every `http:`, `https:` or `www.` (any case, after any character) and runs to the next space, with the trailing
// punctuation GFM leaves out of a link left outside it. The part of a link the renderer never shows as text, its
// `(destination "title")`, is left out of the two text scans: the parser read it.
//
// The chat draws one node after another with nothing between them, so an address can run on from one node into the
// next (#921's leak, seed -203137931): `[https://host/?d=](x)secret` is a link's label and a text to the parser, and one
// run of characters, `https://host/?d=secret`, on the page. So the text is read a third way, as the renderer draws it
// (`piecesOf`, shared/markdown-pieces.ts, the reading the typed-link check uses): each node's text in order, and a bare
// address that runs across two or more of them is a place: the part of it in the node it starts in (with that gone, no
// address runs on into the rest). The renderer makes its choices by host, so the text is drawn each way they combine:
// each web link's address shown after its label or not (`label (address)`, for a link the chat won't open), made for
// the whole text at once, so a text whose link hosts are part listed and part not can draw a mix of these, which is not
// read (a gap in docs/features/chats.md); and each image's text shown or not (a listed host's picture; pictures now
// draw as their words, but both readings are kept), or an image with no text drawn as its address or as nothing, made
// image by image within each stretch with no space (`IMAGES_MAX` images at most; a stretch with more is removed).
// The page draws some nodes in an element of their own (bold, a code span, a footnote call's raised number), where the
// address's text ends for a reader: an address across nodes is also read cut at each node's end inside it, and with
// footnote calls' numbers left out; through more than `JAMMED_MAX` nodes it can't be read, and is removed.
//
// More than `JAMMED_MAX` addresses in one run of characters with no space (`https://a,https://b,...`) are one place that
// can't be read: each start reads on to the run's end, so reading them all is quadratic. That run is removed, not the
// answer. (Links written back to back, `[1](a)[2](b)`, are not such a run: each address ends at its `)`.)
//
// Places that overlap are one place: replaced whole when any of its forms leaks. A form that names the web but won't
// parse can't be checked: it counts as leaking (fail closed). Everything that resolves to the app's own page (a relative
// path, `#note`) or to another scheme (`mailto:`) isn't a web address and isn't checked: the chat never opens a `mailto:`
// link (its sanitizer keeps only listed https hosts), and an email address shown as text is the answer itself (a
// customer's email in an answer about their order), not a place data leaves by. A place the parser produced
// with no position of its own (GFM's second pass over a text) is found in the text around it, or that whole text is
// the place.
//
// Two budgets bound the work, and a text past either is reported as overflowing (the egress replaces the whole answer
// with `ANSWER_REMOVED`):
// - the parser is fast on ordinary text and quadratic on hostile text (thousands of nested `*`, `[` or `>`), so a text
//   is parsed only when `parseCost`, a bound on the parser's time computed from the text in one pass, fits what is left
//   of the batch's `PARSE_BUDGET`, and no line of it opens more than `PARSE_MAX_DEPTH` quotes and list items (past
//   that the parser takes up to four times `parseCost`, then runs out of stack). A fenced code block's lines are
//   charged their length where the parser surely reads them as code (`readLines`). A text with no `http:`, `https:`
//   or `www.` in it (written or decoded, read through the inline markup the chat draws nothing for: `htt**p**s:`,
//   `htt<ps://host>` and a code span's ticks all draw `https:`), no link, image or definition (`](` or `]:`) and no
//   `mermaid`, has no address and is never parsed (`mayHoldAddress`);
// - everything else is linear and charged step by step against `workBudget`, the merge included.
import { decodeNamedCharacterReference } from 'decode-named-character-reference'
import { fromMarkdown, type CompileContext, type Extension, type Token } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import { piecesOf, type Node as DrawnNode, type Piece } from './markdown-pieces.ts'
import { keepBareGreaterThan } from './markdown-quote.ts'
import { readsAsAddress } from './protocol/tool-links.ts'
import { quietStyleAddresses } from './style-addresses.ts'

export const LINK_REMOVED = '[link removed]'
/**
 * The mark the egress puts on each assistant text block it checked (replacing anything the runner sent under that key).
 * The BrandAgent carries it to the text part as `linksChecked: true`, and the chat prints a blocked link's address only
 * for such a part: an answer stored before the check (or by any other path) shows its label alone.
 */
export const LINKS_CHECKED = 'inhouse_links_checked'
/**
 * Beside `LINKS_CHECKED`, on a block that holds any: the addresses in it that a connected tool returned in this chat,
 * each spelled exactly as the tool gave it (egress/answer-links.ts). Always the egress's own word (anything the runner
 * sent under the key is dropped). The BrandAgent carries it to the text part as `toolLinks`, and the chat draws only
 * those as tool links.
 */
export const TOOL_LINKS = 'inhouse_tool_links'
/** What an answer becomes when its text is past a scan budget: no part of it can be checked, so none is kept. */
export const ANSWER_REMOVED = '[answer removed: it held more links than Inhouse could check]'

/**
 * One form of a place in the text: a spelling and the web address it opens (null: it names the web but can't be read).
 * The leak check reads both: the URL parser can change what a spelling holds (a `..` segment dropped, a user name set
 * apart from its host), so the address alone doesn't say everything the spelling does.
 */
export interface AddressForm {
  text: string
  url: URL | null
  /**
   * Read from a run that starts in a link's shown address (`label (address)`): that link's address as the renderer holds
   * it. The page draws the run only while the chat blocks the link, never for a tool link it draws as a link of its own
   * (egress/answer-links.ts). A link whose label reads as a web address marks none: the chat may show its address anyway.
   */
  shown?: string
  /**
   * Read from a run that starts in a link's shown address whose label another link's shown address touches: that link's
   * address. The chat may draw the other's address and this link as a tool link (its label alone) as one run no drawing
   * here forms, so egress removes the place whenever it draws this link as a tool link.
   */
  touched?: string
  /**
   * Every other link's shown address that touches this link's label, once each, nearest first. Absent when this link's
   * label or one of theirs may name a web address (the chat may then draw that link's address even when it is stamped),
   * or past `JAMMED_MAX` of them, so the run is never left out by the stamp. Egress reads them with the
   * stamp: the run is left out only when every one of these links is stamped too (none of their addresses is drawn).
   */
  touchers?: readonly string[]
}
/** A place in the text that holds an address: the span to replace when one of its forms leaks, and every form to check. */
export interface AddressCandidate { start: number; end: number; forms: AddressForm[] }

/** What relative destinations resolve against: the app's own page, never a web host an answer can name. */
const PAGE = 'https://app.invalid/'
const PAGE_HOST = 'app.invalid'
/** The address a run that can't be read as one is checked under: the leak check reads the run's spelling beside it. */
const UNREAD = 'https://unread.invalid/'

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

/** The language of a fence the chat draws as a diagram (src/screens/chat/markdown/policy.ts `DIAGRAM_LANGUAGE`), in any case here. */
const DIAGRAM_LANGUAGE = 'mermaid'
/**
 * Mermaid's own entity codes (mermaid 12.3.0, the version the app pins): `encodeEntities` hides each `#name;` or
 * `#123;` in a diagram's source before it parses it, and `decodeEntities` writes it back into the figure's markup as
 * `&name;` or `&#123;`, which the browser decodes when it reads the figure. So `htt#112;s:` draws `https:`.
 */
const DIAGRAM_CODE = /#(\w+);/g
const diagramCode = (_: string, code: string) => (/^\d+$/.test(code) ? numericReference(Number(code)) : decodeNamedCharacterReference(code) || `&${code};`)
/** A code as `decodeEntities` writes it back, for the browser to decode with the references around it. */
const codeReference = (_: string, code: string) => (/^\d+$/.test(code) ? `&#${code};` : `&${code};`)
/** A code as `encodeEntities` hides it, with Mermaid's own markers (`DIAGRAM_MARKER`). */
const codeMarker = (_: string, code: string) => `\uFB02\u00B0${/^\d+$/.test(code) ? '\u00B0' : ''}${code}\u00B6\u00DF`
/** A character reference as HTML reads it: a numeric one with or without its `;` (a label with a `<` in it is read as HTML). */
const LOOSE_REFERENCES = /&(?:#(\d+);?|#[xX]([0-9a-fA-F]+);?|([A-Za-z0-9]{1,31});)/g
/** The `&` of a numeric reference typed with no `;`: HTML reads the reference, a label that isn't HTML draws it as written. */
const TYPED_LOOSE = /&(?=#\d+(?![\d;])|#[xX][0-9a-fA-F]+(?![0-9a-fA-F;]))/g
/** A character reference's character (`decodedView`'s decoding), or the reference as written when it names nothing. */
const referenceText = (whole: string, dec: string | undefined, hex: string | undefined, name: string | undefined) =>
  (name !== undefined ? decodeNamedCharacterReference(name) : numericReference(dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex!, 16))) || whole
/** Mermaid's own markers for a hidden entity code (`encodeEntities`): `decodeEntities` reads them wherever they stand, typed in the source too. */
const DIAGRAM_MARKER = /\uFB02\u00B0\u00B0|\uFB02\u00B0|\u00B6\u00DF/g
const markerText = (marker: string) => (marker === '\u00B6\u00DF' ? ';' : marker.length === 3 ? '&#' : '&')
/** An escape YAML (frontmatter), JSON (a directive) or a quoted string (pie, packet, gitGraph) reads: a code point, or the backslash (and a folded line break) dropped. */
const DIAGRAM_ESCAPE = /\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|[ \t]*(?:\r\n?|\n)?[ \t]*)/g
const escapeText = (_: string, x?: string, u?: string, U?: string) => {
  const hex = x ?? u ?? U
  return hex === undefined ? '' : numericReference(Number.parseInt(hex, 16))
}
/** A named escape as YAML decodes it (js-yaml's `simpleEscapeSequence`, which Mermaid bundles); JSON's are among them. */
const NAMED_ESCAPES: Readonly<Record<string, string>> = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1B', ' ': ' ', '"': '"', '/': '/', '\\': '\\',
  N: '\x85', _: '\xA0', L: '\u2028', P: '\u2029',
}
/**
 * The escapes `DIAGRAM_ESCAPE` reads, with a named one decoded rather than its backslash dropped: frontmatter's YAML and a
 * directive's JSON draw `\n` as a line break, not `n` (`buyer@shop.test\n` would read as `shop.testn`). Their text is
 * read both ways.
 */
const NAMED_ESCAPE = /\\(?:([0abtnvfreN_LP"/\\ \t])|x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|[ \t]*(?:\r\n?|\n)?[ \t]*)/g
const decodedEscape = (whole: string, named?: string, x?: string, u?: string, U?: string) => (named === undefined ? escapeText(whole, x, u, U) : NAMED_ESCAPES[named]!)
/**
 * What stands, in a quoted string's reading, where a control character's escape was read. A diagram's text has no NUL
 * of its own: the parser hands one on as the replacement character (`asParsed`).
 */
const CONTROL_MARK = String.fromCharCode(0)
/**
 * A quoted string as Mermaid's own parser package reads it, in a pie, a gitGraph and the other types it parses (its
 * `convertEscapeCharacter`, mermaid 12.3.0): `\n` is a line break, another control's escape (`\b`, `\f`, `\r`, `\t`,
 * `\v`, `\0`) is `CONTROL_MARK`, and every other escape is its character alone (`\x` too: it reads no hex).
 */
const stringText = (text: string) => text.replace(/\\([^])/g, (_, c: string) => ('0bfrtv'.includes(c) ? CONTROL_MARK : c === 'n' ? '\n' : c))
/** A scheme, `www.` or two slashes with `CONTROL_MARK` or a tab between its characters, the dot any the URL parser takes for one (`HOST_DOTS`). */
const MARKED_WEB = /h[\0\t]*t[\0\t]*t[\0\t]*p[\0\t]*(?:s[\0\t]*)?:|w[\0\t]*w[\0\t]*w[\0\t]*[.\u3002\uFF0E\uFF61]|\/[\0\t]*\//gi
/**
 * The runs of `view` with no space or line break that name the web (`MARKED_WEB`). One pass finds the names, and only
 * the runs around them are walked: a label with no address costs no more than the search.
 */
function webRuns(view: string): string[] {
  const runs: string[] = []
  const ends = (c: string) => c === ' ' || c === '\n' || c === '\r'
  let from = 0
  MARKED_WEB.lastIndex = 0
  for (let named = MARKED_WEB.exec(view); named !== null; named = MARKED_WEB.exec(view)) {
    let start = named.index
    while (start > from && !ends(view[start - 1]!)) start--
    let end = named.index + named[0].length
    while (end < view.length && !ends(view[end]!)) end++
    runs.push(view.slice(start, end))
    from = MARKED_WEB.lastIndex = end
  }
  return runs
}
/**
 * `view` read through its line breaks as `throughBreaks` reads it, a `CONTROL_MARK` beside a break going with the
 * spaces there: the figure shows nothing for it, so the rows still read as one (`fir\b`, a break, a tab, `st`).
 */
function throughMarkedBreaks(view: string): string {
  const edge = (c: string) => c === CONTROL_MARK || c.trim() === ''
  return view.replace(LABEL_BREAK, '\n').split(/\r\n?|\n/).map(row => {
    let start = 0
    let end = row.length
    while (start < end && edge(row[start]!)) start++
    while (end > start && edge(row[end - 1]!)) end--
    return row.slice(start, end)
  }).join('')
}
/**
 * The first word of each diagram type Mermaid reads with its parser package (its detectors, mermaid 12.3.0; `railroad`
 * starts four of them), at the start of a line. Mermaid finds the type at the start of the source once frontmatter,
 * directives and comment lines are out, and each of those ends with its line, but for a directive that shares a line
 * with other text, which removes the diagram (`gluedDirective`). So the type's word starts a line of the source as
 * written. Nothing is taken out here to find which line: one that looks like the first may sit inside a directive.
 */
const STRING_TYPE = /^[^\S\r\n\u2028\u2029]*(?:pie|gitGraph|info|packet|radar|treeView|architecture|eventmodeling|treemap|wardley|cynefin|railroad)/im
/**
 * Whether a diagram needs its quoted strings read as `stringText` does: it may be of a type that reads them so
 * (`STRING_TYPE`), and it has an escape other than `\n` (with `\n` alone the source as written reads right). Which escape
 * it is can't be told from the source: a code can spell the character after a backslash, and a backslash can stand inside
 * a marker. So the string is read, and kept only where it reads apart (`quotedRuns`). Frontmatter is left out of the
 * escapes (YAML has its own reading): only to the first line that can end it, so no label is.
 */
function readsStrings(text: string): boolean {
  if (!STRING_TYPE.test(text)) return false
  const end = FRONTMATTER.test(text) ? /[\r\n][^\S\r\n]*---/.exec(text) : null
  const body = end === null ? text : text.slice(end.index + end[0].length)
  return /\\[^n]/.test(body)
}
/** A directive, which Mermaid takes out of the source wherever it stands (its own `directiveRegex`, mermaid 12.3.0). */
const DIAGRAM_DIRECTIVE = /%{2}{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!}%{2}).|\r?\n)*))?\s*(?:}%{2})?/gi
/**
 * A comment or a tag: the label sanitizer drops a tag it doesn't list and keeps the text around it. A comment ends as
 * HTML ends it: at once for `<!-->` and `<!--->`, else at the first `-->` or `--!>`, or the end of the text.
 */
const DIAGRAM_TAG = /<!--(?:-?>|[^]*?(?:--!?>|$))|<[!?/A-Za-z][^<>]*>?/g
/**
 * Marks a figure draws nothing for: a markdown string's quotes, ticks and emphasis, tag brackets, the `;` Mermaid's style
 * reading takes off a line, the `\` a quoted string drops, and a `%` (with its padding mark) that d3's date format drops.
 */
const DIAGRAM_MARKUP = /[*_~<>"';\\]|%[-_0]?| ?`+ ?/g
/** The schemes a figure can draw, and `www.`. */
const DRAWN_WEB = ['http:', 'https:', 'www.']
/**
 * Whether `view` spells a scheme or `www.` only through what a figure draws nothing for: a mark `DIAGRAM_MARKUP` takes
 * out (`htt;ps:`; a quote isn't one here, so `{"https":true}` is no scheme), or a span from a `<` to a later `>` (a
 * tag, a comment, an element whose text the sanitizer drops: `htt<title>x</title>ps:`). The address it draws can't be
 * read from the source. One pass, no pattern: for each word, `clean` and `gapped` hold as bits how many of its letters
 * are read up to here (with no gap, and with one), and `inside` the counts read before a `<`.
 */
function hiddenScheme(view: string): boolean {
  const text = view.toLowerCase()
  for (const word of DRAWN_WEB) {
    const done = 1 << word.length
    let clean = 0
    let gapped = 0
    let inside = 0
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!
      let letters = 0
      for (let k = 0; k < word.length; k++) if (word[k] === c) letters |= 1 << k
      const mark = '*_~<>;\\`%'.includes(c) || ((c === '-' || c === '0') && text[i - 1] === '%') || (c === ' ' && (text[i - 1] === '`' || text[i + 1] === '`'))
      const read = clean | gapped
      const nextGapped = ((gapped & letters) << 1) | (mark ? read : 0) | (c === '>' ? inside : 0)
      if (c === '<') inside |= read
      clean = ((clean & letters) << 1) | (letters & 1 ? 2 : 0)
      gapped = nextGapped
      if ((gapped & done) !== 0 && i + 1 < text.length && !/[\s"']/.test(text[i + 1]!)) return true
      clean &= done - 1
      gapped &= done - 1
    }
  }
  return false
}
/** A tag the label sanitizer keeps or drops alone, with all the text around it: one `MERMAID_CONFIG` lists, with no attribute. */
const PLAIN_TAG = /<\/?(?:br|b|i|em|strong|p|span|sub|sup|code)\s*\/?>/gi
/** Anything else HTML reads as markup: a tag with an attribute, a comment, an element whose text the sanitizer drops. */
const hardTag = (view: string) => /<[!?/A-Za-z]/.test(view.replace(PLAIN_TAG, ''))
/**
 * Whether a directive shares a line with other text. Mermaid takes a directive out of the source as written, before it
 * decodes anything, so what it joins (`htt%%{x #125;%% y}%%ps:`) can't be read from a decoded view.
 */
function gluedDirective(text: string): boolean {
  for (const m of text.matchAll(DIAGRAM_DIRECTIVE)) {
    const lineStart = Math.max(text.lastIndexOf('\n', m.index - 1), text.lastIndexOf('\r', m.index - 1)) + 1
    const rest = /[^\r\n]*/y
    rest.lastIndex = m.index + m[0].length
    if (text.slice(lineStart, m.index).trim() !== '' || rest.exec(text)![0].trim() !== '') return true
  }
  return false
}
/** A diagram that may start with frontmatter (Mermaid's `matchFrontMatter`: blanks, then `---`). */
const FRONTMATTER = /^[^\S\r\n]*---/
/**
 * The text Mermaid reads before `encodeEntities`: frontmatter (to the last line that starts `---`, a superset of where
 * Mermaid's ends) and each directive, one a line.
 */
function outsideOf(text: string): string {
  const parts: string[] = []
  if (FRONTMATTER.test(text)) {
    let end = 0
    for (const m of text.matchAll(/^[^\S\r\n\u2028\u2029]*---/gm)) end = m.index + m[0].length
    parts.push(text.slice(0, end))
  }
  if (text.includes('%%{')) for (const m of text.matchAll(DIAGRAM_DIRECTIVE)) parts.push(m[0])
  return parts.join('\n')
}
/** A word that starts a line Mermaid's `encodeEntities` may take a `;` from. */
const STYLE_WORD = /style|classDef/
/**
 * The source as Mermaid's `encodeEntities` reads it before its codes (mermaid 12.3.0): on a line where `style`, then a
 * `:`, then a `#` with no blank after that `:` stand in order (`/style.*:\S*#.*;/`, then the same for `classDef`), the
 * line's last `;` after the `#` goes. So `style:#&#104t;tp:` reads `&#104ttp:`, which draws `http:`. Read here in one
 * pass a line: Mermaid's own patterns backtrack (cubic on a long line). Mermaid takes its frontmatter and directives out
 * first, so a line this changes that may be one of theirs (`unsure`) is read as written too.
 */
export function styleSemicolons(text: string): { text: string; unsure: boolean } {
  if (!STYLE_WORD.test(text)) return { text, unsure: false }
  const strip = (line: string, word: string) => {
    const start = line.indexOf(word)
    if (start < 0) return line
    let armed = false
    for (let i = start + word.length; i < line.length; i++) {
      const c = line[i]!
      if (c === '#' && armed) {
        const last = line.lastIndexOf(';')
        return last > i ? line.slice(0, last) + line.slice(last + 1) : line
      }
      if (c === ':') armed = true
      else if (/\s/.test(c)) armed = false
    }
    return line
  }
  // Frontmatter can run from a first line that starts `---` to any later one that does; a directive can be anywhere.
  let fence = -1
  if (FRONTMATTER.test(text)) for (const m of text.matchAll(/^[^\S\r\n\u2028\u2029]*---/gm)) fence = m.index
  // A directive starts at a `%%{` and ends by the next `}%%` (or runs to the end): none reaches outside these two.
  const opens = text.indexOf('%%{')
  const closes = opens < 0 ? -1 : text.lastIndexOf('%%{') > text.lastIndexOf('}%%') ? text.length : text.lastIndexOf('}%%') + 3
  let at = 0
  let unsure = false
  // A line as Mermaid's `.` reads one: it ends at any of these four.
  const out = text.split(/(\r|\n|\u2028|\u2029)/).map((line, i) => {
    const from = at
    at += line.length
    if (i % 2 === 1) return line
    const read = strip(strip(line, 'style'), 'classDef')
    if (read !== line && (from <= fence || (from < closes && at > opens))) unsure = true
    return read
  })
  return { text: out.join(''), unsure }
}
/** A `;` inside a word on a line Mermaid reads as a style: `encodeEntities` takes the line's last `;` out first. */
const wordSemicolon = (text: string) => text.split(/\r\n?|[\n\u2028\u2029]/).some(line => /style|classDef/.test(line) && /\S;\S/.test(line))
/** A `%` d3's date format drops: one (with its padding mark) before a character it has no format for. */
const DROPPED_PERCENT = /%[-_0]?(?![-_0])[^aAbBcdefgGHIjLmMpqQsSuUVwWxXyYZ%\s]/
/**
 * Whether an address in a diagram can't be read from its views: Mermaid drops a span or a mark the views can't place
 * (a tag with an attribute or with text the sanitizer drops, a `;` on a style line, a `%` d3 drops), and the address's
 * token may hold it. Read only in a diagram that names the web.
 */
const unreadable = (text: string, plain: readonly string[]) =>
  plain.some(hardTag) || wordSemicolon(text) || plain.some(view => view.includes('axisFormat') && DROPPED_PERCENT.test(view))
/** A line break a label draws apart from a new line: `<br>` and a flowchart's own `\n`. */
const LABEL_BREAK = /<br\s*\/?>|\\n/gi
/** Where a label can end: read through a break, a run goes on past it into the diagram's own syntax. */
const LABEL_END = new Set([...'"\'`])}|<>'])
/**
 * What no host holds (the URL parser fails on it, and a longer host still holds it): past one, no longer reading of
 * that host parses until an `@` starts another. A bracket is one too, except an IPv6 literal's own.
 */
const NO_HOST = new Set([...'<>|^[]'])
/**
 * `view` read through its line breaks (a bare carriage return is one too). Mermaid trims each row it draws, so the
 * spaces beside a break go with it, and it draws a label's rows as one text.
 */
const throughBreaks = (view: string) => view.replace(LABEL_BREAK, '\n').split(/\r\n?|\n/).map(row => row.trim()).join('')
/**
 * A line's leading blanks, then a comment line if one starts there: Mermaid takes comment lines out of the source before
 * it reads anything in it (its own `cleanupComments`, mermaid 12.3.0: `/^\s*%%(?!\{)[^\n]+\n?/gm`). Its `\s*` crosses
 * lines, so on rows of blanks that pattern reads the rest of them from every row (quadratic); this one takes the blanks
 * whether a comment follows or not, so each is read once, and matches a comment where Mermaid's does.
 */
const DIAGRAM_COMMENT = /^\s*(%%(?!\{)[^\n]+\n?)?/gm
/** The most places a run is read to where its label can end (`labelEnds`); a run with more can't be read. */
const LABEL_ENDS_MAX = 8
/**
 * Where a run that doesn't parse can end its label and still parse: each place a label can end (`LABEL_END`) inside its
 * authority, while its host could still parse. Past `/`, `?`, `#` or `\\` the authority is the run's own (the rest of an
 * address never fails to parse), and past `NO_HOST` the host is lost until an `@`. `over`: more than `LABEL_ENDS_MAX`.
 */
function labelEnds(run: string): { ends: number[]; over: boolean } {
  const ends: number[] = []
  let at = /^(?:https?:)?[\\/]*/i.exec(run)?.[0].length ?? 0
  let host = at
  let alive = true
  let literal = false
  for (; at < run.length; at++) {
    const c = run[at]!
    if (c === '/' || c === '?' || c === '#' || c === '\\') break
    if (alive && at > 0 && LABEL_END.has(c)) {
      if (ends.length === LABEL_ENDS_MAX) return { ends, over: true }
      ends.push(at)
    }
    if (c === '@') {
      alive = true
      host = at + 1
      literal = false
    } else if (c === '[' && at === host) literal = true
    else if (c === ']' && literal) literal = false
    else if (NO_HOST.has(c)) alive = false
  }
  return { ends, over: false }
}
/**
 * Where a bare address starts in a diagram's text: also at two slashes, unless the scheme before them starts one there.
 * Only there: a label is drawn as words, with no link of the parser's own to read a `//host` from.
 */
const DIAGRAM_START = /https?:|www\.|(?<!\/|https?:)\/\//gi
/** `DIAGRAM_START` without its place: whether a diagram's text names the web. */
const DIAGRAM_WEB = /https?:|www\.|\/\//i
/** The full stops the URL parser takes for a host's dot: the ideographic, the fullwidth and the halfwidth one. */
const HOST_DOTS = /[\u3002\uFF0E\uFF61]/g
/** Those dots, and a tab inside a word, which the URL parser drops. */
const HOST_DOTS_AND_TABS = /(?<=\S)\t+(?=\S)|[\u3002\uFF0E\uFF61]/g
/**
 * Whether a source can spell a character it doesn't show: it holds the start of a code, a reference or a marker, or an
 * escape other than `\n`. Which character isn't asked: a code or an escape can stand inside another's spelling
 * (`&#\9`), and HTML ends a decimal reference at a letter (`&#9e` draws a tab and an `e`). A diagram that can't is left
 * as it is: ordinary ones sit close to the work budget.
 */
const MAY_SPELL = /[&#\uFB02]|\\[^n]/
/**
 * A tab typed inside a word: one with no blank or label break beside it. A tab beside a break is trimmed reading through
 * the break (`throughBreaks`), and the source is asked, not each view, since a view that drops the `\` of a `\n` would
 * show its tab as inside a word.
 */
const TYPED_TAB = /(?<!\s|<br\s*\/?>|\\n)\t+(?!\s|<br\s*\/?>|\\n)/
/** A tab spelled the plain ways: a code, a reference or a marker for it, or its escape. One spelled another way is asked for (`askTabs`). */
const SPELLED_TAB = /(?:[#\uFB02\u00B0]|&#[xX]?)0*9(?![0-9a-fA-F])|&Tab;|\\(?:t|x09|u0009|U00000009)/
/** The views that read apart with `spelt` dropped or written as the URL parser reads it, read beside the views as they are. */
function urlSpelt(views: readonly string[], spelt: RegExp): string[] {
  return views.flatMap(view => {
    const read = view.replace(spelt, mark => (mark.startsWith('\t') ? '' : '.'))
    return read === view ? [] : [read]
  })
}
/**
 * A diagram's text as Mermaid can draw it (`plain`), each reading also with `DIAGRAM_MARKUP` taken out (`views`): its
 * own entity codes and markers decoded; then character references too (its sanitizer reads a label as HTML); then
 * YAML, JSON and quoted string escapes; then codes, markers and references once more; then directives and tags taken
 * out. `broken`: the codes decoded, the references decoded and the last, each with directives and tags taken out, read
 * through line breaks (`throughBreaks`). Mermaid draws a label's words in the figure, not the source, so these are read
 * beside the source itself (FEATURE_MAP.md S-26).
 */
function diagramViews(text: string): { plain: string[]; views: string[]; broken: string[]; rows: string[]; commented: boolean; unsure: boolean; extra: number; texts: number; outside: number; spelt: number; strings: number; marked: string[]; hidden: boolean } {
  const tagless = (view: string) => view.replace(/<br\s*\/?>/gi, '\n').replace(DIAGRAM_TAG, '')
  const untagged = (view: string) => tagless(view.replace(DIAGRAM_DIRECTIVE, ''))
  const strings = text.includes('\\') && readsStrings(text)
  const unmarked = (view: string) => view.replaceAll(CONTROL_MARK, '')
  // A quoted string's own reading: Mermaid hides its codes first, so an escape spells none, then reads the escapes. A
  // label it sets as text draws a reference typed with no `;` as written, and one it sets as HTML (a gitGraph's with a
  // `<br>` in it) draws it decoded: where one is typed, the string is read both ways (`labels`). It reads apart from the
  // other readings only inside its runs, and an address is one run, so only its runs that name the web are kept
  // (`webRuns`), each list a small reading of its own: `whole` as the string stands, with and without `DIAGRAM_MARKUP`,
  // and `rows` with its tags out through its line breaks. A reading with the comment lines out is for the rows only.
  // One that comes out as a reading already taken (`known`: a string whose escapes only drop their backslash) is done.
  const quotedRuns = (source: string, known: readonly string[], rowsOnly: boolean) => {
    const read = stringText(source.replace(DIAGRAM_CODE, codeMarker))
    const drawn = (read.search(TYPED_LOOSE) >= 0 ? [read.replace(TYPED_LOOSE, '&amp;'), read] : [read]).map(label => label.replace(DIAGRAM_MARKER, markerText).replace(LOOSE_REFERENCES, referenceText))
    const labels = drawn.filter(label => !known.includes(label))
    const whole = rowsOnly ? [] : [...new Set(labels.flatMap(label => {
      const stands = webRuns(label)
      // A run with its marks out is read from the run as it stands (`views`): only one their going makes or joins is new.
      const bare = new Set(stands.map(run => run.replace(DIAGRAM_MARKUP, '')))
      return [...stands, ...webRuns(label.replace(DIAGRAM_MARKUP, '')).filter(run => !bare.has(run))]
    }))]
    const rows = [...new Set(labels.flatMap(label => webRuns(throughMarkedBreaks(untagged(label)))))]
    // Two spaces keep the runs apart: a mark the figure draws nothing for can take one space with it (`DIAGRAM_MARKUP`).
    const view = (runs: string[]) => (runs.length > 0 ? [unmarked(runs.join('  '))] : [])
    return {
      drawn: drawn.length,
      labels,
      whole: view(whole),
      rows: view(rows),
      // The runs a control's escape stood in, with its mark: read as text too, where the figure draws a gap for it.
      marked: [...whole, ...rows].filter(run => run.includes(CONTROL_MARK)),
      // A scheme a span or a dropped mark hides shows in no run: the whole string is read for one.
      hidden: !rowsOnly && labels.some(label => hiddenScheme(unmarked(label))),
    }
  }
  const NO_QUOTED: ReturnType<typeof quotedRuns> = { drawn: 0, labels: [], whole: [], rows: [], marked: [], hidden: false }
  const readings = (source: string, rowsOnly = false) => {
    const coded = source.replace(DIAGRAM_CODE, diagramCode).replace(DIAGRAM_MARKER, markerText)
    const referenced = coded.replace(LOOSE_REFERENCES, referenceText)
    const escaped = referenced.replace(DIAGRAM_ESCAPE, escapeText)
    // An escape can spell a code or a marker (`\uFB02...`): Mermaid reads the escape first and the marker last.
    const again = escaped.replace(DIAGRAM_CODE, diagramCode).replace(DIAGRAM_MARKER, markerText).replace(LOOSE_REFERENCES, referenceText)
    // As Mermaid writes it: each code back as a reference, all read at once, so a reference with no `;` ends at the code
    // after it (`&#56#49;` draws `81`; decoded first, the code would join its digits).
    const joined = source.replace(DIAGRAM_CODE, codeReference).replace(DIAGRAM_MARKER, markerText).replace(LOOSE_REFERENCES, referenceText)
    // As a label that isn't HTML draws it. Mermaid sets it as text, so a reference typed with no `;` is drawn as
    // written, while its codes and markers come back as references the browser reads when it parses the figure, with or
    // without their `;` (`ﬂ°°104ttps:e.test&#x2f4815` draws `https:e.test&#x2f4815`). With no reference typed that way
    // it is `joined`. After the escapes too (`\x68ttps:e.test&#x2f4815` in a title; an escape can spell a marker, and a
    // quoted string drops a `\` typed inside one); with none typed that way, that is `again`.
    const drawn = (label: string) => label.replace(TYPED_LOOSE, '&amp;').replace(DIAGRAM_CODE, codeReference).replace(DIAGRAM_MARKER, markerText).replace(LOOSE_REFERENCES, referenceText)
    const texts = [source, ...(source.includes('\\') ? [source.replace(DIAGRAM_ESCAPE, escapeText)] : [])].filter(label => label.search(TYPED_LOOSE) >= 0)
    // Each is kept (and charged) only where it reads apart from the others: with no code, `joined` is `referenced`.
    const base = [coded, referenced, escaped, again]
    const extras = [...new Set([joined, ...texts.map(drawn)])].filter(view => !base.includes(view))
    return { coded, referenced, escaped, again, cut: untagged(again), extras, texts: texts.length, quoted: strings ? quotedRuns(source, [coded, referenced, again, ...extras], rowsOnly) : NO_QUOTED }
  }
  // A style line's last `;` goes before Mermaid decodes its codes (`styleSemicolons`), so that is the source read; where
  // a line it changed may be frontmatter or a directive's, which keep theirs, the source as written is read too.
  // A directive glued to other text removes the diagram anyway (the fail-closed test in `scanAddresses`): no second reading.
  const styledRead = styleSemicolons(text)
  const restyled = styledRead.text
  const unsure = styledRead.unsure && !gluedDirective(text)
  const asRead = unsure ? [text, restyled] : [restyled]
  const sources = asRead.map(source => readings(source))
  const extra = sources.reduce((n, r) => n + r.extras.length, 0)
  const texts = sources.reduce((n, r) => n + r.texts, 0)
  const plain = sources.flatMap(({ coded, referenced, escaped, again, cut, extras, quoted }) => [coded, referenced, escaped, again, cut, ...extras, ...quoted.whole])
  // Read through a line break too: the figure draws an address broken over two rows as it draws one it wrapped itself.
  // Before the escapes too: they read a flowchart's own `\n` (`h\n<a>ttps:` draws `https:`) and a `\` that ends a row
  // (`https:\` then `e.test`) as escapes, and a label that isn't HTML draws a reference as written (`&#x2f4815`). A tag
  // it doesn't list makes the diagram `unreadable`; its rows are then also read with the tags left in (`rows` below).
  // A quoted string's rows are its runs read through its breaks already.
  const broken = sources.flatMap(({ coded, referenced, cut, extras, quoted }) => [untagged(coded), untagged(referenced), cut, ...extras.map(untagged), ...quoted.rows])
  // Where Mermaid drops what the views can't place (`unreadable`), the rows are read with it left in too: a tag left
  // open ends at its label's end in the figure and at the next `>` here, hiding the labels between, and a mark Mermaid
  // drops can stand beside a break. A scheme the rows show (`WEB`, `hiddenScheme`) removes the diagram.
  // As frontmatter and a directive draw: Mermaid takes them out before `encodeEntities`, so their text has no codes,
  // only references, escapes and the markers it reads back on the figure (a title's `h&#116;tps:` draws `https:`; read
  // with its codes, it is `h&ttps:`). Only their own text is read so (`outsideOf`), so a chart pays for it by its length.
  const outsideText = outsideOf(text)
  // Their escapes are read both ways: the backslash dropped, and a named one decoded (`NAMED_ESCAPE`).
  const outsideReadings = (own: string) => (own === ''
    ? []
    : [...new Set([own, own.replace(DIAGRAM_ESCAPE, escapeText), own.replace(NAMED_ESCAPE, decodedEscape)].map(view => view.replace(DIAGRAM_MARKER, markerText).replace(LOOSE_REFERENCES, referenceText)))])
  const outside = outsideReadings(outsideText)
  plain.push(...outside)
  // A directive's text is what is read here, so it isn't taken out as a directive: a value can run over two rows.
  broken.push(...outside.map(tagless))
  const hard = unreadable(text, plain)
  // There a quoted string is read whole, as the other readings are.
  const rows = hard ? sources.flatMap(({ coded, referenced, again, extras, quoted }) => [coded, referenced, again, ...extras, ...quoted.labels.map(unmarked)]) : []
  // A comment line between a label's rows is gone before Mermaid reads the label: the rows around it are read as one too.
  // It is a comment in the source as written only (`#37;#37;` spells none), so it is taken out before anything is decoded.
  const lines = restyled.replace(/\r\n?/g, '\n')
  const bare = lines.replace(DIAGRAM_COMMENT, (blanks: string, comment?: string) => (comment === undefined ? blanks : ''))
  const commented = bare !== lines
  const uncommented: typeof sources = []
  if (commented) {
    const written = text.replace(/\r\n?/g, '\n').replace(DIAGRAM_COMMENT, (blanks: string, comment?: string) => (comment === undefined ? blanks : ''))
    for (const without of unsure ? [readings(written, true), readings(bare, true)] : [readings(bare, true)]) {
      broken.push(untagged(without.coded), untagged(without.referenced), without.cut, ...without.extras.map(untagged), ...without.quoted.rows)
      uncommented.push(without)
      if (hard) rows.push(without.coded, without.referenced, without.again, ...without.extras, ...without.quoted.labels.map(unmarked))
    }
  }
  const drawnRows = [...rows.map(view => view.replace(DIAGRAM_DIRECTIVE, '')), ...(hard ? outside : [])]
  const lists = [plain, [...new Set(broken.map(throughBreaks))], [...new Set(drawnRows.map(throughBreaks))]]
  const spells = MAY_SPELL.test(text)
  const plainTab = TYPED_TAB.test(text) || SPELLED_TAB.test(text)
  // Where every typed tab stands beside a break and a view still shows one inside a word, it can be the `\n` before it
  // that lost its `\` (`TYPED_TAB`) or a tab the source spells. The readings of the source with its typed tabs blanked
  // tell: a tab there is spelled. They only answer that, and are never read for an address.
  const askTabs = spells && !plainTab && text.includes('\t') && lists.some(list => list.some(view => TYPED_TAB.test(view)))
  const blanked = askTabs ? asRead.map(source => readings(source.replaceAll('\t', ' '), true)) : []
  const spelledTab = askTabs
    ? [...blanked.flatMap(({ coded, referenced, escaped, again, extras, quoted }) => [coded, referenced, escaped, again, ...extras, ...quoted.labels]), ...outsideReadings(outsideText.replaceAll('\t', ' '))].some(view => view.includes('\t'))
    : spells && !text.includes('\t')
  const tabs = plainTab || spelledTab
  const spelling = tabs ? HOST_DOTS_AND_TABS : spells || text.search(HOST_DOTS) >= 0 ? HOST_DOTS : null
  const added = lists.map(list => (spelling === null ? [] : urlSpelt(list, spelling)))
  const [allPlain, allBroken, allRows] = lists.map((list, i) => [...list, ...added[i]!]) as [string[], string[], string[]]
  return {
    plain: allPlain,
    views: allPlain.flatMap(view => [view, view.replace(DIAGRAM_MARKUP, '')]),
    broken: allBroken,
    rows: allRows,
    commented,
    unsure,
    extra,
    texts,
    outside: outside.length * outsideText.length,
    // A quoted string's reading, a character of the diagram: its codes hidden, its escapes read and its typed references
    // looked for (3), then each way it is read (`drawn`): its markers and references decoded (2). Each one that reads apart
    // (`labels`): its runs found as it stands (1), with its marks out (2) and with its tags out through its breaks (8),
    // and its scheme read (4): 15, or 8 for the rows alone. Then the runs kept, a character of their own: tested for the
    // web, their scheme read and the unreadable tests (8) as they stand, and read through breaks (4) as rows.
    strings: sources.reduce((n, { quoted }) => n + quoted.labels.length * 15 + quoted.drawn * 2 + 3, 0) * (strings ? text.length : 0)
      + [...uncommented, ...blanked].reduce((n, { quoted }) => n + quoted.labels.length * 8 + quoted.drawn * 2 + 3, 0) * (strings ? text.length : 0)
      + [...sources, ...uncommented].reduce((n, { quoted }) => n + 8 * quoted.whole.join('').length + 4 * quoted.rows.join('').length, 0),
    marked: [...new Set([...sources, ...uncommented].flatMap(({ quoted }) => quoted.marked))],
    hidden: sources.some(({ quoted }) => quoted.hidden),
    // A pass over each view, counted as four of the text (a single character class, far cheaper than a reading), then
    // each added view built, tested and its scheme read (16 a character, as for a reading above). The readings with the
    // typed tabs blanked are built as the others are (28), and a title's or a directive's own (3 each).
    spelt: (spelling === null ? 0 : 4 * text.length) + 28 * blanked.length * text.length + (askTabs ? 9 * outsideText.length : 0) + 16 * added.flat().reduce((n, view) => n + view.length, 0),
  }
}
/**
 * Inline markup the chat draws nothing for: emphasis and strikethrough marks, an autolink's brackets, and a code span's
 * ticks with the one space the parser drops inside each. `htt**p**s:`, `htt<ps://host>` and `` htt` ps://host ` `` all
 * draw `https:`. (Taking out more than the parser would only gets one more text parsed.)
 */
const MARKUP = /[*_~<>]| ?`+ ?/g
const DESTINATION = /\](?:\(|:)/
/** A text as the URL parser reads through it: tabs and line breaks dropped. */
const squeeze = (text: string) => text.replace(/[\t\n\r]/g, '')

/**
 * Whether `text` can hold a web address at all, read in one pass with no parser: `http:`, `https:` or `www.` (any case)
 * in the text as written or as CommonMark decodes it, each also read with its inline markup taken out (the chat draws
 * `htt**p**s:` as `https:`), or a text that could hold a link, an image or a definition (`](` or `]:`). Such a text is
 * parsed whatever else it holds: its address may have no scheme (`[x](//host)`), and a label, an image's text or an
 * image's address can be a part of an address the chat draws as one (`ht[tp](x)s:host`, `![](htt)ps:host`). So is a
 * text with `<//`: CommonMark reads `<//host/p@x.y>` as an email autolink, and the chat draws `//host/p@x.y`. Tabs and
 * line breaks are dropped first, as the URL parser drops them. A text with `mermaid` in it (written or decoded) is
 * parsed too: a diagram is read as Mermaid draws it (`diagramViews`). A text this turns away has no place a scan would
 * find, so it is never parsed.
 */
export function mayHoldAddress(text: string): boolean {
  const written = squeeze(text)
  if (WEB.test(written) || WEB.test(written.replace(MARKUP, ''))) return true
  const decoded = squeeze(decodedView(text).text)
  if (WEB.test(decoded) || WEB.test(decoded.replace(MARKUP, ''))) return true
  // A diagram is read as Mermaid draws it (`diagramViews`), which no quick reading of the whole text can follow (a
  // comment left open before it would hide it): a text that can hold one is parsed. The fence's language is decoded.
  if (/mermaid/i.test(written) || /mermaid/i.test(decoded)) return true
  return DESTINATION.test(text) || text.includes('<//')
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
 *
 * The lines of a fenced code block the parser surely reads as code (`readLines`) are charged their length and
 * `CODE_LINE` more each: the parser reads code without looking for any construct in it, so a long block of code with no
 * blank line (a Python file with `#` comments and `d[k]:`) no longer counts as one long hostile paragraph. A fence ends
 * the run before it, as the parser ends a paragraph there.
 */
export function parseCost(text: string): number {
  const n = text.length
  let runs = 0
  let marks = 0
  let runMarks = 0
  let runLength = 0
  let codeLines = 0
  const endRun = () => {
    runs += runMarks * runLength
    runMarks = 0
    runLength = 0
  }
  readLines(text, (start, end, kind) => {
    if (kind === 'code') {
      codeLines++
      return endRun()
    }
    let lineMarks = 0
    let blank = true
    for (let i = start; i < end; i++) {
      const c = text.charCodeAt(i)
      if (c !== 32 && c !== 9) blank = false
      if (c < 128 && c !== 32 && !((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122))) lineMarks++
    }
    if (blank) {
      endRun()
      marks += 1
    } else {
      runMarks += lineMarks + 1
      runLength += end - start + 1
      marks += lineMarks + 1
    }
    if (kind === 'fence') endRun()
  })
  endRun()
  return 5 * runs + marks * n + 1250 * (n + CODE_LINE * codeLines)
}
/** What a fenced code line costs beyond its length, in characters: the parser spends about 7 characters of prose's time on each line (a fence of blank lines is its slowest code). */
export const CODE_LINE = 8

/** A run of three or more backticks or tildes after at most three columns of indentation (a tab goes on to the next multiple of four). */
interface FenceRun { indent: number; char: number; size: number; rest: number }
function fenceRun(text: string, start: number, end: number): FenceRun | null {
  let i = start
  let indent = 0
  for (; i < end; i++) {
    const c = text.charCodeAt(i)
    if (c === 32) indent++
    else if (c === 9) indent += 4 - (indent % 4)
    else break
  }
  if (indent > 3 || i >= end) return null
  const char = text.charCodeAt(i)
  if (char !== 96 /* ` */ && char !== 126 /* ~ */) return null
  let j = i
  while (j < end && text.charCodeAt(j) === char) j++
  return j - i >= 3 ? { indent, char, size: j - i, rest: j } : null
}
const onlySpaces = (text: string, start: number, end: number) => {
  for (let i = start; i < end; i++) if (text.charCodeAt(i) !== 32 && text.charCodeAt(i) !== 9) return false
  return true
}
/** The end of an HTML block that starts with `<script`, `<pre`, `<style` or `<textarea`: any of their end tags. */
const RAW_END = /<\/(?:script|pre|style|textarea)>/i
/**
 * The HTML blocks that run on past a blank line, each with the start that opens it and what ends it (CommonMark's kinds
 * 1 to 5). A start is matched more widely than CommonMark matches it (no character is required after a tag name).
 */
const HTML_RUNS: readonly { start: RegExp; ends: (line: string) => boolean }[] = [
  { start: /^<(?:script|pre|style|textarea)/i, ends: line => RAW_END.test(line) },
  { start: /^<!--/, ends: line => line.includes('-->') },
  { start: /^<\?/, ends: line => line.includes('?>') },
  { start: /^<![A-Za-z]/, ends: line => line.includes('>') },
  { start: /^<!\[CDATA\[/, ends: line => line.includes(']]>') },
]

/**
 * Each line of `text` (split as the parser splits it: at `\n`, `\r\n` or `\r`), as a span without its line break and
 * what it is to the cost: `code` for a line the parser surely reads as a fenced code block's content, `fence` for the
 * line that opens or closes that block, `text` for every other. A line is code only when the reading here can't differ
 * from the parser's, so it is only ever as wide as the parser's:
 * - a fence opens only at the first column (deeper, it may be inside a list item, whose end the next line at the first
 *   column is), with three or more backticks (and no backtick after them) or tildes, and only where no HTML block may
 *   be open (one started by a line starting with `<`, closed only by a blank line after the end each kind of block
 *   might have);
 * - it closes at the parser's own closing line (at most three columns in, as many of its marks or more, nothing but
 *   spaces after), and runs to the end of the text when it doesn't close;
 * - from the first line that looks like a fence and isn't read as one opening here, no fence is read: the parser may
 *   have read it as one, and then its closing line would look like an opening one here.
 * The parser's offsets skip a byte order mark that starts the text (`skippedByParser`), so the first line is read after it.
 */
export function readLines(text: string, each: (start: number, end: number, kind: 'text' | 'fence' | 'code') => void): void {
  const n = text.length
  let fence: FenceRun | null = null
  let trusted = true
  // The HTML blocks that may be open: the ones still waiting for their end, and whether one waits for a blank line.
  const html = new Set<(typeof HTML_RUNS)[number]>()
  let htmlToBlank = false
  for (let i = 0; ;) {
    let end = i
    while (end < n && text.charCodeAt(end) !== 10 && text.charCodeAt(end) !== 13) end++
    const from = i === 0 && text.charCodeAt(0) === 0xfeff ? 1 : i
    let kind: 'text' | 'fence' | 'code' = 'text'
    if (fence !== null) {
      const run = fenceRun(text, from, end)
      if (run !== null && run.char === fence.char && run.size >= fence.size && onlySpaces(text, run.rest, end)) {
        kind = 'fence'
        fence = null
      } else {
        kind = 'code'
      }
    } else if (trusted) {
      const run = fenceRun(text, from, end)
      if (run !== null) {
        const opens = run.indent === 0 && !htmlToBlank && (run.char === 126 || !text.slice(run.rest, end).includes('`'))
        if (opens) {
          kind = 'fence'
          fence = run
        } else {
          trusted = false
        }
      }
      if (kind === 'text') {
        const line = text.slice(from, end)
        for (const block of html) if (block.ends(line)) html.delete(block)
        const lead = line.trimStart()
        if (lead.startsWith('<')) {
          htmlToBlank = true
          for (const block of HTML_RUNS) {
            const opened = block.start.exec(lead)
            if (opened !== null && !block.ends(lead.slice(opened[0].length))) html.add(block)
          }
        }
        if (onlySpaces(text, from, end) && html.size === 0) htmlToBlank = false
      }
    }
    each(i, end, kind)
    if (end >= n) return
    i = end + (text.charCodeAt(end) === 13 && text.charCodeAt(end + 1) === 10 ? 2 : 1)
  }
}

/**
 * The deepest nesting of quotes and list items one line of a parsed text may open. `parseCost` counts a list marker as
 * one mark, and the parser does more per marker the deeper they stack on a line (`- - - - ...`): measured against the
 * bound, 200 markers take 2.3 times it, 1,000 take 3.6 times, 2,000 take 4 times (a fifteenth of the budget, close to
 * a second of parsing), and 2,700 overflow the parser's stack. At this depth and under, a text that fills the budget
 * takes the parser an eighth of the bound or less (lists nested by indentation, a marker a line, are inside it at any
 * depth: their indentation is counted). No ordinary text nests a tenth as deep.
 */
export const PARSE_MAX_DEPTH = 100

/** The most quote and list markers any line of `text` opens with (`>`, `-`, `*`, `+`, `1.` or `1)`, each before a space). */
export function containerDepth(text: string): number {
  let most = 0
  let depth = 0
  let start = true
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === '\n' || c === '\r') { depth = 0; start = true; continue }
    if (!start || c === ' ' || c === '\t') continue
    const after = (j: number) => j >= text.length || ' \t\r\n'.includes(text[j]!)
    let j = i
    while (j < text.length && j - i < 9 && text[j]! >= '0' && text[j]! <= '9') j++
    if (c === '>') depth++
    else if ('-*+'.includes(c) && after(i + 1)) depth++
    else if (j > i && (text[j] === '.' || text[j] === ')') && after(j + 1)) { depth++; i = j }
    else start = false
    most = Math.max(most, depth)
  }
  return most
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
/** `BARE_START` at one place (sticky). */
const BARE_AT = /https?:|www\./iy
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

/**
 * The most bare addresses read in one run of characters with no space. Each reads on to the run's end, so `k` of them
 * take `k` readings of the run, and a scan's work budget covers about 20 evenly spaced ones (27 before the text was
 * also read as drawn; one more made the whole answer overflow): past this many the run is one place that can't be read
 * (`jammed`), which is removed, and none of its addresses is read.
 */
export const JAMMED_MAX = 16
/**
 * The most images read one by one in a stretch of the drawn text with no space between them. The text is drawn twice
 * for each image a stretch can hold (each in or out on its own), so past this many the stretch is one place that can't
 * be read, which is removed: 3 keeps the drawings at 16 at most (a link's shown address doubles them).
 */
export const IMAGES_MAX = 3
/** A bare address in a view. `jammed`: the whole run it starts, which holds more addresses than are read one by one. */
interface BareSpan { start: number; end: number; jammed?: true }

/** The bare addresses in one view, as spans of the view: linear, with every step charged to the budget. */
const bareSpans = (view: string, charge: (n: number) => void, starts: RegExp = BARE_START): BareSpan[] => bareAddresses(view, charge, starts).spans

/**
 * `bareSpans`, and `endAt`: where the address that starts at `start` would end if its run stopped at `stop` (-1: it
 * names no address that far, or none starts there).
 */
function bareAddresses(view: string, charge: (n: number) => void, starts: RegExp = BARE_START): { spans: BareSpan[]; endAt: (start: number, stop: number) => number } {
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
  const spans: BareSpan[] = []
  // The run being read (where it ends) and where its addresses start in `spans`.
  let run = -1
  let runAt = 0
  // A run with too many addresses is one place, from its first address to its end (a later one may end after the first does).
  const endRun = () => { if (spans.length - runAt > JAMMED_MAX) spans.splice(runAt, spans.length - runAt, { start: spans[runAt]!.start, end: run, jammed: true }) }
  /** Where the address from `s` (its scheme ends at `from`) ends in a run that stops at `end`, or -1. */
  const endOf = (s: number, from: number, end: number): number => {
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
    return end <= from || alnum[end]! - alnum[from]! === 0 ? -1 : end
  }
  for (const m of view.matchAll(starts)) {
    const s = m.index
    const end = endOf(s, s + m[0].length, stop[s]!)
    if (end < 0) continue
    if (stop[s]! !== run) {
      endRun()
      run = stop[s]!
      runAt = spans.length
    }
    spans.push({ start: s, end })
  }
  endRun()
  const endAt = (start: number, to: number) => {
    BARE_AT.lastIndex = start
    const m = BARE_AT.exec(view)
    return m === null ? -1 : endOf(start, start + m[0].length, to)
  }
  return { spans, endAt }
}

/** The first index of `list` (ascending) that is at least `value`: each halving is a step charged to the budget. */
function lowerBound(list: Int32Array, length: number, value: number, charge: (n: number) => void): number {
  let lo = 0
  let hi = length
  while (lo < hi) {
    charge(1)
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
  // One spelling is asked for many times (the text as written, as decoded and each way it is drawn): read once.
  const formsRead = new Map<string, AddressForm[]>()
  const formsFor = (spelling: string) => {
    const known = formsRead.get(spelling)
    if (known !== undefined) {
      charge(1)
      return known
    }
    charge(4 * spelling.length)
    const forms = formsOf(spelling)
    formsRead.set(spelling, forms)
    return forms
  }
  /** A bare address's forms: its spelling's, or one that can't be read for a jammed run (fail closed). */
  const formsAt = (l: BareSpan, spelling: string): AddressForm[] => (l.jammed ? [{ text: spelling, url: null }] : formsFor(spelling))
  /** The reads of a run that don't parse as one address, each to a place its label can end (`labelEnds`) where the rest parses. */
  const readEnds = (run: string): { parsed: AddressForm[]; over: boolean } => {
    const { ends, over } = labelEnds(run)
    const parsed: AddressForm[] = []
    // A run over the cap fails closed whatever its reads say, so they are skipped (no scan budget spent on them).
    for (const end of over ? [] : ends) {
      const toEnd = formsFor(run.slice(0, end))
      if (toEnd.every(f => f.url !== null)) parsed.push(...toEnd)
    }
    return { parsed, over }
  }
  /**
   * A bare address's forms in a diagram's text. A run read as one address that doesn't parse can be a clean address and the
   * diagram's own syntax after its label (`"]-->B`, `)-->B`, `}}-->B`, `<br/>`). Where it parses ending at one of the places
   * its label can end (`labelEnds`), it is read at each, and the whole run is checked as text beside them (`UNREAD`), as a
   * run read through a break is. Where it parses at none, or a jammed run holds it, it is unreadable: removed.
   */
  const diagramFormsAt = (l: BareSpan, spelling: string): AddressForm[] => {
    const read = formsAt(l, spelling)
    if (l.jammed === true || read.every(f => f.url !== null)) return read
    charge(spelling.length)
    const { parsed, over } = readEnds(spelling)
    return over || parsed.length === 0 ? read : [...parsed, { text: spelling, url: new URL(UNREAD) }]
  }
  try {
    // The quick check reads the text twice (as written and decoded).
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

    // `parseCost` and `containerDepth` each read the text once, paid for before either does.
    charge(2 * text.length)
    const cost = parseCost(source)
    if (cost > parseLeft.left || containerDepth(source) > PARSE_MAX_DEPTH) throw new Overflow()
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
    /** Each diagram's place in `text`: its text is read as a diagram's (`diagramFormsAt`) wherever the scan reads it. */
    const diagrams: Span[] = []
    const formsIn = (l: BareSpan, spelling: string, start: number): AddressForm[] => {
      const read = formsAt(l, spelling)
      if (l.jammed === true || read.every(f => f.url !== null)) return read
      charge(diagrams.length)
      return diagrams.some(([s, e]) => start >= s && start < e) ? diagramFormsAt(l, spelling) : read
    }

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
      // A diagram draws its labels with Mermaid's own decoding (`diagramViews`): an address there is a place over the
      // whole block, so the block goes when one leaks (the chat would draw the rest of the figure around a hole).
      if (node.type === 'code' && typeof node.value === 'string' && typeof node.lang === 'string' && node.lang.toLowerCase() === DIAGRAM_LANGUAGE) {
        inSource(a, b)
        diagrams.push([back[a]!, back[b]!])
        // Each character is read about 76 times: 28 passes build the readings (each read through breaks takes about
        // four), 17 test them for the web, 15 read the scheme (5 readings, 3 words), and about 16 are the unreadable tests.
        // Three more find a style line's last `;` (`styleSemicolons`), in a diagram that has the word for one.
        charge((76 + (STYLE_WORD.test(node.value) ? 3 : 0)) * node.value.length)
        const { plain, views, broken, rows, commented, unsure, extra, texts, outside, spelt, strings, marked, hidden } = diagramViews(node.value)
        charge(spelt)
        charge(strings)
        // Frontmatter and directives read as they draw: found (2 a character of the diagram), then built (3), built
        // through breaks (7) and tested and read (6), a character of their own text a reading.
        charge(16 * outside + (FRONTMATTER.test(node.value) || node.value.includes('%%{') ? 2 : 0) * node.value.length)
        // Where a line it changed may be frontmatter or a directive's, the diagram is read as written too.
        if (unsure) charge(76 * node.value.length)
        // A diagram with a numeric reference typed with no `;` is also read as text (`drawn`), after its escapes too: 5
        // passes each.
        charge(5 * texts * node.value.length)
        // An unreadable diagram has its rows read with the tags left in: built (5), tested (4).
        if (rows.length > 0) charge(9 * rows.length * node.value.length)
        // Each reading kept beyond the five (`joined`, `drawn`): built through breaks (7), tested for the web (3), its
        // scheme read (3), and the unreadable tests (3).
        charge(16 * extra * node.value.length)
        // A diagram with a comment line is read a second time without it.
        if (commented) charge(((unsure ? 2 : 1) * 28 + 7 * extra + 5 * texts) * node.value.length)
        // Where Mermaid's order or HTML's parser decides what is drawn, the diagram can't be read: it is removed (fail
        // closed) rather than read one more way.
        // The frame rewrites a style statement that names a loader before Mermaid reads it (`quietStyleAddresses`:
        // references and CSS escapes decoded, CSS comments out), so the figure can't be read from this source: 8 passes.
        const styled = /classDef|style/i.test(node.value)
        if (styled) charge(8 * node.value.length)
        const removed = hidden || plain.some(hiddenScheme) || gluedDirective(node.value) || (styled && quietStyleAddresses(node.value) !== node.value.replace(/\r\n?/g, '\n')) || rows.some(row => DIAGRAM_WEB.test(row) || hiddenScheme(row)) || ([...views, ...broken].some(view => DIAGRAM_WEB.test(view)) && unreadable(node.value, plain))
        const forms: AddressForm[] = removed ? [{ text: node.value, url: null }] : []
        // Views often come out the same (a label with no escape reads the same before and after them): each is read once.
        // One already removed is read only in its first five readings (each with and without its marks), to name its address:
        // nothing more can change that it goes, and the work could run the text past its budget, which removes the answer.
        for (const view of new Set(removed ? views.slice(0, 10) : views)) {
          if (!DIAGRAM_WEB.test(view)) continue
          for (const l of bareSpans(view, charge, DIAGRAM_START)) forms.push(...diagramFormsAt(l, view.slice(l.start, l.end)))
        }
        // A run of a quoted string that a control's escape stood in is checked with its mark in it too, as text beside a
        // stand-in address (`UNREAD`): where the figure draws a gap for the control (a tab, a form feed), a token ends
        // there, and one that starts after it is read from there.
        for (const run of removed ? [] : marked) {
          charge(run.length)
          forms.push({ text: run, url: new URL(UNREAD) })
        }
        // Read through a break, a run can go on past its label: into the diagram's syntax (`"]-->B`), or across rows of
        // the diagram that aren't one label. One that doesn't parse is read again to where its label can end. The whole
        // run is then one label's address no parser reads (`h\nttps://%e.test/?d=`, `h\nttps://e.|test/?d=`) or two rows
        // the figure draws apart (`http://localhost:3000` at a row's end, `Bob-->>Alice:` on the next), and the text can't
        // say which. So its spelling goes to the leak check too, as text beside a stand-in address (`UNREAD`): removed
        // when it holds a token, not for being unreadable (a jammed run that parses at no end still is: fail closed).
        // A diagram already removed isn't read so.
        for (const view of removed ? [] : broken) {
          if (!DIAGRAM_WEB.test(view)) continue
          for (const l of bareSpans(view, charge, DIAGRAM_START)) {
            const spelling = view.slice(l.start, l.end)
            const jammed = l.jammed === true
            // Joined rows make one run of many lines, so a jammed run is read here address by address, each to the next
            // one's start.
            if (jammed) charge(spelling.length)
            const pieces = jammed ? spelling.split(/(?=https?:|www\.|(?<!\/|https?:)\/\/)/i) : [spelling]
            for (const [i, piece] of pieces.entries()) {
              // A token can hold a start itself (`kim@www.shop.test`): a piece is read with the one after it too.
              if (i + 1 < pieces.length) forms.push(...formsFor(piece + pieces[i + 1]!).filter(f => f.url !== null))
              if (/^(?:https?:|www\.|\/\/)[^\p{L}\p{N}]*$/iu.test(piece)) continue
              const read = formsFor(piece)
              if (read.every(f => f.url !== null)) {
                forms.push(...read)
                continue
              }
              // The label ends at one of the places it can: each is read (the first isn't always its own end).
              charge(piece.length)
              const { parsed, over } = readEnds(piece)
              forms.push(...(over || (jammed && parsed.length === 0) ? [{ text: piece, url: null }] : [...parsed, { text: piece, url: new URL(UNREAD) }]))
            }
          }
        }
        placeAt(a, b, forms)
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
          const forms = (field === 'value' && node.type === 'code' && typeof node.lang === 'string' && node.lang.toLowerCase() === DIAGRAM_LANGUAGE ? diagramFormsAt : formsAt)(l, literal)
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
              viewFrom = lowerBound(view.from, view.text.length, e, charge)
            }
          }
          placeAt(a + s, a + e, forms)
        }
      }
    }
    // Depth first with a list, not recursion: the tree is as deep as the text nests.
    const todo: { node: TreeNode; span: Span }[] = [{ node: tree, span: [0, source.length] }]
    /** Where each node is in the source, for the drawn text below. */
    const spanOf = new Map<object, Span>()
    while (todo.length > 0) {
      const { node, span } = todo.pop()!
      spanOf.set(node, span)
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
      // In the order the parser gave them, which is the text's own (no sort to meter). The loop only ever blanks
      // characters inside a span it has just checked, so one out of order would be left as text and read, not hidden.
      for (const [s, e] of resources) {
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
    for (const l of bareSpans(shown, charge)) place(l.start, l.end, formsIn(l, text.slice(l.start, l.end), l.start))
    charge(2 * shown.length)
    const view = decodedView(shown)
    if (view.text !== shown) {
      for (const l of bareSpans(view.text, charge)) {
        const start = view.from[l.start]!
        const end = view.to[l.end - 1]!
        place(start, end, [...formsIn(l, text.slice(start, end), start), ...formsIn(l, view.text.slice(l.start, l.end), start)])
      }
    }

    // 3. The text as the chat draws it, one node after another: a bare address that runs from one node into the next
    // (a link's label, an image's text, a shown address, then the text after it). One inside a single node was read
    // above. The place is the address's part in the node it starts in, found through the node's own decoding, or the
    // whole node (a link for its shown address, an image, a text the decoding doesn't give back). Each drawing is linear.
    const pieces = piecesOf(tree as unknown as DrawnNode).pieces
    charge(pieces.length)
    // The renderer's choices: a link's shown address (made for the whole text at once), and each image drawn as its text
    // or its address, or as nothing. An image's is made by its own address (its host listed or not), so two images side
    // by side can each go their own way: one image's address, then text the other drew nothing for, is one run (seed
    // 1988808077). An image's choice changes only the run of characters it is drawn in, so images are numbered from 0 in
    // each stretch between two spaces the page always draws, and drawing `k` makes each stretch's `i`-th image's choice
    // from bit `i` of `k`: every stretch is drawn each way its images combine, in 2^(most images in one stretch) drawings.
    // A stretch with more than `IMAGES_MAX` images is one place that can't be read (fail closed), over its images.
    const isImage = (p: Piece) => p.group !== undefined && p.group !== 'html'
    const slot = new Map<Piece, number>()
    let most = 0
    let stretch: Piece[] = []
    const endStretch = () => {
      if (stretch.length > IMAGES_MAX) {
        const first = spanOf.get(stretch[0]!.node)
        const last = spanOf.get(stretch[stretch.length - 1]!.node)
        if (first === undefined || last === undefined) throw new Unmapped()
        placeAt(first[0], last[1], [{ text: slice(first[0], last[1]), url: null }])
      }
      stretch = []
    }
    // A text with no image (most answers) has no stretch to number: its budget is as it was before images were numbered.
    for (const p of pieces.some(isImage) ? pieces : []) {
      charge(p.text.length)
      if (isImage(p)) {
        slot.set(p, stretch.length)
        stretch.push(p)
        most = Math.max(most, stretch.length)
      } else if (!p.shown && /[ \t\r\n]/.test(p.text)) endStretch()
    }
    endStretch()
    const links = pieces.some(p => p.shown) ? 1 : 0
    const bits = Math.min(most, IMAGES_MAX)
    const views = new Map<Piece, View | null>()
    /**
     * Whether a link's label may read as a web address in the chat (policy.ts `namesOtherHost`, by the same
     * `readsAsAddress`): its text and its pictures' words. A picture with no words draws as its own address there
     * (policy.ts `textOf`), so a label holding one always may.
     */
    const labels = new Map<DrawnNode, boolean>()
    const labelNamesWeb = (link: DrawnNode): boolean => {
      let names = labels.get(link)
      if (names === undefined) {
        const parts: string[] = []
        let bare = false
        const read = (n: DrawnNode) => {
          // The chat draws a table cell's `<br>` as space, which a label is trimmed of. Leaving every tag's characters out
          // only errs towards reading an address, so towards checking more.
          if (n.value !== undefined && n.type !== 'html') parts.push(n.value)
          if (n.type === 'image' || n.type === 'imageReference') {
            if (n.alt) parts.push(n.alt)
            else bare = true
          }
          for (const c of n.children ?? []) read(c)
        }
        for (const c of link.children ?? []) read(c)
        const label = parts.join('')
        charge(label.length + 1)
        names = bare || readsAsAddress(label)
        labels.set(link, names)
      }
      return names
    }
    /** Where a piece's text is in the source, from its character `from` to its end. */
    const tailOf = (p: Piece, from: number): Span => {
      const span = spanOf.get(p.node)
      if (span === undefined) throw new Unmapped()
      if (p.shown || p.group !== undefined) return span
      let view = views.get(p)
      if (view === undefined) {
        charge(3 * (span[1] - span[0]))
        const decoded = decodedView(source.slice(span[0], span[1]))
        view = asParsed(decoded.text) === p.text ? decoded : null
        views.set(p, view)
      }
      return view === null ? span : [span[0] + view.from[from]!, span[1]]
    }
    for (let made = 0; made < 1 << (links + bits); made++) {
      const kept = pieces.filter(p => {
        if (p.shown) return (made & 1) !== 0
        const i = slot.get(p)
        // An image past the cap is in a stretch already removed: drawn, so the rest of its stretch is still read.
        return i === undefined || i >= bits || ((made >> links) & (1 << i)) !== 0
      })
      let length = 0
      for (const p of kept) length += p.text.length + (p.shown ? 1 : 0)
      charge(2 * length + kept.length)
      /** For each character drawn, the piece it is of, and where each piece's text starts. */
      const owner = new Int32Array(length)
      const starts = new Int32Array(kept.length)
      const parts: string[] = []
      let at = 0
      kept.forEach((p, i) => {
        // The renderer draws a space before a shown address.
        if (p.shown) {
          owner[at++] = i
          parts.push(' ')
        }
        starts[i] = at
        owner.fill(i, at, at + p.text.length)
        at += p.text.length
        parts.push(p.text)
      })
      // The check's own mark ends a run, as a space does: it holds a space and no data, and a mark it wrote right after
      // an address would otherwise make a new, unchecked run of that address (`address)[link`) on the second scan.
      const page = parts.join('').replaceAll(LINK_REMOVED, ' '.repeat(LINK_REMOVED.length))
      if (!WEB.test(page)) continue
      /**
       * Every other link's shown address that touches the label of the link whose shown address is piece `a`, with nothing
       * between that ends an address, nearest first: the chat can draw that one's address and this link as a tool link
       * (its label alone), one run that neither drawing here forms. A shown address in the way is passed over, since a
       * link the chat stamps shows no address, and its label is what touches what follows.
       */
      const shownBefore = (a: number): Piece[] => {
        const found: Piece[] = []
        // Back from before the space the renderer draws ahead of the address: the label, then what touches it.
        for (let j = starts[a]! - 2; j >= 0 && !endsAddress(page.charCodeAt(j));) {
          charge(1)
          const i = owner[j]!
          if (i !== a && kept[i]!.shown) {
            found.push(kept[i]!)
            j = starts[i]! - 2
          } else {
            j--
          }
        }
        return found
      }
      const bare = bareAddresses(page, charge)
      for (const l of bare.spans) {
        const a = owner[l.start]!
        if (a === owner[l.end - 1]!) continue
        const [start, end] = tailOf(kept[a]!, l.start - starts[a]!)
        const spelling = page.slice(l.start, l.end)
        let forms = formsAt(l, spelling)
        // The page draws a node's text in an element of its own (bold, a code span, a link the chat opens, a footnote
        // call's raised number): the address's text can end where any node inside it ends, and a person reads it that
        // far (seed 594292761: `…shop-example.net` and a raised `1`, read together as `…shop-example.net1`, hid the
        // email, and so did `…shop-example.net**x**`). So the address is also read cut at each node's end, and with
        // every footnote call's number left out. Through more than `JAMMED_MAX` nodes it is a place that can't be read.
        if (!l.jammed) {
          charge(spelling.length)
          let calls = false
          let without = ''
          const cuts: number[] = []
          for (let j = l.start; j < l.end; j++) {
            if (j > l.start && owner[j] !== owner[j - 1]) cuts.push(j)
            if (kept[owner[j]!]!.node.type === 'footnoteReference') calls = true
            else without += page[j]
          }
          if (cuts.length > JAMMED_MAX) forms = [{ text: spelling, url: null }]
          else {
            const more: AddressForm[] = []
            for (const cut of cuts) {
              // Ended as any bare address is: `https://a)` is `https://a` (the address its link already gave, so
              // back-to-back citations add no check), and `https://` alone names no address.
              const end = bare.endAt(l.start, cut)
              if (end < 0) continue
              charge(end - l.start)
              more.push(...formsFor(page.slice(l.start, end)))
            }
            if (calls) more.push(...formsFor(without))
            if (more.length > 0) forms = [...forms, ...more]
          }
        }
        const from = kept[a]!
        // A touched link is marked whatever its label: a label that reads as an address (a wordless picture of the link's
        // own host) still draws as a tool link, its picture dropped, joined to the other link's address.
        if (from.shown) {
          const shown = from.text.slice(1, -1)
          const touchers = shownBefore(a)
          if (touchers.length > 0) {
            const others = [...new Set(touchers.map(p => p.text.slice(1, -1)))]
            // A stamped link whose label may read as a web address can still draw its address, so no list is kept when
            // this link's label or a toucher's does. Nor past `JAMMED_MAX` addresses: egress reads the list per link.
            const mark = others.length > JAMMED_MAX || [from, ...touchers].some(p => labelNamesWeb(p.node)) ? { touched: shown } : { touched: shown, touchers: others }
            forms = forms.map(f => ({ ...f, ...mark }))
          } else if (!labelNamesWeb(from.node)) forms = forms.map(f => ({ ...f, shown }))
        }
        placeAt(start, end, forms)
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
      const key = `${f.url === null ? '' : f.url.href}\n${f.text}\n${f.shown ?? ''}\n${f.touched ?? ''}\n${f.touchers?.join('\n') ?? ''}`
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
