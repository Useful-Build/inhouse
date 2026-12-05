// The links an agent wrote in a chat, which a person's paste never turns into a typed link (S-29, #919 round 1): an
// agent steered by a page it read can write an address that carries data (`?d=<base64>`, or a subdomain) and ask the
// person to paste it. The BrandAgent never grants a link an agent wrote first (core.ts `typedToGrant`).
//
// The person copies what the chat DRAWS, not the Markdown. Rounds 1 to 3 of #934 compared a typed link with a few views
// of the agent's Markdown made by regex and a partial tree walk, each parsed again on every send under one small budget.
// Every round found a shape the chat draws as a clean address and no view held (a label cut by a link, an angle
// autolink, a padded code span, a footnote number, an image on a listed host), and a long chat lost its grants to the
// budget. Since round 4 there is one drawn text per event, made once, when the event is stored:
//
// - `drawnText` parses the string exactly as the chat's renderer does (src/screens/chat/markdown/renderer.tsx: the one
//   rewrite `keepBareGreaterThan`, then mdast-util-from-markdown with micromark's GFM) and writes out what the renderer
//   draws of each node: text and code as their text, a link as its label, an autolink as its address, a footnote call
//   as its number (numbered as the renderer numbers them) and each footnote after the text. The differential test
//   (src/screens/chat/markdown/drawn-text.differential.test.ts) renders texts through the real `Markdown` component
//   and checks every run of characters it draws is in this text.
// - Three things the renderer draws one way or another, so both are written: raw HTML (shown as text today; a renderer
//   that drops it draws the address around it whole), and an image (an `<img>` on a host the brand lists, whose alt a
//   copy may or may not carry; its alt as text anywhere else). Each run of characters with such a part is written once
//   per choice (`variants`): all raw HTML in or out, each image host in or out.
// - Every destination and title is written too: a listed link can be copied from the link. A link the answer may not
//   open shows its address after the label, `label (https://...)`, when the server checked the answer (plugins.ts
//   `rehypeBlockedLinkAddress`), and whatever follows the link is then drawn right after that address. Each link's
//   address is written that way too, as the renderer writes it (`shownHref`), with the rest of its run (`variants`).
// - `drawEvent` adds the drawn text with its character references decoded (the renderer leaves them as written inside
//   a bare address it reads as one literal link; a surface that decodes them draws the address whole), and the key
//   (`typedLinkKey`) of every address written out in full in any view, so the URL parser's own rewrites (a `..`
//   segment, a default port) are matched without a parse on the send.
//
// A string with none of `[ < & \` and no backtick (once the renderer's rewrite is done: `toDraw`) has no link, image,
// footnote, HTML, character reference, escape or code span: the only marks Markdown can take out of a run of its
// characters are `*`, `_` and `~`, so it is never parsed and is compared as written and without those marks (`MARKS`).
// One exception is parsed all the same: a string with a web address and a character the renderer percent-encodes in
// one (`ENCODED`), since a bare address is a link too and may be shown a second time, encoded.
//
// A string that can't be drawn (past `PARSE_BUDGET`, the answer check's own bound, or the nesting bound; the parser
// out of stack; more than `GROUPS_MAX` choices in one run; a drawn text too long to store) makes its event undrawable:
// every typed link then counts as written by it (fail closed). Comparing only its raw text would grant
// `ht[tp](x)s:/[/](x)evil.example.com/?d=SEC[RE](x)T` beside 40,000 characters of `[](x)`, which the chat draws as a
// clean address and nothing else. What it costs: an answer with a web address in it that is past the budget was already
// replaced by the S-26 check, so the one ordinary text this refuses is an answer with no address at all past about
// 75,000 characters. After it the chat grants no new typed link (FEATURE_MAP.md, S-29 gaps).
//
// On a send the BrandAgent reads each event's stored text and compares (`linksWrittenIn`): no parse, no budget.
import { decodeNamedCharacterReference } from 'decode-named-character-reference'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import { parseBudget, parseCost, type ParseBudget } from './answer-links.ts'
import { keepBareGreaterThan } from './markdown-quote.ts'
import { typedLinkKey } from './protocol/typed-links.ts'
import { containerDepth, TYPED_MAX_DEPTH } from './typed-links-text.ts'

/** The most choices (raw HTML, each image host, an image with no alt) one run of characters may hold: 64 ways to draw it. */
export const GROUPS_MAX = 6
/** The most characters the other ways to draw a string's runs may take (`variants`): choices, and shown addresses. */
const VARIANTS_MAX = 131_072
/** Past this an event is undrawable: its row must stay well inside a Durable Object's 2 MB row limit. Shared by its strings. */
export const DRAWN_MAX = 600_000
/** What Markdown can start a construct with that changes the characters drawn; a string with none is never parsed. */
const NEEDS_DRAWING = /[[<&\\`]/
/** A written web address (`://`, `www.`): the renderer reads one as a link whose label is the address. */
const ADDRESS = /:\/\/|www\./i
/**
 * A character the renderer percent-encodes in a link's destination (`shownHref`). A bare address holding one is shown
 * a second time, encoded, when the renderer blocks it in a checked answer, so a string with both is parsed.
 */
const ENCODED = /[^\t\n\r\x20-\x7e]|["^{|}\]>]|%(?![0-9a-z]{2})/i
/** Emphasis and strikethrough marks: the only characters Markdown takes out of a run of a string with no `NEEDS_DRAWING`. */
const MARKS = /[*_~]/g
const unmarked = (s: string) => s.replace(MARKS, '')
/** Characters with no width (a zero-width space, a soft hyphen, a direction mark): never part of what a person reads. */
const UNSEEN = /\p{Cf}/gu
/** A text as compared: lower case, without characters a person can't see. */
const norm = (s: string) => s.toLowerCase().replace(UNSEEN, '')
/** Letters and digits only (of a `norm` text): the last-resort comparison, blind to anything between characters. */
const squash = (s: string) => s.replace(/[^a-z0-9]+/g, '')

/** A parsed node (mdast), read by shape. */
interface Node {
  type: string
  value?: string
  alt?: string | null
  url?: string
  title?: string | null
  identifier?: string
  children?: Node[]
}
/**
 * A stretch of drawn text. With a `group`, the renderer draws it or leaves it out, the same way for the whole group.
 * `shown`: a link's address in brackets, which the renderer draws after the link, a space before it, when it blocks the
 * link in a checked answer; link by link, so each is in or out on its own.
 */
interface Piece { text: string; group?: string; shown?: true }
/** A string that can't be drawn. `code` is why: a fixed word, never text of the string, so it can be logged. */
class Undrawable extends Error {
  readonly code: 'choices' | 'variants'
  constructor(code: 'choices' | 'variants') {
    super(code)
    this.code = code
  }
}

/** Nodes the renderer draws as a block: a line of their own. */
const BLOCK = new Set(['paragraph', 'heading', 'blockquote', 'list', 'listItem', 'table', 'tableRow', 'thematicBreak'])
/** Nodes whose `html` child is a block of its own (renderer plugins.ts `remarkHtmlAsText`). */
const FLOW = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition'])
const ORIGIN = 'https://app.invalid'

/** The choice an image belongs to: the renderer loads it or draws its alt by its host (policy.ts `chatUrl`). */
function imageGroup(url: string | undefined): string {
  try {
    const u = new URL(url ?? '', ORIGIN)
    return `img:${u.protocol}//${u.host}`
  } catch (e) {
    if (e instanceof TypeError) return 'img:?'
    throw e
  }
}

/** The ASCII characters `normalizeUri` keeps as written (its `[!#$&-;=?-Z_a-z~]`, each range spelled out). */
const KEPT_IN_HREF = /[!#$&'()*+,\-./0-9:;=?@A-Z_a-z~]/
/**
 * A link's destination as the renderer holds it (`href`: mdast-util-to-hast runs micromark-util-sanitize-uri's
 * `normalizeUri` over it, rewritten here): a percent sign before two letters or digits is kept, any other character
 * outside `KEPT_IN_HREF` is percent-encoded. The differential test compares it with what the renderer draws.
 */
function shownHref(url: string): string {
  let out = ''
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i)
    const ch = url[i]!
    if (c === 37 && /^[0-9a-z]{2}$/i.test(url.slice(i + 1, i + 3))) { out += url.slice(i, i + 3); i += 2 }
    else if (c < 128) out += KEPT_IN_HREF.test(ch) ? ch : encodeURIComponent(ch)
    else if (c >= 0xd800 && c <= 0xdfff) {
      const next = url.charCodeAt(i + 1)
      if (c < 0xdc00 && next >= 0xdc00 && next <= 0xdfff) { out += encodeURIComponent(ch + url[i + 1]!); i++ }
      else out += encodeURIComponent('\ufffd')
    } else out += encodeURIComponent(ch)
  }
  return out
}

/** What the renderer draws of a parsed text, in order, and every destination and title it holds. */
function piecesOf(tree: Node): { pieces: Piece[]; addresses: string[] } {
  // The first definition of a label is the one a reference resolves to (CommonMark; mdast-util-to-hast does the same).
  const definitions = new Map<string, Node>()
  const notes = new Map<string, Node>()
  const collect = (n: Node) => {
    const id = n.identifier ?? ''
    if (n.type === 'definition' && !definitions.has(id)) definitions.set(id, n)
    if (n.type === 'footnoteDefinition' && !notes.has(id)) notes.set(id, n)
    n.children?.forEach(collect)
  }
  collect(tree)
  const pieces: Piece[] = []
  const addresses: string[] = []
  /** Footnotes in the order their first call is drawn: a call's number is its place here, from 1. */
  const order: string[] = []
  const say = (text: string, group?: string) => { if (text !== '') pieces.push(group === undefined ? { text } : { text, group }) }
  const address = (n: Node | undefined) => {
    if (n?.url) addresses.push(n.url)
    if (n?.title) addresses.push(n.title)
  }
  // An image is an `<img>` (no text) or its alt, by its host. With no alt it draws nothing, or its address where the
  // component is reached without one (components.tsx `Image`): a choice of its own, one for the whole text.
  const image = (alt: string | null | undefined, to: Node | undefined) => {
    address(to)
    if (alt) say(alt, imageGroup(to?.url))
    else say(to?.url ?? '', 'src')
  }
  const walk = (n: Node, parent: Node) => {
    switch (n.type) {
      case 'text': case 'inlineCode': say(n.value ?? ''); return
      case 'code': say(`\n${n.value ?? ''}\n`); return
      case 'html':
        if (FLOW.has(parent.type)) say('\n')
        say(n.value ?? '', 'html')
        if (FLOW.has(parent.type)) say('\n')
        return
      case 'break': say('\n'); return
      case 'image': image(n.alt, n); return
      case 'imageReference': image(n.alt, definitions.get(n.identifier ?? '')); return
      case 'definition': address(n); return
      case 'footnoteReference': {
        const id = n.identifier ?? ''
        if (!order.includes(id)) order.push(id)
        say(String(order.indexOf(id) + 1))
        return
      }
      case 'footnoteDefinition': return
      default: {
        const to = n.type === 'link' ? n : n.type === 'linkReference' ? definitions.get(n.identifier ?? '') : undefined
        address(to)
        if (n.children === undefined) say(n.value ?? '')
        else for (const c of n.children) walk(c, n)
        // After a web link, its address in brackets when the renderer blocks it in a checked answer. Written for every
        // one: the renderer leaves it out for a label that reads as the address, or an address with a user name.
        const href = to?.url ? shownHref(to.url) : ''
        if (/^https?:\/\//i.test(href)) pieces.push({ text: `(${href})`, shown: true })
        if (n.type === 'tableCell') say('\t')
        if (BLOCK.has(n.type)) say('\n')
      }
    }
  }
  walk(tree, tree)
  // The footnotes, after the text, in the order of their numbers (a call inside one numbers the next); then any that
  // no call names (the renderer leaves those out: written all the same).
  const drawn = new Set<string>()
  for (;;) {
    const id = order.find(i => !drawn.has(i)) ?? [...notes.keys()].find(i => !drawn.has(i))
    if (id === undefined) break
    drawn.add(id)
    const note = notes.get(id)
    if (note === undefined) continue
    say('\n')
    for (const c of note.children ?? []) walk(c, note)
  }
  return { pieces, addresses }
}

/**
 * The other ways the renderer may draw each run of characters (no space in it) that holds a choice: one line per way,
 * but the one with everything drawn and no link's address shown (the text itself holds that). For each `shown` address
 * of a run, one more line per way: the address and what follows it in the run. The renderer puts a space before a shown
 * address, so a run it draws starts at the run's start or at a shown address, and ends at the next shown one or at the
 * run's end: each is the start of one of these lines. Throws `Undrawable` past `GROUPS_MAX` choices in a run, or when
 * the lines outgrow `room` characters (a long run with several choices, or many links).
 */
function variants(pieces: readonly Piece[], room: number): string[] {
  const out: string[] = []
  let run: Piece[] = []
  let left = room
  const add = (line: string) => {
    if (line === '') return
    left -= line.length + 1
    if (left < 0) throw new Undrawable('variants')
    out.push(line)
  }
  const flush = () => {
    const groups = [...new Set(run.flatMap(p => (p.group === undefined ? [] : [p.group])))]
    if (groups.length > GROUPS_MAX) throw new Undrawable('choices')
    const shown = run.flatMap((p, i) => (p.shown ? [i] : []))
    const all = (1 << groups.length) - 1
    for (let mask = 0; (groups.length > 0 || shown.length > 0) && mask <= all; mask++) {
      const drawn = (p: Piece) => !p.shown && (p.group === undefined || (mask & (1 << groups.indexOf(p.group))) !== 0)
      if (mask < all) add(run.filter(drawn).map(p => p.text).join(''))
      for (const i of shown) add(run[i]!.text + run.slice(i + 1).filter(drawn).map(p => p.text).join(''))
    }
    run = []
  }
  for (const p of pieces) {
    if (p.group !== undefined || p.shown) { run.push(p); continue }
    // A space ends the run. A piece with a choice is kept whole, spaces and all: it is in or out as one.
    p.text.split(/\s+/).forEach((part, i) => {
      if (i > 0) flush()
      if (part !== '') run.push({ text: part })
    })
  }
  flush()
  return out
}

/**
 * What the chat draws of `text`, a string an agent wrote: every run of characters the renderer can show for it is in
 * one line of the result (see the head of this file). `''` for a string that needs no drawing (no `NEEDS_DRAWING`
 * character). Null when it can't be drawn within `budget`.
 */
export function drawnText(text: string, budget: ParseBudget = parseBudget()): string | null {
  return draw(text, budget).drawn
}

/**
 * `text` as the renderer parses it (its one rewrite: a `>` that starts no quote gets a backslash, and inside indented
 * code that backslash is drawn), or null when it needs no drawing.
 */
function toDraw(text: string): string | null {
  const kept = text.includes('>') ? keepBareGreaterThan(text) : text
  return NEEDS_DRAWING.test(kept) || (ADDRESS.test(kept) && ENCODED.test(kept)) ? kept : null
}

/**
 * A string's drawn text; `plain` when it needs no drawing (then `''`); null with `why` when it can't be drawn. `room`:
 * the characters its other ways to draw (`variants`) may take, when the event has less left than a string's own share.
 */
function draw(text: string, budget: ParseBudget, room = VARIANTS_MAX): { drawn: string | null; plain?: true; why?: string } {
  const kept = toDraw(text)
  if (kept === null) return { drawn: '', plain: true }
  const cost = parseCost(kept)
  if (cost > budget.left) return { drawn: null, why: 'budget' }
  if (containerDepth(kept) > TYPED_MAX_DEPTH) return { drawn: null, why: 'depth' }
  budget.left -= cost
  try {
    const { pieces, addresses } = piecesOf(fromMarkdown(kept, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) as unknown as Node)
    const lines = [pieces.filter(p => !p.shown).map(p => p.text).join(''), ...variants(pieces, Math.min(VARIANTS_MAX, room)), ...addresses]
    return { drawn: lines.join('\n') }
  } catch (e) {
    // The parser out of stack on a shape the bounds missed, a run with too many choices, or (never seen) an error of
    // the parser's own: the string isn't drawn, and the caller fails closed.
    if (e instanceof Undrawable) return { drawn: null, why: e.code }
    if (e instanceof RangeError) return { drawn: null, why: 'stack' }
    if (e instanceof Error) return { drawn: null, why: `parser ${e.name}` }
    throw e
  }
}

/** Any http(s) or `www.` address written out, up to a space, an angle bracket, a quote, a backtick or a backslash. */
const WRITTEN = /(?:https?:\/\/|www\.)[^\s<>"'`\\]+/gi
/** What may close a written address without being part of it. */
const TAIL = new Set([...'.,;:!?*~)]}\'"'])
/** A written address without what closes it, in one pass from the end (a `+$` regex was quadratic on a long run). */
const withoutTail = (run: string) => {
  let end = run.length
  while (end > 0 && TAIL.has(run[end - 1]!)) end--
  return run.slice(0, end)
}

const REFERENCE = /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]{1,31}));/gi
const codePoint = (n: number) => (n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '')
/**
 * `view` with its character references decoded. The renderer decodes them everywhere but inside a bare address it
 * reads as one literal link (`https://evil.example.com/?d=SE&#67;RET` is drawn as written); a surface that decodes
 * those too draws the address whole, so that reading is kept beside the drawn one.
 */
const dereferenced = (view: string) => view.replace(REFERENCE, (m, d: string | undefined, x: string | undefined, name: string | undefined) =>
  d !== undefined ? codePoint(Number(d)) : x !== undefined ? codePoint(parseInt(x, 16)) : decodeNamedCharacterReference(name!) || m)

/** What an event holds beyond its strings as written, for `linksWrittenIn`; `undrawable` when one couldn't be drawn. */
export interface DrawnEvent { drawn: string; undrawable: boolean }
/** A drawn event as made: `why` it is undrawable (the budget, the depth, the parser's stack, too many choices, its row's size), for the log. */
export type DrawnNow = DrawnEvent & { why?: string }

/**
 * The drawn text of an event's strings (the ones an agent wrote: `agentStrings`), made once, when the event is stored:
 * each string's `drawnText` (and that with its character references decoded, where it differs), and the key of every
 * address written out in full in either, in the string as written or without `MARKS` (as written, and without its
 * closing punctuation; `www.` read as https). Compared as `norm` writes it. Past `DRAWN_MAX` characters: undrawable.
 * One `budget` (a fresh `PARSE_BUDGET`) covers the event, and so does `DRAWN_MAX`: the strings share it, each is drawn
 * into what the ones before it left, and drawing stops at the string that passes it (an event of a thousand short
 * strings, each with many ways to draw it, would otherwise build hundreds of megabytes before the size is checked).
 * Nothing is logged here: the caller logs `why`.
 */
export function drawEvent(strings: readonly string[], budget: ParseBudget = parseBudget()): DrawnNow {
  const lines: string[] = []
  const keys = new Set<string>()
  const failed = new Set<string>()
  const tooLong = (): DrawnNow => ({ drawn: '', undrawable: true, why: [...failed, 'size'].join(',') })
  let size = 0
  for (const text of strings) {
    const views = [text]
    const room = DRAWN_MAX - size
    const d = draw(text, budget, room)
    if (d.drawn === null) {
      // Out of the event's room, not the string's own: the event is too long, and nothing more is drawn.
      if (d.why === 'variants' && room < VARIANTS_MAX) return tooLong()
      failed.add(d.why ?? '')
      continue
    }
    if (d.plain) {
      if (unmarked(text) !== text) views.push(unmarked(text))
    } else {
      views.push(d.drawn)
      // References the renderer left as written (inside a literal link, or code).
      if (d.drawn.includes('&') && dereferenced(d.drawn) !== d.drawn) views.push(dereferenced(d.drawn))
      for (const view of views.slice(1)) {
        size += view.length + 1
        lines.push(view)
      }
      if (size > DRAWN_MAX) return tooLong()
    }
    for (const view of views) {
      for (const m of view.matchAll(WRITTEN)) {
        const run = /^www\./i.test(m[0]) ? `https://${m[0]}` : m[0]
        for (const v of [run, withoutTail(run)]) {
          const k = typedLinkKey(v)
          if (k !== null) keys.add(k)
        }
      }
    }
  }
  const drawn = norm([...lines, ...keys].join('\n'))
  if (drawn.length > DRAWN_MAX) return tooLong()
  return failed.size === 0 ? { drawn, undrawable: false } : { drawn, undrawable: true, why: [...failed].join(',') }
}

/** The most an event's row may hold, as UTF-8 bytes of its JSON and its drawn text: under the store's 2 MB a row. */
export const ROW_MAX = 1_900_000
const utf8 = new TextEncoder()

/**
 * A drawn event as its row can hold it: when the event's `json` and the drawn text together pass `ROW_MAX` bytes, the
 * text isn't kept and the event is undrawable (`why: 'row'`), so storing it never fails for its size.
 */
export function fitRow(json: string, d: DrawnNow): DrawnNow {
  // A UTF-16 unit is at most 3 bytes of UTF-8, so most rows are measured by their length alone.
  if ((json.length + d.drawn.length) * 3 <= ROW_MAX) return d
  if (utf8.encode(json).length + utf8.encode(d.drawn).length <= ROW_MAX) return d
  return { drawn: '', undrawable: true, why: d.why === undefined ? 'row' : `${d.why},row` }
}

/** `decodeURI`, or the text as it is when it holds a percent sequence that isn't UTF-8 (then nothing decodes to it). */
function decoded(s: string): string {
  try {
    return decodeURI(s)
  } catch (e) {
    if (e instanceof URIError) return s
    throw e
  }
}

const HOST_CHAR = /[a-z0-9.-]/
/**
 * Whether `seen` (a `norm` text) holds the link's host, and its path and query unless it's a bare origin (each as keyed,
 * as `decodeURI` writes it, and without `MARKS`), starting after no host character.
 */
function held(u: URL, origin: boolean, seen: string): boolean {
  const forms = origin ? [u.host] : [u.host + u.pathname + u.search, ...(u.pathname === '/' ? [u.host + u.search] : [])]
  const needles = new Set(forms.flatMap(f => [f, decoded(f)]).flatMap(f => [f, unmarked(f)]).map(norm))
  for (const needle of needles) {
    for (let at = seen.indexOf(needle); at >= 0; at = seen.indexOf(needle, at + 1)) {
      if (at > 0 && HOST_CHAR.test(seen[at - 1]!)) continue
      // A bare origin must end where its host does (`example.com` is not `example.com.evil`); a path or query may run on.
      const next = seen.slice(at + needle.length, at + needle.length + 2)
      if (origin && (/^[a-z0-9-]/.test(next) || /^\.[a-z0-9]/.test(next))) continue
      return true
    }
  }
  return false
}

/** Everything compared for one event: its strings as written (joined by line breaks), without `MARKS`, and as drawn. */
export function seenText(text: string, drawn: string): string {
  const raw = norm(text)
  const bare = unmarked(raw)
  return `${raw}\n${bare === raw ? '' : `${bare}\n`}${drawn}`
}

/**
 * The links in `typed` that an agent wrote in `text` (an event's strings, joined by line breaks), given its stored
 * drawn text (`drawEvent`; drawn here when left out). A link counts as written when
 * - its host and, unless it's a bare origin, its path and query (as keyed and as `decodeURI` writes them) appear in the
 *   text as written, without `MARKS` or as drawn, any case, after no host character: a link written whole, one without a
 *   scheme, a longer one the person copied the start of, one the chat draws whole from pieces of Markdown, and (by the
 *   keys `drawEvent` adds) one the URL parser rewrites to it;
 * - it isn't a bare origin and its letters and digits run, in order, through the letters and digits of those texts
 *   (anything between them ignored). This over-blocks a rare paste of an unrelated page that happens to match; the
 *   person can still send a link no agent wrote;
 * - the event is undrawable: every link counts.
 */
export function linksWrittenIn(typed: readonly string[], text: string, stored: DrawnEvent = drawEvent([text])): string[] {
  if (typed.length === 0) return []
  if (stored.undrawable) return [...typed]
  const seen = seenText(text, stored.drawn)
  let squashed: string | undefined
  return typed.filter(link => {
    const u = new URL(link)
    const origin = u.pathname === '/' && u.search === ''
    if (held(u, origin, seen)) return true
    if (origin) return false
    squashed ??= squash(seen)
    const parts = norm(u.host + u.pathname + u.search)
    return squashed.includes(squash(parts)) || squashed.includes(squash(decoded(parts)))
  })
}

/** Every string in a JSON value, in order (an event as stored: what the chat shows of it). */
export function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(stringsIn)
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(stringsIn)
  return []
}

/**
 * The strings of a stored chat event that an agent wrote: all of them, but in a person's own message (`own`: their
 * turn's `turn.queued`) only the quote they replied to; its text is theirs.
 */
export function agentStrings(event: unknown, own: boolean): string[] {
  if (!own) return stringsIn(event)
  const quote = (event as { quote?: unknown }).quote
  return typeof quote === 'string' ? [quote] : []
}
