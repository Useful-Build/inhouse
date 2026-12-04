// The finishing pass over the figure Mermaid returns, in the browser (it needs a DOM). Mermaid's strict mode already runs
// its own sanitizer over the output; this removes what that one allows and a diagram has no business holding: links
// (unwrapped, so a linked node stays drawn), images, embedded pages, animations, any address in the figure's style or
// attributes (same-origin ones too: the CSP lets a same-origin or data: image load, with the session's cookies), and
// event handlers. A figure that needs HTML (a `foreignObject`) is refused, so the card shows the source instead of a
// figure with missing text. (The page's CSP is the backstop, not the plan.)
// Then it makes the figure an image for a screen reader and gives it its natural size, so a wide one scrolls sideways.

const SVG_NS = 'http://www.w3.org/2000/svg'

/** Elements removed with what they hold (lower-cased local names). */
const REMOVE = new Set(['image', 'feimage', 'script', 'iframe', 'object', 'embed', 'animate', 'set', 'animatetransform', 'animatemotion'])
const HREF = /^(xlink:)?href$/i
/**
 * CSS that can reach an address or hide one: a `url()` that is not a `#fragment` (a marker or gradient inside the figure),
 * `image-set()`, `image()`, `src()`, `@import`, and any backslash escape (which can spell any of those).
 */
const UNSAFE_CSS = /url\(\s*(?!['"]?#)|image-set\(|image\(|src\(|@import|\\/i

/** Shape data (`A@{ ... }`) that names `img`: Mermaid loads the address (`new Image()`, then an `<image>`) while it lays the shape out. */
const SHAPE_IMAGE = /@\s*\{[\s\S]*\bimg\b/i
/** An HTML tag other than a bare `<br>`, `<br/>` or `</br>` (no attributes: a `style` on one is CSS), once `<<choice>>`-style annotations are taken out. */
const HTML_TAG = /<\/?(?!br\s*\/?>)[a-z]/i
const ANNOTATION = /<<[\w-]+>>/g
/**
 * A sequence diagram's `properties A: {...}` (an `icon` address becomes an `<image>`) or `details A: id` (reads the page),
 * anywhere on a line: Mermaid takes one straight after `sequenceDiagram` or `end` on the same line, not only at a line's
 * start or after a `;`. (A message such as "details of the order: ok" is refused too; the agent rewords it.)
 */
const ACTOR_EXTRAS = /\b(?:properties|details)[ \t]+[^:\n;]+:/i
/**
 * Mermaid's own character references (`#117;`, `#lpar;`): it turns them into `&#117;`, `&lpar;` before it parses. One
 * right after a `&` is left to the HTML decoding (it is already an HTML one, `&#117;`), so both forms decode.
 */
const MERMAID_REFERENCE = /(?<!&)#(\w+);/g
/** Decoding passes before a source counts as encoded too many times to check. */
const MAX_DECODES = 8

let decoder: HTMLTextAreaElement | undefined
/**
 * `source` with its character references decoded, repeated until nothing changes: HTML's (`&#117;`, `&#x75;`, `&#117`
 * with no semicolon, and every named one: `&lpar;`, `&commat;`, `&bsol;` ...) and, with `mermaidForm`, Mermaid's own
 * `#117;` first in each pass. Both ways are checked, because each can decode what the other leaves: Mermaid turns
 * `#x75;` in `&#38;#x75;` into its own form (no `u`) where HTML alone gives `&#x75;`, then `u`; and on a `style` or
 * `classDef` line Mermaid drops the last `;`, so its own form may not apply there. The browser's own HTML parser
 * decodes, in a `<textarea>`, where everything stays text (no element is made, so nothing loads). Throws for a source
 * still changing after MAX_DECODES passes.
 */
export function decodeReferences(source: string, mermaidForm: boolean): string {
  decoder ??= document.createElement('textarea')
  let text = source
  for (let pass = 0; pass < MAX_DECODES; pass++) {
    decoder.innerHTML = mermaidForm ? text.replace(MERMAID_REFERENCE, (_, name: string) => (/^\d+$/.test(name) ? `&#${name};` : `&${name};`)) : text
    const next = decoder.textContent ?? ''
    if (next === text) return text
    text = next
  }
  throw new Error('The diagram is encoded too many times to check, so it is not drawn')
}

/**
 * Refuses a diagram Mermaid would make fetch something while it draws. Mermaid lays a figure out in the live page before
 * returning it, so an address in it is fetched (same-origin ones with the session's cookies, which the CSP allows) before
 * `tidySvg` ever sees the figure: such a diagram is not drawn at all, and the card shows its source. Mermaid 12.3.0's
 * ways in, each refused here:
 * - CSS in a `classDef`, `style` or config: `url(`, `image-set(`, `image(`, `src(`, `@import`, and any backslash (a CSS
 *   escape can spell any of those; it also turns off KaTeX, whose `\includegraphics` loads an image).
 * - A flowchart shape's image (`A@{ img: "/x" }`, any key form): the image shape loads it to measure it.
 * - HTML in a label (`<img src>`, `<image href>`, `<svg>` ...): DOMPurify keeps a same-origin image, and several diagram
 *   types put a label in the page as HTML. `<br>` and `<<annotations>>` stay.
 * - A sequence participant's `properties` (an `icon` address becomes an `<image>`) and `details` (reads a page element).
 * - Mermaid's internal reference markers (`ﬂ°°117¶ß`), which its own last pass turns back into `&#117;`.
 * - Any of these spelled with character references: Mermaid's sanitizer (DOMPurify) decodes `&#117;`, `&#x75;`, `&#117`
 *   and named ones (`&lpar;`) into the text it hands back, and Mermaid's own `#117;` becomes `&#117;`, so `&#117;rl(` in a
 *   `classDef`, a `style` or a label is `url(` by the time it is drawn. Every check runs on the source as written and again
 *   on each decoded form of it (decodeReferences).
 * Not refused, because none of them fetches: icon names (`icon:`, `::icon()`, architecture services) draw from icon sets
 * built into Mermaid's code (no pack with a loader is registered, so an unknown name draws Mermaid's "?" icon); and
 * `click`/`href` links (strict mode drops callbacks, a link fetches nothing until clicked, and `tidySvg` unwraps it).
 * S-02: `image(` and `src(` count only with nothing between the word and the bracket, which is how CSS reads a function,
 * so a label such as "Hero image (front)" draws. `url` and `image-set` stay refused with any space before the bracket.
 */
const MERMAID_MARKER = /\uFB02\u00B0|\u00B6\u00DF/

export function checkSource(source: string): void {
  checkText(source)
  for (const decoded of new Set([decodeReferences(source, false), decodeReferences(source, true)])) {
    if (decoded === source) continue
    try {
      checkText(decoded)
    } catch (err) {
      throw new Error(`${(err as Error).message} (once its character references are decoded)`, { cause: err })
    }
  }
}

function checkText(source: string): void {
  // Review round 3: Mermaid's own marker for a reference (`ﬂ°°117¶ß`, `ﬂ°lpar¶ß`), which its last pass over the figure
  // turns back into `&#117;` and DOMPurify then decodes. No diagram needs to type one.
  if (MERMAID_MARKER.test(source)) throw new Error("The diagram holds Mermaid's internal markers, so it is not drawn")
  if (/url\s*\(|image-set\s*\(|image\(|src\(|@import|\\/i.test(source)) {
    throw new Error('The diagram contains url(, image-set(, image(, src(, @import or a backslash, so it is not drawn')
  }
  if (SHAPE_IMAGE.test(source)) throw new Error('The diagram gives a shape an image (img), so it is not drawn')
  if (HTML_TAG.test(source.replace(ANNOTATION, ''))) throw new Error('The diagram holds an HTML tag other than <br>, so it is not drawn')
  if (/\bsequenceDiagram\b/i.test(source) && ACTOR_EXTRAS.test(source)) {
    throw new Error("The diagram sets a participant's properties or details, so it is not drawn")
  }
}

/** CSS text without any rule part or declaration that holds unsafe CSS. Parts are cut at `{`, `}` and `;`, so removing one can't join its neighbours into a new token. */
export function cleanCss(css: string): string {
  return css.replace(/[^{};]+/g, part => (UNSAFE_CSS.test(part) ? '' : part))
}

/** The sanitized figure as markup, named for a screen reader: `label` plus the diagram's own title when it has one. Throws for a figure that needs HTML. */
export function tidySvg(markup: string, label: string): string {
  const holder = document.createElement('template')
  holder.innerHTML = markup
  const svg = holder.content.querySelector('svg')
  if (!svg) throw new Error('Mermaid returned no figure')
  for (const el of [...svg.querySelectorAll('*')]) {
    const name = el.localName.toLowerCase()
    if (name === 'foreignobject') throw new Error('The diagram needs HTML labels, which are not drawn')
    // HTML inside the figure (in a <title> or <desc>, say): Mermaid's sanitizer strips it today; refuse it if that ever slips.
    if (el.namespaceURI !== SVG_NS) throw new Error(`The diagram holds a non-SVG element (${name})`)
    if (REMOVE.has(name)) el.remove()
    // A link: it becomes a plain group. Mermaid wraps a linked node in it and puts the node's place (`transform`) and
    // classes on the link itself, so those stay; the address goes (with every other attribute the pass below drops).
    else if (name === 'a') {
      const g = document.createElementNS(SVG_NS, 'g')
      for (const attr of [...el.attributes]) if (!HREF.test(attr.name) && attr.name.toLowerCase() !== 'target') g.setAttribute(attr.name, attr.value)
      g.append(...el.childNodes)
      el.replaceWith(g)
    }
  }
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase()
      if (name === 'style') el.setAttribute(attr.name, attr.value.split(';').filter(d => !UNSAFE_CSS.test(d)).join(';'))
      else if (name.startsWith('on') || (HREF.test(name) && !attr.value.startsWith('#')) || UNSAFE_CSS.test(attr.value)) el.removeAttribute(attr.name)
    }
  }
  svg.querySelectorAll('style').forEach(style => { style.textContent = cleanCss(style.textContent ?? '') })
  const title = svg.querySelector(':scope > title')?.textContent?.trim()
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', title ? `${label}: ${title}` : label)
  svg.removeAttribute('aria-roledescription')
  svg.removeAttribute('aria-labelledby')
  // Natural size (Mermaid sets width to 100% and a max-width), so the card scrolls a wide diagram instead of shrinking it.
  const [, , width, height] = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  if (width > 0 && height > 0) {
    svg.setAttribute('width', String(Math.ceil(width)))
    svg.setAttribute('height', String(Math.ceil(height)))
  }
  svg.style.maxWidth = 'none'
  return svg.outerHTML
}
