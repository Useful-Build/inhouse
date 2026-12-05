// The links a person typed in a message (S-29; the rule every side shares is shared/protocol/typed-links.ts), and the
// links an agent wrote in a chat, which a person's paste never turns into a typed link.
//
// Rounds 1 to 4 of #919 read "the person's own text" with line rules (a quote line, a fence, indented code, inline code
// per line), and each round found a shape they read differently from Markdown (a quote inside a list item, a code span
// across lines, a fence after a quote, a link running into inline code). Since P1a the text is parsed once by the chat's
// own Markdown parser (mdast-util-from-markdown with micromark's GFM, as shared/answer-links.ts runs it) and the parser
// only says where the text is NOT the person's own: every quote, code block, code span and raw HTML node, and each HTML
// `<blockquote>`, `<pre>`, `<code>`, `<q>`, `<textarea>`, `<script>` or `<style>` element up to its closing tag (`maskedSpans`).
// The candidates are found in the original text, at their original offsets, by one scan (`LINK_IN_TEXT`), and a
// candidate whose whole match touches a masked span is never a typed link: a link running into a code span is refused,
// not cut at it.
//
// Two bounds keep it linear: the angle-bracket alternative reads at most 2,100 characters to its `>` (#919 round 4: an
// unbounded one was quadratic), and the parser runs only when a candidate could qualify and `parseCost` (the answer
// check's bound on the parser's time) fits `TYPED_PARSE_BUDGET` and no line nests quotes or lists past `TYPED_MAX_DEPTH`.
// Past either, no link in the message counts (fail closed, logged): a person's link sits in a short message, not after a
// pasted log of tens of thousands of characters.
import { decodeNamedCharacterReference } from 'decode-named-character-reference'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import { PARSE_BUDGET, parseCost, type ParseBudget } from './answer-links.ts'
import { TYPED_LINKS_MAX, typedLinkKey } from './protocol/typed-links.ts'

/**
 * The most parser time one send may take, in `parseCost` units (about 4 ns each on a developer laptop): an eighth of
 * the answer check's per-batch `PARSE_BUDGET`, under half a second there at worst (ordinary text parses far faster than
 * the bound: about 10,000 characters of prose fit, in a few milliseconds). Every parse one send makes shares one budget
 * (`TypedBudget`): the message, and the chat's earlier messages the BrandAgent hasn't cached yet.
 */
export const TYPED_PARSE_BUDGET = PARSE_BUDGET / 8
/** A parse budget shared by the texts of one send, and how many texts it had to skip (their links don't count). */
export interface TypedBudget extends ParseBudget { skipped: number }
export const typedBudget = (): TypedBudget => ({ left: TYPED_PARSE_BUDGET, skipped: 0 })
/** The most person turns whose typed links the BrandAgent keeps parsed in memory before it starts over. */
export const TYPED_CACHE_MAX = 2000
/**
 * The deepest nesting of quotes and list items one line may open. `parseCost` doesn't bound nesting: 2,000 list
 * markers on one line cost a fifteenth of the budget but take the parser seconds, and 2,700 overflow its stack.
 */
export const TYPED_MAX_DEPTH = 100
/** The furthest an angle-bracket destination is read for its `>`: twice the longest typed link, and some. */
const ANGLE_MAX = 2100

/**
 * An http(s) link in running text, one candidate per match:
 * - an angle-bracket destination (`<https://…>`, an explicit delimiter): from the `<` to the first `>` after it (within
 *   `ANGLE_MAX`), across a second `<` or a line break (groups 1 and 2: the space after `<`, the destination). It's kept
 *   exactly when nothing but the link is between the brackets; anything else (a space after `<` or inside, a
 *   non-breaking space, a second `<`, a line break) refuses it whole, and its contents are never read again as a bare link;
 * - an angle destination with no `>` close enough: refused whole up to the end of its line (no group);
 * - a bare link: up to a space or an angle bracket (group 3), then cut only at a mark it plainly ends at (`bareLink`).
 *   A byte order mark is a space to `\s` but invisible: it stays in the run, so the run is refused as not ASCII rather
 *   than ending the link before it.
 */
const LINK_IN_TEXT = new RegExp(`<(\\s*)(https?:\\/\\/[^>]{0,${ANGLE_MAX}})>|<\\s*https?:\\/\\/[^\\n]*|\\b(https?:\\/\\/(?:[^\\s<>]|\\uFEFF)+)`, 'giu')
/**
 * Marks a bare link may end at: ASCII and curly quotes, guillemets, a backtick, an ellipsis, a dash and CJK punctuation
 * and brackets. A link that runs on past one (`Rubik’s_Cube`, `docs”/secret`) is refused, never cut there.
 */
const MARKS = new Set([...'"\'`“”‘’«»…—。，、（）「」'])
/** What may follow a mark when the link ends there: sentence and closing punctuation (and anything not ASCII, such as CJK text). */
const AFTER_MARK = new Set([...'.,;:!?)]}*~'])
/** Punctuation that ends a sentence (or Markdown emphasis) rather than the link. */
const TRAILING = /[.,;:!?*~]$/
const PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

/**
 * A matched link without the sentence's punctuation after it, and without a closing bracket it never opened. Linear:
 * the brackets are counted once and a dropped closing bracket leaves the count (`')'.repeat(100_000)` was quadratic).
 */
export function trimTail(link: string): string {
  const n: Record<string, number> = {}
  for (const c of link) if ('()[]{}'.includes(c)) n[c] = (n[c] ?? 0) + 1
  let end = link.length
  for (;;) {
    const last = link[end - 1]!
    if (TRAILING.test(last)) end--
    else if (last in PAIRS && (n[PAIRS[last]!] ?? 0) < (n[last] ?? 0)) { n[last]!--; end-- }
    else return link.slice(0, end)
  }
}

/**
 * A bare candidate as the link it is, or null. With no mark in it, the whole run (trimmed). With one, the link ends at the
 * first mark only when everything after it in the run is another mark, sentence or closing punctuation, or not ASCII
 * (`“https://x.com/a”.`, `请看https://x.com/a，谢谢`); a printable ASCII character of any other kind after it means the
 * link runs on, and it's refused whole rather than cut to a shorter URL the person never typed.
 */
function bareLink(run: string): string | null {
  // A backslash is a slash to the URL parser and an escape to Markdown: the person never sees the URL it makes.
  if (run.includes('\\')) return null
  const chars = [...run]
  const at = chars.findIndex((c) => MARKS.has(c))
  if (at < 0) return trimTail(run)
  for (const c of chars.slice(at + 1)) {
    const ascii = c >= '\x21' && c <= '\x7e'
    if (ascii && !MARKS.has(c) && !AFTER_MARK.has(c)) return null
  }
  return trimTail(chars.slice(0, at).join(''))
}

/** A half-open span of the original text: `[start, end)`. */
export type Span = readonly [start: number, end: number]
/** A candidate as found: where its whole match is, and the link as written in it (null: refused whole). */
interface Found { span: Span; written: string | null }

function candidates(text: string): Found[] {
  const out: Found[] = []
  for (const m of text.matchAll(LINK_IN_TEXT)) {
    // An angle destination counts only with nothing but the link between its brackets; a bare run only as `bareLink` reads it.
    const written = m[2] !== undefined ? (m[1] === '' && !/[\s<]/u.test(m[2]) ? m[2] : null) : m[3] !== undefined ? bareLink(m[3]) : null
    out.push({ span: [m.index, m.index + m[0].length], written })
  }
  return out
}

/** A node of the parser's tree (mdast), read by shape. */
interface TreeNode {
  type: string
  position?: { start: { offset?: number }; end: { offset?: number } }
  children?: TreeNode[]
}
/** The nodes whose text is never the person's own: pasted, quoted or shown as code. */
const MASKED_NODES = new Set(['blockquote', 'code', 'inlineCode', 'html'])
/** HTML elements that hold quoted or code text, masked from their opening tag to their closing one. */
const HTML_TAG = /<(\/?)(blockquote|pre|code|q|textarea|script|style)(?=[\s/>])[^>]*>/gi

/**
 * Where `text` is not the person's own writing, as the Markdown parser reads it: each quote (with its lazy continuation
 * lines), fenced or indented code block, code span (across lines too) and raw HTML node, and each HTML element listed in
 * `HTML_TAG` from its opening tag to its matching closing tag (or the end of the text), merged into sorted disjoint
 * spans. Null when the parser gave a masked node no offsets (never expected): the caller then trusts no link.
 */
export function maskedSpans(text: string): Span[] | null {
  // micromark drops a byte order mark that starts the text and counts every offset from after it.
  const shift = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const tree = fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) as unknown as TreeNode
  const spans: [number, number][] = []
  const html: Span[] = []
  const walk = (node: TreeNode): boolean => {
    if (MASKED_NODES.has(node.type)) {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start === undefined || end === undefined) return false
      spans.push([start + shift, end + shift])
      if (node.type === 'html') html.push([start + shift, end + shift])
      return true
    }
    return (node.children ?? []).every(walk)
  }
  if (!walk(tree)) return null
  // HTML elements: the tags are read where the parser found raw HTML (never inside code), in the text as written.
  const open = new Map<string, number[]>()
  for (const [from, to] of html) {
    for (const m of text.slice(from, to).matchAll(HTML_TAG)) {
      const name = m[2]!.toLowerCase()
      const at = from + m.index
      const stack = open.get(name) ?? []
      if (m[1] === '') stack.push(at)
      else if (stack.length > 0) {
        const start = stack.pop()!
        if (stack.length === 0) spans.push([start, at + m[0].length])
      }
      open.set(name, stack)
    }
  }
  for (const stack of open.values()) if (stack.length > 0) spans.push([stack[0]!, text.length])
  spans.sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const s of spans) {
    const last = merged.at(-1)
    if (last !== undefined && s[0] <= last[1]) last[1] = Math.max(last[1], s[1])
    else merged.push([s[0], s[1]])
  }
  return merged
}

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

/** A typed link where the person wrote it: the whole candidate's span in the original text, and its `typedLinkKey`. */
export interface TypedLinkSpan { span: Span; link: string }

/**
 * Every typed link in `text` with its place, in order, each once, at most `TYPED_LINKS_MAX`: a candidate that qualifies
 * as written (`typedLinkKey`) and whose whole match touches no masked span (`maskedSpans`).
 */
export function typedLinkSpans(text: string, budget: TypedBudget = typedBudget()): TypedLinkSpan[] {
  const found = candidates(text).flatMap(f => {
    const link = f.written === null ? null : typedLinkKey(f.written)
    return link === null ? [] : [{ span: f.span, link }]
  })
  if (found.length === 0) return []
  const cost = parseCost(text)
  const depth = containerDepth(text)
  if (cost > budget.left || depth > TYPED_MAX_DEPTH) {
    console.log({ event: 'typed_links_over_budget', chars: text.length, cost, left: budget.left, depth })
    budget.skipped++
    return []
  }
  budget.left -= cost
  let masks: Span[] | null
  try {
    masks = maskedSpans(text)
  } catch (e) {
    // The parser's own recursion on a shape the bounds above missed: no link in this message is trusted.
    if (!(e instanceof RangeError)) throw e
    console.error({ event: 'typed_links_parser_overflow', chars: text.length })
    budget.skipped++
    return []
  }
  if (masks === null) {
    console.error({ event: 'typed_links_mask_unplaced', chars: text.length })
    budget.skipped++
    return []
  }
  const out: TypedLinkSpan[] = []
  let k = 0
  for (const f of found) {
    // Masks are sorted and disjoint, and candidates come in order: skip the masks that end before this candidate starts.
    while (k < masks.length && masks[k]![1] <= f.span[0]) k++
    const touches = k < masks.length && masks[k]![0] < f.span[1]
    if (touches || out.some(o => o.link === f.link)) continue
    out.push(f)
    if (out.length === TYPED_LINKS_MAX) break
  }
  return out
}

/**
 * The links a person typed in a message, as `typedLinkKey` writes them: in order, each once, at most `TYPED_LINKS_MAX`;
 * never one in a quote, code or quoting HTML (`maskedSpans`), and never part of an angle-bracket destination that was refused.
 */
export const typedLinksOf = (text: string, budget?: TypedBudget): string[] => typedLinkSpans(text, budget).map(s => s.link)

/** Any http(s) or `www.` address an agent wrote, up to a space, an angle bracket, a quote, a backtick or a backslash. */
const WRITTEN = /(?:https?:\/\/|www\.)[^\s<>"'`\\]+/gi
/** What may close a written address without being part of it. */
const TAIL = new Set([...'.,;:!?*~)]}\'"'])
/** A written address without what closes it, in one pass from the end (a `+$` regex was quadratic on a long run). */
const withoutTail = (run: string) => {
  let end = run.length
  while (end > 0 && TAIL.has(run[end - 1]!)) end--
  return run.slice(0, end)
}
const ENTITY = /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]{1,31}));/gi
const codePoint = (n: number) => (n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '')
/** Emphasis and code marks: the chat shows the text between them without them. */
const MARKUP = /[*_~`]/g

/**
 * Markdown text roughly as the chat shows it, for finding what a person could copy out of it, by a few linear
 * rewrites: character references decoded, a backslash escape dropped (another backslash read as the slash the URL
 * parser makes of it) and emphasis and code marks dropped. Raw HTML (a comment too) is shown as text, so it stays.
 * Links and images are `renderedView`'s.
 */
export function shownText(text: string): string {
  return text
    .replace(ENTITY, (m, d: string | undefined, x: string | undefined, name: string | undefined) =>
      d !== undefined ? codePoint(Number(d)) : x !== undefined ? codePoint(parseInt(x, 16)) : decodeNamedCharacterReference(name!) || m)
    .replace(/\\(?=[!-/:-@[-`{-~])/g, '')
    .replace(/\\/g, '/')
    .replace(MARKUP, '')
}

/** A parsed node as the chat shows it: its own text (a text, code or raw HTML), an image's alt, or its children's. */
type Shown = TreeNode & { value?: string; alt?: string | null }
/** Nodes whose children are blocks: one line each. */
const BLOCKS = new Set(['root', 'blockquote', 'list', 'listItem', 'table', 'tableRow', 'footnoteDefinition'])
const rendered = (n: Shown): string =>
  n.value ?? n.alt ?? (n.children ?? []).map(c => rendered(c as Shown)).join(BLOCKS.has(n.type) ? '\n' : '')
/** Markup that hides part of what it shows: a link's or image's destination, or a reference link and its definition. */
const LINK_MARKUP = /\]\(|\]\[|\]:/

/**
 * What the chat shows of `text` once its links and images are drawn (#934 review round 2): a link as its label, an
 * image as its alt, a reference link as its label and its definition as nothing, from the parser itself (no regex can
 * read a label split across links). Undefined when the text holds no link markup (`](`, `][`, `]:`): the other views
 * already show it. Null when it can't be drawn within `budget` (the parse cost, the nesting bound or the parser's own
 * stack): the caller then counts every link as written (fail closed, logged).
 */
export function renderedView(text: string, budget: TypedBudget): string | null | undefined {
  if (!LINK_MARKUP.test(text)) return undefined
  const cost = parseCost(text)
  if (cost > budget.left || containerDepth(text) > TYPED_MAX_DEPTH) {
    console.log({ event: 'typed_links_render_over_budget', chars: text.length, cost, left: budget.left })
    budget.skipped++
    return null
  }
  budget.left -= cost
  try {
    return rendered(fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) as unknown as Shown)
  } catch (e) {
    if (!(e instanceof RangeError)) throw e
    console.error({ event: 'typed_links_render_overflow', chars: text.length })
    budget.skipped++
    return null
  }
}

/** Letters and digits only, lower case: the last-resort comparison, blind to any markup between characters. */
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
/** `decodeURI`, or the text as it is when it holds a percent sequence that isn't UTF-8 (then nothing decodes to it). */
function decoded(s: string): string {
  try {
    return decodeURI(s)
  } catch (e) {
    if (e instanceof URIError) return s
    throw e
  }
}

/**
 * The links in `typed` that `text` holds (#919 round 1): an agent (steered by a page it read) can write an address that
 * carries data (`?d=<base64>`) and ask the person to paste it, so the BrandAgent never grants a link an agent wrote
 * first. The person copies what the chat shows, not the Markdown, so a link counts as written when
 * - it keys the same as an address in the text or in its shown form (`shownText`: `typedLinkKey`, as written or
 *   without its closing punctuation; `www.` read as https);
 * - its host and, unless it's a bare origin, its path and query (as keyed and as `decodeURI` writes them), appear in
 *   the text or its shown form, any case, after no host character (a link without a scheme, a longer one the person
 *   copied the start of, one split by emphasis or an entity);
 * - it isn't a bare origin and its letters and digits run, in order, through the text's or the shown form's letters
 *   and digits (anything between them ignored). This over-blocks a rare paste of an unrelated page that happens to
 *   match; the person can still send a link no agent wrote.
 * Each check reads a third view too when the text holds link markup: `drawn`, the text with its links and images drawn
 * (`renderedView`; the BrandAgent passes it cached, under the send's budget, and `{ drawn: undefined }` for text with no
 * link markup). Null there counts every link as written.
 */
export function linksWrittenIn(typed: readonly string[], text: string, view: { drawn: string | null | undefined } = { drawn: renderedView(text, typedBudget()) }): string[] {
  if (typed.length === 0) return []
  const { drawn } = view
  if (drawn === null) return [...typed]
  const shown = shownText(text)
  const keys = new Set<string>()
  const views = drawn === undefined ? [text, shown] : [text, shown, drawn]
  for (const view of views) {
    for (const m of view.matchAll(WRITTEN)) {
      const run = /^www\./i.test(m[0]) ? `https://${m[0]}` : m[0]
      for (const v of [run, withoutTail(run)]) {
        const k = typedLinkKey(v)
        if (k !== null) keys.add(k)
      }
    }
  }
  const raw = text.toLowerCase()
  const lowShown = shown.toLowerCase()
  const lowDrawn = drawn?.toLowerCase()
  const squashed = views.map(squash)
  return typed.filter(link => {
    if (keys.has(link) || writtenIn(link, raw, false) || writtenIn(link, lowShown, true)) return true
    if (lowDrawn !== undefined && (writtenIn(link, lowDrawn, false) || writtenIn(link, lowDrawn, true))) return true
    const u = new URL(link)
    if (u.pathname === '/' && u.search === '') return false
    const parts = u.host + u.pathname + u.search
    return [squash(parts), squash(decoded(parts))].some(p => squashed.some(t => t.includes(p)))
  })
}

/** Every string in a JSON value, in order (an event as stored: what the chat shows of it). */
export function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(stringsIn)
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(stringsIn)
  return []
}

const HOST_CHAR = /[a-z0-9.-]/
/**
 * Whether `text` (lower case) holds the link's host, and its path and query unless it's a bare origin (each as keyed
 * and as `decodeURI` writes it; without emphasis and code marks when `text` is a shown form), starting after no host
 * character.
 */
function writtenIn(link: string, text: string, shown: boolean): boolean {
  const u = new URL(link)
  const origin = u.pathname === '/' && u.search === ''
  const forms = origin ? [u.host] : [u.host + u.pathname + u.search, ...(u.pathname === '/' ? [u.host + u.search] : [])]
  const needles = new Set(forms.flatMap(f => [f, decoded(f)]).map(f => (shown ? f.replace(MARKUP, '') : f).toLowerCase()))
  for (const needle of needles) {
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
      if (at > 0 && HOST_CHAR.test(text[at - 1]!)) continue
      // A bare origin must end where its host does (`example.com` is not `example.com.evil`); a path or query may run on.
      const next = text.slice(at + needle.length, at + needle.length + 2)
      if (origin && (/^[a-z0-9-]/.test(next) || /^\.[a-z0-9]/.test(next))) continue
      return true
    }
  }
  return false
}
