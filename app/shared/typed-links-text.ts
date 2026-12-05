// The links a person typed in a message (S-29; the rule every side shares is shared/protocol/typed-links.ts). The links
// an agent wrote in a chat, which a person's paste never turns into a typed link, are shared/typed-links-drawn.ts.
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
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import { PARSE_BUDGET, parseCost, type ParseBudget } from './answer-links.ts'
import { TYPED_LINKS_MAX, typedLinkKey } from './protocol/typed-links.ts'

/**
 * The most parser time one send may take, in `parseCost` units (about 4 ns each on a developer laptop): an eighth of
 * the answer check's per-batch `PARSE_BUDGET`, under half a second there at worst (ordinary text parses far faster than
 * the bound: about 10,000 characters of prose fit, in a few milliseconds). Every parse one send makes of a person's
 * text shares one budget (`TypedBudget`): the message, and the chat's earlier messages the BrandAgent hasn't cached yet.
 * What an agent wrote is never parsed on a send (shared/typed-links-drawn.ts).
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
