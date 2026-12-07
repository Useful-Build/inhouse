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

const CSS_OUTSIDE = /(?:url\(\s*["']?|@import\s+["'])\s*(?:https?:)?[\\/]{2}/i

/** A comment, a script or style element with its text, or any other start tag (quoted values may hold `>`). */
const TOKEN = /<!--[\s\S]*?(?:-->|$)|<(script|style)\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)(?:<\/\1\s*>|$)|<([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi
const ATTR = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g

function attrsOf(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of text.matchAll(ATTR)) {
    const name = m[1]!.toLowerCase()
    // The first of a repeated attribute is the one the browser keeps.
    if (!out.has(name)) out.set(name, m[2] ?? m[3] ?? m[4] ?? '')
  }
  return out
}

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

/** True when the page names an outside address it would load as it opens (see the file's head for what counts). */
export function loadsFromOutside(html: string): boolean {
  for (const m of html.matchAll(TOKEN)) {
    const [, rawName, rawAttrs, body, tagName, tagAttrs] = m
    if (rawName !== undefined) {
      const name = rawName.toLowerCase()
      if (tagLoads(name, attrsOf(rawAttrs ?? ''))) return true
      // A script's own text is code, not markup: an address in a string there is the script's business.
      if (name === 'style' && CSS_OUTSIDE.test(body ?? '')) return true
    } else if (tagName !== undefined && tagLoads(tagName.toLowerCase(), attrsOf(tagAttrs ?? ''))) return true
  }
  return false
}
