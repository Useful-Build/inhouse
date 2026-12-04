// The finishing pass over the figure the diagram frame returns, in the app's page (it needs a DOM). The figure is
// untrusted markup: Mermaid made it in a sandboxed frame (diagram-frame.ts), and a diagram that found a way to run script
// there could send anything. So the figure shown and saved is rebuilt from it, never the markup as sent (S-02b round 1):
// - Only listed SVG elements (FIGURE_ELEMENTS) and plain attributes are written: no image, embedded page, script or
//   animation, no event handler, no namespace but SVG's (written once, on the root: no `xmlns` or `xml:*` below it, so no
//   prefix can make a script or an XLink reference once the figure is a standalone .svg), no `href` but a #fragment, and
//   no address in any attribute or style. A link is unwrapped (its node stays drawn). A figure that needs HTML (a
//   `foreignObject`) or holds a non-SVG element is refused, and the card shows the source.
// - Its CSS is read by the browser's own parser and written back as plain style rules alone, each scoped to the figure
//   (its descendants, or its root by id) and holding only listed visual declarations, so a figure can't style the app's
//   page, and its root can't move, grow, shadow or cover anything outside its own box (it clips what it holds).
// - Every class is prefixed (FIGURE_CLASS_PREFIX), in the markup and in the CSS, and the root keeps none, so none of the
//   app's own classes applies to the figure. The card also holds it in a box that contains its paint (DiagramCard).
// - The result must parse to the same tree as HTML (the card) and as XML (a saved .svg), and that tree must pass the same
//   lists, or it is refused. (The page's CSP is the backstop, not the plan.)
// Then it makes the figure an image for a screen reader and gives it its natural size, so a wide one scrolls sideways.
import { DiagramError } from './diagram-error'

const SVG_NS = 'http://www.w3.org/2000/svg'
const XLINK_NS = 'http://www.w3.org/1999/xlink'
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/'

/** A figure's id as diagram.tsx makes it (diagram-protocol.ts takes the same). */
const FIGURE_ID = /^ih-diagram-\d{1,9}$/

/**
 * The SVG elements a figure keeps (names as the HTML parser gives them), from PR-6's list (shared/files/safe-markup.ts)
 * without anything that loads or embeds a document, plays an animation or holds metadata. `a` is unwrapped into `g`;
 * `foreignObject` and any non-SVG element refuse the figure; any other element goes with what it holds.
 */
const FIGURE_ELEMENTS = new Set([
  'svg', 'g', 'defs', 'desc', 'title', 'style', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text',
  'tspan', 'textPath', 'marker', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern', 'symbol', 'use',
  'switch', 'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix', 'feDiffuseLighting',
  'feDisplacementMap', 'feDistantLight', 'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur',
  'feMerge', 'feMergeNode', 'feMorphology', 'feOffset', 'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
])
/** An attribute name written as is: letters, digits and hyphens, no prefix (so no namespace). */
const PLAIN_NAME = /^[A-Za-z][A-Za-z0-9-]*$/
/** A reference that stays inside the page: `#` and an id. */
const FRAGMENT = /^#[^\s"'()<>\\]*$/
/**
 * A value that can reach an address or hide one: a `url()` that is not a `#fragment` (a marker or gradient inside the
 * figure), `image-set()`, `image()`, `src()`, `attr()`, `@import`, a comment, and any backslash escape (which can spell
 * any of those).
 */
const UNSAFE_CSS = /url\(\s*(?!['"]?#)|image-set\(|image\(|src\(|attr\(|@import|\/\*|\\/i

/**
 * Declarations the figure's root may carry: text and paint that its contents inherit, its own background and opacity.
 * Nothing that moves it (`position`, `transform`, margins), sizes it, lets what it holds out (`overflow`), or paints
 * outside its box (`box-shadow`, `outline`, `filter`).
 */
const ROOT_CSS = /^(?:color|background-color|opacity|fill|fill-opacity|fill-rule|stroke(?:-[a-z]+)?|font(?:-[a-z]+)*|line-height|letter-spacing|word-spacing|text-anchor|dominant-baseline|text-rendering|shape-rendering|paint-order)$/
/** Declarations anything inside the figure may carry, as well: it draws only inside the root's box, which clips it. */
const INNER_CSS = /^(?:display|visibility|transform(?:-origin|-box)?|translate|rotate|scale|filter|clip-path|clip-rule|mask(?:-[a-z]+)*|marker(?:-start|-mid|-end)?|stop-color|stop-opacity|flood-color|flood-opacity|lighting-color|alignment-baseline|baseline-shift|text-decoration(?:-[a-z]+)*|cursor|pointer-events|vector-effect|x|y|cx|cy|r|rx|ry|width|height|d)$/
/**
 * Round 3 (GPT, High): every class in the figure gets this prefix, in its markup and in its CSS's selectors, so no class
 * of the app's (a utility like `fixed` or `inset-0`) applies to any part of it. The root keeps no class at all. No app
 * class starts with it (diagram-svg.test.ts checks no app source names one).
 */
export const FIGURE_CLASS_PREFIX = 'ih-fig-'
const prefixClasses = (value: string) => value.split(/\s+/).filter(Boolean).map(c => `${FIGURE_CLASS_PREFIX}${c}`).join(' ')
/**
 * A selector with every class in it prefixed (each `.` that starts a class name), and each `#id` the figure renamed
 * (`ids`, see figureIds) written as renamed, outside a quoted string (an attribute selector's value, which the browser
 * always writes quoted).
 */
export function prefixSelectorClasses(selector: string, ids: ReadonlyMap<string, string> = new Map()): string {
  let out = ''
  let quote: string | null = null
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i]!
    out += c
    if (quote) {
      if (c === '\\') out += selector[++i] ?? ''
      else if (c === quote) quote = null
    } else if (c === '"' || c === "'") quote = c
    else if (c === '\\') out += selector[++i] ?? ''
    else if (c === '.' && /^(?:[A-Za-z_\u0080-\uffff]|-[A-Za-z_\u0080-\uffff-]|\\)/.test(selector.slice(i + 1))) out += FIGURE_CLASS_PREFIX
    else if (c === '#') {
      const name = /^-?[A-Za-z_][A-Za-z0-9_-]*/.exec(selector.slice(i + 1))?.[0]
      if (name !== undefined) {
        out += ids.get(name) ?? name
        i += name.length
      }
    }
  }
  return out
}

/**
 * Round 3 (Sonnet, Medium): the figure's ids and the references in it stay its own. An id inside it starts with the
 * figure's id and `-` or `_` (as Mermaid writes its own), or is renamed to; a `#fragment` (`href`, `url(#...)`) is kept
 * only when it points at the figure's root or one of those ids. So a figure can't take an id of the app's (`root`), of
 * another figure's (`ih-diagram-2`), or draw one of the page's elements (`<use href="#app-id">`) into itself.
 */
const ID_VALUE = /^[A-Za-z0-9_.:-]{1,200}$/
const ownedBy = (value: string, figure: string) => value.startsWith(`${figure}-`) || value.startsWith(`${figure}_`)
/** Attributes that name other elements by id (for a screen reader): none of them is kept. */
const ID_REFS = new Set(['aria-labelledby', 'aria-describedby', 'aria-details', 'aria-errormessage', 'aria-owns', 'aria-controls', 'aria-flowto', 'aria-activedescendant', 'for'])

/** Each id inside the figure, and the id it is written with. */
function figureIds(svg: Element, figure: string): Map<string, string> {
  const ids = new Map<string, string>()
  for (const el of svg.querySelectorAll('[id]')) {
    const value = el.getAttribute('id')!
    if (ID_VALUE.test(value) && !ids.has(value)) ids.set(value, ownedBy(value, figure) ? value : `${figure}-${value}`)
  }
  return ids
}

/** A `#fragment` as written in the figure, or null when it points at anything but the figure's own elements. */
type Refs = (fragment: string) => string | null
/** The references a figure's own CSS may keep when its ids aren't known (scopeCss alone): its root and its own ids. */
const ownRefs = (figure: string): Refs => fragment => {
  const name = fragment.slice(1)
  return name === figure || ownedBy(name, figure) ? fragment : null
}
/** `value` with every `url(#...)` pointing at the figure's own element; null when one points anywhere else. */
function localUrls(value: string, refs: Refs): string | null {
  let foreign = false
  const out = value.replace(/url\(\s*(['"]?)(#[^'"()\s]*)\1\s*\)/gi, (_m, _q: string, fragment: string) => {
    const local = refs(fragment)
    if (local === null) foreign = true
    return `url(${local ?? ''})`
  })
  return foreign ? null : out
}
const rootProp = (p: string) => ROOT_CSS.test(p)
const innerProp = (p: string) => ROOT_CSS.test(p) || INNER_CSS.test(p)

/** Longer `style` or `classDef` lines are refused: Mermaid's own style-line pattern backtracks on them (checkSource). */
const LONG_STYLE_LINE = 1000

/**
 * Refuses only what the diagram frame can't make harmless (S-02b). Mermaid draws in a sandboxed frame with no network and
 * no access to the app (diagram-frame.ts), and its figure goes through tidySvg after, so the checks that kept Mermaid
 * from fetching while it laid a figure out in the app's own page are gone: an address in a style (any spelling: `url(`,
 * `image-set(`, a backslash escape, a character reference, a CSS comment, a directive Mermaid removes), an image shape
 * (`A@{ img: ... }`), HTML in a label (`a<b`, `<b>x</b>`, `<img>`), a sequence participant's `properties` or `details`,
 * and Mermaid's internal reference markers. Each now draws, or fails inside the frame, and loads nothing either way.
 * Kept:
 * - A `style` or `classDef` line over 1,000 characters (review round 4 of #910). Mermaid's own preprocessing runs a
 *   pattern on such a line that backtracks for minutes; in the frame that still holds a thread (the app's own, where the
 *   browser runs the frame in the same process), so it is refused here before it is sent.
 */
export function checkSource(source: string): void {
  if (source.split(/\r\n?|\n/).some(line => line.length > LONG_STYLE_LINE && /style|classDef/i.test(line))) {
    throw new DiagramError('long', 'A style line is over 1,000 characters, which is too long to draw')
  }
}

/** Whether XML 1.0 allows the code point: tab, line ends, and everything from a space up but surrogates, U+FFFE and U+FFFF. */
const xmlChar = (c: number) => c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || c >= 0x10000
/** `s` with each character XML 1.0 doesn't allow (a parser refuses the whole file over one; half a surrogate pair is one) written as U+FFFD. */
export const xmlSafe = (s: string) => Array.from(s, ch => (xmlChar(ch.codePointAt(0)!) ? ch : '\ufffd')).join('')
/** Text as both HTML (in SVG) and XML read it back: `&`, `<` and `>` escaped (so no `]]>` either). */
const escText = (s: string) => xmlSafe(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
/** An attribute value as both read it back: quotes escaped, and tab and line ends as references (XML would read them as spaces). */
const escAttr = (s: string) => escText(s).replace(/"/g, '&quot;').replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;')

/** The listed declarations of a parsed style, written back as `name:value` pairs; any value that names an address goes. */
function keptDeclarations(style: CSSStyleDeclaration, keep: (property: string) => boolean, refs: Refs): string {
  const out: string[] = []
  for (let i = 0; i < style.length; i++) {
    const property = style.item(i)
    if (!keep(property)) continue
    const value = style.getPropertyValue(property).trim()
    if (!value || UNSAFE_CSS.test(value) || /[{};]/.test(value)) continue
    const local = localUrls(value, refs)
    if (local === null) continue
    out.push(`${property}:${local}${style.getPropertyPriority(property) ? ' !important' : ''}`)
  }
  return out.join(';')
}

/** A `style` attribute's listed declarations, parsed by the browser. */
function keptInline(value: string, keep: (property: string) => boolean, refs: Refs): string {
  const scratch = document.createElementNS(SVG_NS, 'g')
  scratch.setAttribute('style', value)
  return keptDeclarations(scratch.style, keep, refs)
}

/** The scope every rule of the figure's CSS is held to: its descendants, or its root itself. */
const scopes = (id: string) => [`:is(#${id} *):is(`, `#${id}:is(`] as const

/**
 * The figure's CSS as the browser parses it, written back as style rules alone (no `@import`, `@font-face`, `@keyframes`,
 * `@media` or any other at-rule), each held to the figure: once for its descendants with the listed visual declarations,
 * once for its root with the root's narrower list. The result is parsed again, and refused unless every rule in it is
 * still held to the figure.
 */
export function scopeCss(css: string, id: string, refs: Refs = ownRefs(id), ids: ReadonlyMap<string, string> = new Map()): string {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  const [inner, root] = scopes(id)
  const rules: string[] = []
  for (const rule of sheet.cssRules) {
    if (!(rule instanceof CSSStyleRule)) continue
    const forInner = keptDeclarations(rule.style, innerProp, refs)
    const forRoot = keptDeclarations(rule.style, rootProp, refs)
    const selector = prefixSelectorClasses(rule.selectorText, ids)
    if (forInner) rules.push(`${inner}${selector}){${forInner}}`)
    if (forRoot) rules.push(`${root}${selector}){${forRoot}}`)
  }
  const out = rules.join('\n')
  const check = new CSSStyleSheet()
  check.replaceSync(out)
  const held = [...check.cssRules].every(r => r instanceof CSSStyleRule && (r.selectorText.startsWith(inner) || r.selectorText.startsWith(root)))
  if (check.cssRules.length !== rules.length || !held) throw new DiagramError('html', "The figure's style could not be held to the figure, so it is not drawn")
  return out
}

/** What rebuilding one figure needs: its id, its ids as written, and where its references may point. */
interface Figure { id: string; ids: ReadonlyMap<string, string>; refs: Refs }

/**
 * An element's attributes, rebuilt: plain names, no handler, no address, `href` (or `xlink:href`) only as a #fragment,
 * ids and references kept to the figure's own, classes prefixed.
 */
function keptAttributes(el: Element, figure: Figure): [string, string][] {
  const out: [string, string][] = []
  const seen = new Set<string>()
  const add = (name: string, value: string) => {
    if (seen.has(name)) return
    seen.add(name)
    out.push([name, value])
  }
  for (const attr of el.attributes) {
    const href = attr.localName.toLowerCase() === 'href' && (attr.namespaceURI === null || attr.namespaceURI === XLINK_NS)
    if (href) {
      const local = FRAGMENT.test(attr.value.trim()) ? figure.refs(attr.value.trim()) : null
      if (local !== null) add('href', local)
      continue
    }
    if (attr.namespaceURI !== null || !PLAIN_NAME.test(attr.name)) continue
    const lower = attr.name.toLowerCase()
    if (lower.startsWith('on') || lower === 'xmlns' || ID_REFS.has(lower)) continue
    if (lower === 'id') {
      const own = figure.ids.get(attr.value)
      if (own !== undefined) add('id', own)
      continue
    }
    if (lower === 'style') {
      const style = keptInline(attr.value, innerProp, figure.refs)
      if (style) add('style', style)
      continue
    }
    if (UNSAFE_CSS.test(attr.value)) continue
    if (lower === 'class') {
      const cls = prefixClasses(attr.value)
      if (cls) add('class', cls)
      continue
    }
    const local = localUrls(attr.value, figure.refs)
    if (local !== null) add(attr.name, local)
  }
  return out
}

const tag = (name: string, attrs: readonly [string, string][]) => `<${name}${attrs.map(([n, v]) => ` ${n}="${escAttr(v)}"`).join('')}>`

/** What `el` holds, rebuilt (see the head of this file). */
function rebuildChildren(el: Element, figure: Figure): string {
  let out = ''
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
      out += escText((node as CharacterData).data)
      continue
    }
    if (!(node instanceof Element)) continue // comments and processing instructions go
    const name = node.localName
    if (name === 'foreignObject') throw new DiagramError('html', 'The diagram needs HTML labels, which are not drawn')
    // HTML inside the figure (in a <title> or <desc>, say): Mermaid's sanitizer strips it today; refuse it if that ever slips.
    if (node.namespaceURI !== SVG_NS) throw new DiagramError('html', `The diagram holds a non-SVG element (${name})`)
    // A link: it becomes a plain group. Mermaid wraps a linked node in it and puts the node's place (`transform`) and
    // classes on the link itself, so those stay; the address goes (keptAttributes keeps no outside href).
    const written = name === 'a' ? 'g' : name
    if (!FIGURE_ELEMENTS.has(written)) continue
    const inner = name === 'style' ? escText(scopeCss(node.textContent ?? '', figure.id, figure.refs, figure.ids)) : rebuildChildren(node, figure)
    out += `${tag(written, keptAttributes(node, figure).filter(([n]) => !(name === 'a' && n === 'target')))}${inner}</${written}>`
  }
  return out
}

/**
 * The figure, rebuilt from the frame's markup (see the head of this file), with `id` as its root's id, named for a screen
 * reader (`label`, plus the diagram's own title when it has one) and at its natural size. Throws a DiagramError for a
 * figure it won't show.
 */
export function tidySvg(markup: string, label: string, id: string): string {
  if (!FIGURE_ID.test(id)) throw new Error(`tidySvg: ${id} is not a figure id`)
  const holder = document.createElement('template')
  holder.innerHTML = markup
  const svg = holder.content.querySelector('svg')
  if (!svg || svg.namespaceURI !== SVG_NS) throw new DiagramError('draw', 'Mermaid returned no figure')
  const title = svg.querySelector(':scope > title')?.textContent?.trim()
  const root: [string, string][] = [['xmlns', SVG_NS], ['id', id]]
  const viewBox = svg.getAttribute('viewBox')?.trim() ?? ''
  if (/^[-+\d.eE\s,]+$/.test(viewBox)) root.push(['viewBox', viewBox])
  const aspect = svg.getAttribute('preserveAspectRatio')
  if (aspect && /^[A-Za-z ]+$/.test(aspect)) root.push(['preserveAspectRatio', aspect])
  root.push(['role', 'img'], ['aria-label', title ? `${label}: ${title}` : label])
  // Natural size (Mermaid sets width to 100% and a max-width), so the card scrolls a wide diagram instead of shrinking it.
  const [, , width, height] = viewBox.split(/[\s,]+/).map(Number)
  if (width > 0 && height > 0) root.push(['width', String(Math.ceil(width))], ['height', String(Math.ceil(height))])
  // The root's own style: only what its contents inherit; it never shows outside its box.
  const ids = figureIds(svg, id)
  const refs: Refs = fragment => {
    const name = fragment.slice(1)
    const own = ids.get(name)
    if (own !== undefined) return `#${own}`
    return name === id || ownedBy(name, id) ? fragment : null
  }
  const own = keptInline(svg.getAttribute('style') ?? '', rootProp, refs)
  root.push(['style', `${own ? `${own};` : ''}max-width:none;overflow:hidden`])
  const out = `${tag('svg', root)}${rebuildChildren(svg, { id, ids, refs })}</svg>`
  if (!readsTheSame(out)) throw new DiagramError('html', 'The figure reads differently as HTML and as XML, so it is not drawn')
  return out
}

/** Whether `node` (and all it holds) is what tidySvg writes for figure `figure`: listed SVG elements, plain safe attributes, its own ids and references, text. */
function isClean(node: Node, root: boolean, figure: string): boolean {
  if (node.nodeType === Node.TEXT_NODE) return true
  if (!(node instanceof Element) || node.namespaceURI !== SVG_NS || !FIGURE_ELEMENTS.has(node.localName)) return false
  for (const attr of node.attributes) {
    if (root && attr.name === 'xmlns' && attr.namespaceURI === XMLNS_NS && attr.value === SVG_NS) continue
    if (attr.namespaceURI !== null || !PLAIN_NAME.test(attr.name) || /^on/i.test(attr.name) || attr.name.toLowerCase() === 'xmlns') return false
    if (attr.name.toLowerCase() === 'href' ? !FRAGMENT.test(attr.value) : UNSAFE_CSS.test(attr.value)) return false
    if (attr.name === 'class' && (root || attr.value.split(/\s+/).some(c => c && !c.startsWith(FIGURE_CLASS_PREFIX)))) return false
    if (attr.name === 'id' && (root ? attr.value !== figure : !ownedBy(attr.value, figure))) return false
    if (ID_REFS.has(attr.name.toLowerCase())) return false
    const own = ownRefs(figure)
    if (attr.name.toLowerCase() === 'href' ? own(attr.value) === null : localUrls(attr.value, own) === null) return false
  }
  return [...node.childNodes].every(child => isClean(child, false, figure))
}

/** Whether two parsed trees are the same: the same elements in the same namespaces, attributes and text. */
function sameTree(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType) return false
  if (a.nodeType === Node.TEXT_NODE) return (a as Text).data === (b as Text).data
  if (!(a instanceof Element) || !(b instanceof Element)) return false
  if (a.namespaceURI !== b.namespaceURI || a.localName !== b.localName || a.attributes.length !== b.attributes.length) return false
  for (const attr of a.attributes) if (b.getAttributeNS(attr.namespaceURI, attr.localName) !== attr.value) return false
  return a.childNodes.length === b.childNodes.length && [...a.childNodes].every((child, i) => sameTree(child, b.childNodes[i]!))
}

/**
 * S-02b: whether `markup` is one figure that reads the same as HTML (the card shows it by parsing it again) and as XML (a
 * saved .svg), with nothing in either reading but what tidySvg writes. Markup the two parsers read differently (the
 * trick behind mutation XSS, or a namespace that only means something in XML) is refused rather than trusted.
 */
export function readsTheSame(markup: string): boolean {
  const html = document.createElement('template')
  html.innerHTML = markup
  const xml = new DOMParser().parseFromString(markup, 'image/svg+xml')
  if (xml.getElementsByTagName('parsererror').length > 0 || xml.documentElement.localName === 'parsererror') return false
  const root = html.content.firstChild
  if (html.content.childNodes.length !== 1 || !(root instanceof Element)) return false
  const figure = root.getAttribute('id') ?? ''
  return FIGURE_ID.test(figure) && isClean(root, true, figure) && isClean(xml.documentElement, true, figure) && sameTree(root, xml.documentElement)
}
