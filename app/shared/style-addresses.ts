// A diagram's own CSS (a `classDef`, `style` or `linkStyle` line) is drawn by Mermaid inside the frame, so an
// address in it (`background-image:url(/x)`) made the browser try to load it there. The frame's policy stops that load,
// but the figure is meant to be drawn clean, so the frame takes the address out before Mermaid sees the line. Only
// those statements change, from where the statement starts: a label that mentions `url(` elsewhere, on that line or
// another, is drawn as written.
// (A spelling this misses is still stopped by the frame's policy, and tidySvg drops any address from the figure.)
// Known gap: a style statement that follows another statement on the same line with no `;` (`A classDef x ...`,
// `A --> B classDef x ...`, `} classDef x ...`) is not found, since counting every space as a start would rewrite
// labels. The policy and tidySvg still stop the load.

// Mermaid 12.3's directiveRegex. A second word ends the body early, including any following whitespace.
// Otherwise the body can cross lines and runs to the first closer or the end of the source.
const DIRECTIVE = /%%\{\s*\w+(?:\s*:)?\s*(?:\w+|(?:(?!}%%)[^\r\u2028\u2029])*)\s*(?:}%%)?/g

/** A statement that gives Mermaid CSS: `classDef`, `style` or `linkStyle`, read where a statement may start. */
const STYLE_KEYWORD = /(?:classDef|style|linkStyle)\b/y
const STYLE_KEYWORD_ANY_CASE = /(?:classDef|style|linkStyle)\b/iy
/**
 * The diagram types whose lexers ignore case (Mermaid 12.3): only there is `CLASSDEF` or `Style` a statement
 * (elsewhere a label line starting with "Style" was rewritten).
 */
const IGNORES_CASE = /(?:stateDiagram|erDiagram|requirementDiagram|quadrantChart|venn)/i

/**
 * Where the line's first statement that gives Mermaid CSS starts (0, or the `;` before it), or -1: a `classDef`, `style`
 * or `linkStyle` statement, alone or after a `;`, with any spaces or CSS comments before it
 * (a directive or an empty CSS comment right before `classDef` or `style` hid the statement). One pass, so it is
 * linear in the line whatever it holds (a regular expression for it can backtrack without end: CodeQL).
 */
function styleStart(line: string, keyword: RegExp): number {
  let boundary = 0
  let atStart = true
  // Once a closer isn't found from one place it isn't found from any later one: each search is made at most once.
  let noCommentEnd = false
  for (let i = 0; i < line.length;) {
    if (atStart) {
      if (/\s/.test(line[i]!)) { i++; continue }
      if (line.startsWith('/*', i) && !noCommentEnd) {
        const closer = line.indexOf('*/', i + 2)
        if (closer !== -1) { i = closer + 2; continue }
        noCommentEnd = true
      }
      keyword.lastIndex = i
      if (keyword.test(line)) return boundary
      atStart = false
    }
    if (line[i] === ';') { boundary = i; atStart = true }
    i++
  }
  return -1
}
/**
 * Mermaid's own spellings of a decimal character reference: its internal marker `ﬂ°°117¶ß`, and a bare
 * `#117;` in a style, both of which it turns into `&#117;` before the browser reads it.
 */
const MERMAID_REFERENCE = /\uFB02\u00B0\u00B0(\d{1,7})\u00B6\u00DF|(?<!&)#(\d{1,7});/g
/** A character reference, which Mermaid decodes in a style before the browser reads it. */
const REFERENCE = /&#(?:(\d{1,7})|[xX]([0-9a-fA-F]{1,6}));?/g
/** An unclosed CSS comment consumes the rest of the line, so no search retraces it. */
function withoutComments(text: string): string {
  let out = ''
  let from = 0
  for (let at = text.indexOf('/*'); at !== -1; at = text.indexOf('/*', from)) {
    out += text.slice(from, at)
    const end = text.indexOf('*/', at + 2)
    if (end === -1) return out
    from = end + 2
  }
  return out + text.slice(from)
}
/** A CSS escape: a hex code point (and the one space that may end it), or any other character as itself. */
const CSS_ESCAPE = /\\(?:([0-9a-fA-F]{1,6})[ \t\r\n\f]?|([\s\S]))/g
/**
 * The CSS functions that load an address, each letter allowed a `;` or a space after it (`url;(`,
 * `ur;l(`, `URL (` were left as they were, and Mermaid's handling of a style can join them up).
 */
const GAP = '[\\s;]*'
const LOADER = new RegExp(`\\b(?:${['url', 'image-set', 'image', 'src', 'cross-fade', 'element'].map(name => [...name].join(GAP)).join('|')})${GAP}\\(`, 'gi')

const codePoint = (cp: number, otherwise: string) => (cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : otherwise)

/**
 * `line` as the browser reads it once Mermaid has written it: references decoded, Mermaid directives out (Mermaid takes
 * them out of the source wherever they stand), then CSS comments out (the CSS Mermaid writes drops them; one left open
 * runs to the end of the line), then escapes read.
 */
const plainCss = (line: string) => withoutComments(line
  .replace(MERMAID_REFERENCE, (_m, marker: string | undefined, bare: string | undefined) => `&#${marker ?? bare};`)
  .replace(REFERENCE, (m, dec: string | undefined, hex: string | undefined) => codePoint(dec !== undefined ? Number(dec) : parseInt(hex!, 16), m))
  .replace(DIRECTIVE, ''))
  .replace(CSS_ESCAPE, (_m, hex: string | undefined, ch: string | undefined) => (hex !== undefined ? codePoint(parseInt(hex, 16), '�') : ch!))

/**
 * `source` with every address-loading function in its style statements made inert (`url(` becomes `inert-url(`, which
 * the browser drops as an unknown value). A style statement that names one is written, from where it starts, as the
 * browser would read it (character references and CSS escapes decoded, Mermaid directives and CSS comments out) with
 * each such function quieted; what comes before it on the line (a node's label, say) is left as written (a
 * label's `element (` was rewritten). Every other line comes back as it was.
 */
export function quietStyleAddresses(source: string): string {
  const text = source.replace(/\r\n?/g, '\n')
  const keyword = IGNORES_CASE.test(text.replace(DIRECTIVE, '')) ? STYLE_KEYWORD_ANY_CASE : STYLE_KEYWORD
  const quieted = (line: string): string | undefined => {
    const at = styleStart(line, keyword)
    if (at === -1) return undefined
    const plain = plainCss(line.slice(at))
    const quiet = plain.replace(LOADER, fn => `inert-${fn.replace(/[\s;]/g, '')}`)
    return quiet === plain ? undefined : line.slice(0, at) + quiet
  }
  // Also check the physical lines, including statements after an unclosed directive.
  const rewrite = (line: string, raw: string) => quieted(line) ??
    (line === raw ? raw : raw.split('\n').map(part => quieted(part) ?? part).join('\n'))
  // Keep the original directive (including any config) unless its logical line needs a rewrite.
  let start = 0
  let from = 0
  let line = ''
  let out = ''
  for (const token of text.matchAll(new RegExp(DIRECTIVE.source + '|\\n', 'g'))) {
    line += text.slice(from, token.index)
    from = token.index + token[0].length
    if (token[0] !== '\n') continue
    out += rewrite(line, text.slice(start, token.index)) + '\n'
    start = from
    line = ''
  }
  return out + rewrite(line + text.slice(from), text.slice(start))
}
