// Whether a saved HTML page asks for something from another address as it loads: a script, a style sheet, a picture,
// a frame, a font or media. The page's own no-network CSP (stamped at save, sent again by the preview route) stops each
// of those, so the panel says why part of the page is missing. A link the person would follow (`<a href>`, a form's
// action) loads nothing by itself, so it doesn't count. This only words a note: the CSP is what blocks, so a load this
// misses (an address built by script, an escaped one) is still stopped, only not explained.

/** An address on another host: `http://`, `https://` or protocol-relative (browsers read `\` as `/` in these). */
const OUTSIDE = /^\s*(?:https?:)?[\\/]{2}/i

/** Attributes whose address the browser fetches as the element loads. */
const LOAD_ATTRS = new Set(['src', 'poster', 'data', 'background'])
/** Elements whose `href` (or `xlink:href`) is fetched as they load. `link` is checked by its `rel`. */
const LOAD_HREF = new Set(['image', 'use', 'feimage', 'script'])
/** `<link rel>` values that fetch nothing (a link only names another page). Any other rel loads. */
const QUIET_RELS = new Set(['alternate', 'author', 'bookmark', 'canonical', 'external', 'help', 'license', 'me', 'next', 'nofollow', 'noopener', 'noreferrer', 'prev', 'search', 'tag'])

/** `url(` (an optional quote) or `@import` and a quote, then an outside address. A run of spaces has one way to split, so it reads in linear time. */
const CSS_OUTSIDE = /(?:url\(\s*(?:["']\s*)?|@import\s+["']\s*)(?:https?:)?[\\/]{2}/i

/** HTML's space characters between a tag's parts. */
const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f'

function tagLoads(name: string, attrs: Map<string, string>): boolean {
  for (const [k, v] of attrs) {
    if (LOAD_ATTRS.has(k) && OUTSIDE.test(v)) return true
    if (k === 'srcset' && v.split(',').some(c => OUTSIDE.test(c))) return true
    if (k === 'style' && CSS_OUTSIDE.test(v)) return true
  }
  const href = attrs.get('href') ?? attrs.get('xlink:href')
  if (href === undefined || !OUTSIDE.test(href)) return false
  if (LOAD_HREF.has(name)) return true
  if (name !== 'link') return false
  const rels = (attrs.get('rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  return rels.length === 0 || rels.some(r => !QUIET_RELS.has(r))
}

/**
 * Reads the start tag whose name ends at `i`, as the browser's tokenizer does: a quote opens a value only after `=`, and
 * a value or tag left open at the end of the file swallows the rest (the browser drops that tag). Returns the tag's
 * attributes (the first of a repeated one is the one the browser keeps) and where it ends, or null when it never ends.
 */
function readTag(html: string, i: number): { attrs: Map<string, string>; end: number } | null {
  const attrs = new Map<string, string>()
  const n = html.length
  for (;;) {
    while (i < n && (isSpace(html[i]) || html[i] === '/')) i++
    if (i >= n) return null
    if (html[i] === '>') return { attrs, end: i + 1 }
    // The name: at least one character (a leading `=` is part of it), then up to a space, `/`, `>` or `=`.
    const from = i++
    while (i < n && !isSpace(html[i]) && html[i] !== '/' && html[i] !== '>' && html[i] !== '=') i++
    const name = html.slice(from, i).toLowerCase()
    while (i < n && isSpace(html[i])) i++
    let value = ''
    if (html[i] === '=') {
      i++
      while (i < n && isSpace(html[i])) i++
      const q = html[i]
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, i + 1)
        if (close === -1) return null
        value = html.slice(i + 1, close)
        i = close + 1
      } else {
        const v0 = i
        while (i < n && !isSpace(html[i]) && html[i] !== '>') i++
        value = html.slice(v0, i)
      }
    }
    if (!attrs.has(name)) attrs.set(name, value)
  }
}

const TAG_NAME = /[a-zA-Z][^\s/>]*/y

/**
 * True when the page names an outside address it would load as it opens (see the file's head for what counts). One
 * pass that never looks back, so a saved page of any size (unbalanced quotes included) reads in linear time.
 */
export function loadsFromOutside(html: string): boolean {
  let i = 0
  for (;;) {
    i = html.indexOf('<', i)
    if (i === -1) return false
    if (html.startsWith('<!--', i)) {
      // From the dashes on, so `<!-->` and `<!--->` end where the browser ends them. Left open, the rest is comment.
      const close = html.indexOf('-->', i + 2)
      if (close === -1) return false
      i = close + 3
      continue
    }
    TAG_NAME.lastIndex = i + 1
    const m = TAG_NAME.exec(html)
    if (m === null) { i++; continue }
    const name = m[0].toLowerCase()
    const tag = readTag(html, TAG_NAME.lastIndex)
    if (tag === null) return false
    if (tagLoads(name, tag.attrs)) return true
    i = tag.end
    if (name === 'script' || name === 'style') {
      // Raw text up to the element's end tag (or the end of the file). A script's text is code, not markup: an address
      // in a string there is the script's business.
      const endTag = new RegExp(`</${name}[\\s/>]`, 'gi')
      endTag.lastIndex = i
      const close = endTag.exec(html)
      const body = html.slice(i, close?.index ?? html.length)
      if (name === 'style' && CSS_OUTSIDE.test(body)) return true
      if (close === null) return false
      i = close.index + close[0].length
    }
  }
}
