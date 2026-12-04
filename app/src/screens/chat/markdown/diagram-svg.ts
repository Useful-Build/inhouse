// The finishing pass over the figure the diagram frame returns, in the app's page (it needs a DOM). The figure is
// untrusted markup: Mermaid made it in a sandboxed frame (diagram-frame.ts), and a diagram that found a way to run script
// there could send anything. Mermaid's strict mode already runs its own sanitizer over the output; this removes what that
// one allows and a diagram has no business holding: links (unwrapped, so a linked node stays drawn), images, embedded
// pages, animations, any address in the figure's style or attributes (same-origin ones too: the app's CSP lets a
// same-origin or data: image load, with the session's cookies), and event handlers. A figure that needs HTML (a
// `foreignObject`), holds a non-SVG element, or reads differently when parsed again is refused, so the card shows the
// source instead. (The page's CSP is the backstop, not the plan.)
// Then it makes the figure an image for a screen reader and gives it its natural size, so a wide one scrolls sideways.
import { DiagramError } from './diagram-error'

const SVG_NS = 'http://www.w3.org/2000/svg'

/** Elements removed with what they hold (lower-cased local names). */
const REMOVE = new Set(['image', 'feimage', 'script', 'iframe', 'object', 'embed', 'animate', 'set', 'animatetransform', 'animatemotion'])
const HREF = /^(xlink:)?href$/i
/**
 * CSS that can reach an address or hide one: a `url()` that is not a `#fragment` (a marker or gradient inside the figure),
 * `image-set()`, `image()`, `src()`, `@import`, and any backslash escape (which can spell any of those).
 */
const UNSAFE_CSS = /url\(\s*(?!['"]?#)|image-set\(|image\(|src\(|attr\(|@import|\/\*|\\/i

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

/** CSS text without any rule part or declaration that holds unsafe CSS. Parts are cut at `{`, `}` and `;`, so removing one can't join its neighbours into a new token. */
export function cleanCss(css: string): string {
  return css.replace(/[^{};]+/g, part => (UNSAFE_CSS.test(part) ? '' : part))
}

/** The sanitized figure as markup, named for a screen reader: `label` plus the diagram's own title when it has one. Throws a DiagramError for a figure it won't show. */
export function tidySvg(markup: string, label: string): string {
  const holder = document.createElement('template')
  holder.innerHTML = markup
  const svg = holder.content.querySelector('svg')
  if (!svg) throw new DiagramError('draw', 'Mermaid returned no figure')
  for (const el of [...svg.querySelectorAll('*')]) {
    const name = el.localName.toLowerCase()
    if (name === 'foreignobject') throw new DiagramError('html', 'The diagram needs HTML labels, which are not drawn')
    // HTML inside the figure (in a <title> or <desc>, say): Mermaid's sanitizer strips it today; refuse it if that ever slips.
    if (el.namespaceURI !== SVG_NS) throw new DiagramError('html', `The diagram holds a non-SVG element (${name})`)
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
  const out = svg.outerHTML
  if (!readsTheSame(out)) throw new DiagramError('html', 'The figure reads differently when parsed again, so it is not drawn')
  return out
}

/**
 * S-02b: whether `markup`, parsed as HTML (as the card shows it and a download saves it), is one element that writes back
 * out exactly as `markup`. The figure is shown by parsing tidySvg's output again; markup that reads differently the
 * second time (the trick behind mutation XSS) is refused rather than trusted to come out the same.
 */
export function readsTheSame(markup: string): boolean {
  const again = document.createElement('template')
  again.innerHTML = markup
  const root = again.content.firstChild
  return again.content.childNodes.length === 1 && root instanceof Element && root.outerHTML === markup
}
