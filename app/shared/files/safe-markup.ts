// HTML and SVG files made safe at save: what is stored, previewed and downloaded is the result, never the bytes
// as sent. Both the Worker (every save: the runner's PUT, a Library upload, a chat attachment) and the runner (before it
// hashes and sends a file, so its hash is of the stored bytes) run the same code, and both are fixed points: running one
// on its own output changes nothing, which is how the Worker checks a runner's file is already safe.
//
// - HTML keeps its own script and style, but gets the stamp as its first tags (`stampHtml`: the no-network CSP, then DNS
//   prefetch off and WebRTC taken away), so a downloaded file opened from a disk can't load or send anything either
//   (`<meta http-equiv>` CSP covers every fetch a page makes; it can't stop a page navigating itself away, which the
//   preview's sandbox does). The preview shows the page with its own stamp in that place (`previewHtml`: a looser policy
//   for a generated page's CDN libraries, storage in memory), never stored.
// - SVG is rebuilt from its parts (`cleanSvg`): only listed SVG elements and safe attributes survive, every outside
//   address goes, and the text is escaped again, so the browser parses only what this code wrote.

/**
 * The no-network policy an HTML file is saved with: its own inline script and style, `data:` images, fonts and media,
 * and nothing else: no fetch, no outside script, style, image or frame, no form posts, no `<base>`. It's what a download
 * carries, so a page opened from a disk loads and sends nothing. The preview shows the page under PAGE_CSP instead
 * (`previewHtml`).
 */
export const HTML_FILE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'"

/**
 * The public CDNs a previewed page may load a library, a style sheet, a font or a picture from: static files of open
 * source projects, which is what a generated page asks them for (Chart.js, D3, Tailwind's Play CDN, an icon font).
 * jsDelivr only under `/npm/`, its npm mirror (unpkg is that mirror alone). Never a host that answers what a page sends
 * it (`connect-src` stays `'none'`), and never a host for frames or media.
 */
export const PAGE_CDNS: readonly string[] = ['https://cdn.jsdelivr.net/npm/', 'https://unpkg.com', 'https://cdnjs.cloudflare.com', 'https://cdn.tailwindcss.com']
/** Google Fonts: its style sheets (style only) and the font files they name (fonts only). */
const FONT_CSS = 'https://fonts.googleapis.com'
const FONT_FILES = 'https://fonts.gstatic.com'
/** Every outside source PAGE_CSP lets a page load from (for any kind it allows), for the side panel's outside note. */
export const PAGE_SOURCES: readonly string[] = [...PAGE_CDNS, FONT_CSS, FONT_FILES]

/**
 * The policy a page is previewed under (route 172's header with `frame-ancestors 'self'` and `sandbox` added, and the
 * preview's own stamp): the file's policy, plus what a generated page needs to work in the app's frame and that sends
 * nothing anyone can read back. Decision 0037 holds each item's risk argument.
 * - Scripts, style sheets, fonts and pictures from PAGE_CDNS, and Google Fonts. A request names only the file it asks
 *   for and goes to the CDN alone (the app sends no referrer).
 * - `'unsafe-eval'`: libraries that compile templates (Alpine, Vue) run. The page's own inline script can already do all
 *   that `eval` can, so it opens nothing new.
 * - `blob:` pictures and media: what the page draws itself (a chart saved as a picture) shows. A `blob:` address is the
 *   page's own memory, never the network.
 * Still none: `connect-src` (no fetch, XHR, WebSocket or beacon to any host), frames, objects, workers from any address,
 * form posts, `<base>`, and every other host for everything.
 */
export const PAGE_CSP = `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' ${PAGE_CDNS.join(' ')}; style-src 'unsafe-inline' ${PAGE_CDNS.join(' ')} ${FONT_CSS}; img-src data: blob: ${PAGE_CDNS.join(' ')}; font-src data: ${PAGE_CDNS.join(' ')} ${FONT_FILES}; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'`

/**
 * The sandbox an HTML page runs in: the frame's `sandbox` attribute (Previews.tsx `PageFrame`, the Library's viewer and
 * the chat's side panel) and the preview route's CSP `sandbox` directive, the same flags in both, since a browser keeps
 * only what both allow. Never `allow-same-origin` (the page would share the app's cookies, storage and sign-in) and
 * never `allow-top-navigation` (it could take the app's tab away).
 * - `allow-scripts`: the page's own inline script runs (its charts, tooltips, filters).
 * - `allow-forms`: its own forms work in the page (a filter, a calculator); `form-action 'none'` still stops every post.
 * - `allow-popups` and `allow-popups-to-escape-sandbox`: a link meant for a new tab opens there, as an ordinary tab of
 *   the site it names. The preview route answers no top-level load, so a new tab can never show a page unsandboxed.
 * - `allow-downloads`: an Export button saves what the page made (a CSV of its table); the page can't fetch, so it can
 *   only save what it holds.
 * - `allow-modals`: `alert`, `confirm`, `prompt` and `print` work; the browser marks them as an embedded page's.
 */
export const PAGE_SANDBOX = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals'

/** The CSP tag, the first of the stamp. */
export const HTML_CSP_META = `<meta http-equiv="Content-Security-Policy" content="${HTML_FILE_CSP}">`

/**
 * What the stamp adds after the policy: no DNS prefetch (a lookup is a message too), and a first-running script that
 * takes WebRTC away (`RTCPeerConnection` and its prefixed names set to undefined, unwritable, unconfigurable), since a
 * CSP has no say over a peer connection's ICE and STUN traffic. The policy allows this inline script. It covers the
 * page's own window: a frame of the page's own making (`srcdoc`, `about:blank`) is a fresh window the policy doesn't
 * stop, the residual risk FEATURE_MAP.md records; the app's preview and every other fetch stay closed by the CSP.
 */
const HTML_NO_RTC = '<meta http-equiv="x-dns-prefetch-control" content="off">' +
  "<script>for(const k of['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection'])Object.defineProperty(globalThis,k,{value:undefined,writable:false,configurable:false})</script>"

/**
 * Part of the preview's stamp (never stored, so a download is untouched): a link with no target opens in a new tab, as
 * the sandbox allows, instead of sending the frame itself to an address the app's `frame-src` refuses. A link to a place
 * in the page (`#...`), a `javascript:` address and a link that saves a file (`download`) keep their own way. Not
 * `<base target>`, which would also send an in-page link to a new tab (and `base-uri 'none'` is the policy's word on bases).
 */
export const HTML_PREVIEW_LINKS =
  "<script>addEventListener('click',e=>{const a=e.target instanceof Element?e.target.closest('a[href],area[href]'):null;if(a&&!a.target&&!a.hasAttribute('download')&&!/^\\s*(#|javascript:)/i.test(a.getAttribute('href')))a.target='_blank'},true)</script>"

/**
 * Part of the preview's stamp: browser storage for a page that can't have its own. With no `allow-same-origin` the
 * frame's origin is opaque, so reading `localStorage` or `sessionStorage` throws, and a page whose script starts by
 * reading a saved tab or theme stops there. Each that throws becomes a Storage-like store in the page's memory, gone
 * when the page closes: the page keeps working and nothing is kept or shared.
 */
export const HTML_PREVIEW_STORAGE =
  "<script>for(const k of['localStorage','sessionStorage'])try{globalThis[k]}catch{const m=new Map;Object.defineProperty(globalThis,k,{configurable:true,enumerable:true,value:{get length(){return m.size},key:i=>[...m.keys()][i]??null,getItem:x=>m.has(x=String(x))?m.get(x):null,setItem:(x,v)=>{m.set(String(x),String(v))},removeItem:x=>{m.delete(String(x))},clear:()=>{m.clear()}}})}</script>"

/** The tags `stampHtml` puts first, in this order: the CSP, so it covers the script after it, then the WebRTC switch-off. */
export const HTML_STAMP = `${HTML_CSP_META}${HTML_NO_RTC}`

/**
 * What the preview shows in place of the stored stamp: the preview's policy (PAGE_CSP, as the route's header has it), no
 * referrer on what the page loads (a CDN never learns the brand's address), the same WebRTC switch-off, then the storage
 * and the links rules, before any of the page's own script.
 */
export const HTML_PREVIEW_STAMP = `<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}"><meta name="referrer" content="no-referrer">${HTML_NO_RTC}${HTML_PREVIEW_STORAGE}${HTML_PREVIEW_LINKS}`

/**
 * A saved page as the preview shows it: its stamp, where `stampHtml` put it, replaced by HTML_PREVIEW_STAMP. A text with
 * no stamp there (none was ever stored, or a page saved under an older stamp) comes back unchanged, under its own
 * stricter policy: the loosening only ever replaces the stamp this code wrote.
 */
export function previewHtml(stored: string): string {
  const lead = leadLength(stored)
  return stored.startsWith(HTML_STAMP, lead) ? `${stored.slice(0, lead)}${HTML_PREVIEW_STAMP}${stored.slice(lead + HTML_STAMP.length)}` : stored
}

// A doctype after only well-formed leads the parser skips the same way: ASCII whitespace (JS's `\s` is wider), comments
// closed by `-->` or `--!>` (but not `<!-->` or `<!--->`, which close at once and leave what follows as text) and a `<?`
// bogus comment, which ends at its first `>`. A comment's body never holds a terminator, so the regex can't run a comment
// past its real end (into a script) to reach a doctype written inside it. A licence comment or
// an XML declaration before the doctype keeps the page in standards mode.
const LEAD = /(?:[ \t\n\f\r]*(?:<!--(?!-?>)(?:(?!--!?>)[\s\S])*--!?>|<\?[^>]*>))*[ \t\n\f\r]*<!doctype(?=[ \t\n\f\r>])[^>]*>/iy

/**
 * How much of an HTML text stands before the stamp: a byte order mark, and when well-formed leads (LEAD) then a doctype
 * follow it, those too; else only the mark. Anything else first (`<!-->`, a stray character, NBSP or VT) and the stamp
 * goes at the very start, ahead of whatever the parser might read as script.
 */
function leadLength(text: string): number {
  const bom = text.startsWith('\ufeff') ? 1 : 0
  LEAD.lastIndex = bom
  const lead = LEAD.exec(text)
  return lead ? bom + lead[0].length : bom
}

/**
 * The HTML with `HTML_STAMP` as its first tags: right after its doctype when it opens with one (so the page keeps its
 * rendering mode), else at the very start (after a byte order mark). A text that already carries it exactly there comes
 * back unchanged (a stamp anywhere else gets a new one in front). Before anything else, the browser puts the tags in the
 * head, so the policy covers every element after it.
 */
export function stampHtml(text: string): string {
  const lead = leadLength(text)
  return text.startsWith(HTML_STAMP, lead) ? text : `${text.slice(0, lead)}${HTML_STAMP}${text.slice(lead)}`
}

const SVG_NS = 'http://www.w3.org/2000/svg'
const XLINK_NS = 'http://www.w3.org/1999/xlink'

/** The SVG elements kept (SVG 1.1 and 2, without script, foreignObject and anything that loads or embeds another document). */
const ELEMENTS = new Set([
  'a', 'animate', 'animateMotion', 'animateTransform', 'circle', 'clipPath', 'defs', 'desc', 'ellipse', 'feBlend', 'feColorMatrix',
  'feComponentTransfer', 'feComposite', 'feConvolveMatrix', 'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight', 'feDropShadow',
  'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur', 'feImage', 'feMerge', 'feMergeNode', 'feMorphology',
  'feOffset', 'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence', 'filter', 'g', 'image', 'line',
  'linearGradient', 'marker', 'mask', 'metadata', 'mpath', 'path', 'pattern', 'polygon', 'polyline', 'radialGradient', 'rect', 'set',
  'stop', 'style', 'svg', 'switch', 'symbol', 'text', 'textPath', 'title', 'tspan', 'use', 'view',
])
/** The elements that change another attribute over time: dropped whole when that attribute is an address or a handler. */
const ANIMATIONS = new Set(['animate', 'animateMotion', 'animateTransform', 'set'])
const ATTR_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/
/** An `attributeName` an animation may keep: letters, digits and hyphens, no prefix, nothing to decode. */
const ANIMATED_NAME = /^[A-Za-z][A-Za-z0-9-]*$/
/** The prefixed attributes kept (any other prefix belongs to a namespace that isn't declared any more). */
const PREFIXED = new Set(['xlink:href', 'xlink:title', 'xml:space', 'xml:lang'])

/** An address that stays: a fragment in this file, or a picture inline as base64 (`data:image/png;base64,...`). */
const SAFE_URL = /^(?:#[^\s"'()<>\\]*|data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]*)$/i

/** Characters XML 1.0 doesn't allow (a browser refuses the whole file over one): replaced by U+FFFD wherever they'd appear. */
// oxlint-disable-next-line no-control-regex -- control characters are what it replaces
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g
const notXml = (cp: number) => cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) || cp <= 0x08 || cp === 0x0b || cp === 0x0c || (cp >= 0x0e && cp <= 0x1f) || cp === 0xfffe || cp === 0xffff

/** A CSS escape: `\` and 1 to 6 hex digits with one optional space after, a `\` and a line end, or a `\` and any one character. */
const CSS_ESCAPE = /\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|(\r\n|[\r\n\f])|([\s\S]))/g

/**
 * CSS (a `<style>` element's text or any attribute value, since presentation attributes are CSS too) with no way left to
 * name an outside address: escapes decoded and every backslash dropped (so what follows reads as it looks), comments
 * blanked, `@import`, `image-set(` and `src(` disabled, and every `url(...)` that isn't a fragment or an inline picture
 * replaced by `none`. Its own output comes back unchanged.
 */
export function cleanCss(css: string): string {
  const decoded = css.replace(CSS_ESCAPE, (_m, hex: string | undefined, _nl: string | undefined, ch: string | undefined) => {
    if (hex !== undefined) {
      const cp = parseInt(hex, 16)
      return notXml(cp) ? '\ufffd' : String.fromCodePoint(cp)
    }
    return ch === undefined ? '' : ch.replace(NOT_XML, '\ufffd')
  }).replace(/\\/g, '')
  const plain = decoded.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ')
  const blocked = plain.replace(/@import/gi, '@blocked').replace(/(?:-webkit-)?image-set\(/gi, 'blocked(').replace(/src\(/gi, 'blocked(')
  let out = ''
  let at = 0
  const url = /url\(/gi
  for (let m = url.exec(blocked); m !== null; m = url.exec(blocked)) {
    const close = blocked.indexOf(')', m.index + 4)
    const inner = blocked.slice(m.index + 4, close === -1 ? blocked.length : close).trim()
    const quote = inner[0] === '"' || inner[0] === "'" ? inner[0] : ''
    const bare = quote && inner.endsWith(quote) && inner.length >= 2 ? inner.slice(1, -1) : quote ? null : inner
    const end = close === -1 ? blocked.length : close + 1
    out += blocked.slice(at, m.index) + (close !== -1 && bare !== null && SAFE_URL.test(bare) ? blocked.slice(m.index, end) : 'none')
    at = end
    url.lastIndex = end
  }
  return out + blocked.slice(at)
}

const ENTITY = /&(?:(lt|gt|amp|quot|apos)|#(\d{1,7})|#x([0-9a-fA-F]{1,6}));/g
const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

/** XML's five named entities and character references decoded; any other `&` stays a plain `&`. */
function decodeXml(s: string): string {
  return s.replace(ENTITY, (m, name: string | undefined, dec: string | undefined, hex: string | undefined) => {
    if (name !== undefined) return NAMED[name]!
    const cp = dec !== undefined ? Number(dec) : parseInt(hex!, 16)
    return notXml(cp) ? m : String.fromCodePoint(cp)
  })
}

const escText = (s: string) => s.replace(NOT_XML, '\ufffd').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (s: string) => escText(s).replace(/"/g, '&quot;').replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;')

type Attr = [name: string, value: string]
interface Tag { name: string; attrs: Attr[]; selfClosing: boolean; end: number }

const END_NAME = /[^\s>]{0,256}/y
const NAME = /[A-Za-z_:][^\s/>]{0,255}/y
const ATTR = /[^\s=/>]{1,256}/y
const UNQUOTED = /[^\s>]*/y
const SPACE = /\s*/y
const sticky = (re: RegExp, s: string, at: number): string | null => {
  re.lastIndex = at
  return re.exec(s)?.[0] ?? null
}

/** One start tag from `<` at `at`: its name, its attributes (values decoded) and where it ends; null when it isn't one. */
function readTag(s: string, at: number): Tag | null {
  const name = sticky(NAME, s, at + 1)
  if (name === null) return null
  const attrs: Attr[] = []
  let i = at + 1 + name.length
  for (;;) {
    i += sticky(SPACE, s, i)!.length
    if (i >= s.length) return { name, attrs, selfClosing: false, end: s.length }
    if (s.startsWith('/>', i)) return { name, attrs, selfClosing: true, end: i + 2 }
    if (s[i] === '>') return { name, attrs, selfClosing: false, end: i + 1 }
    const an = sticky(ATTR, s, i)
    if (an === null) {
      i++
      continue
    }
    i += an.length
    i += sticky(SPACE, s, i)!.length
    let value = ''
    if (s[i] === '=') {
      i++
      i += sticky(SPACE, s, i)!.length
      const q = s[i]
      if (q === '"' || q === "'") {
        const close = s.indexOf(q, i + 1)
        value = s.slice(i + 1, close === -1 ? s.length : close)
        i = close === -1 ? s.length : close + 1
      } else {
        value = sticky(UNQUOTED, s, i)!
        i += value.length
      }
    }
    attrs.push([an, decodeXml(value)])
  }
}

/** The attributes kept on an element, cleaned; `null` drops the element and everything in it. */
function keptAttrs(element: string, attrs: readonly Attr[], root: boolean): Attr[] | null {
  const out: Attr[] = []
  const seen = new Set<string>()
  for (const [name, value] of attrs) {
    if (seen.has(name)) continue
    seen.add(name)
    const colon = name.indexOf(':')
    const local = colon === -1 ? name : name.slice(colon + 1)
    if (colon === -1 ? !ATTR_NAME.test(name) : !(PREFIXED.has(name) || name === 'xmlns:xlink')) continue
    if (/^on/i.test(local)) continue
    // The attribute an animation sets: a plain name, kept as written (never through cleanCss, whose decoding of escapes
    // would turn `h\ref` into `href`), and never a handler, an address or a style. Any other value drops an animation
    // whole; elsewhere the attribute means nothing and goes alone.
    if (name === 'attributeName') {
      if (ANIMATED_NAME.test(value) && !/^(?:on|href$|style$)/i.test(value)) out.push([name, value])
      else if (ANIMATIONS.has(element)) return null
      continue
    }
    if (name === 'xmlns') {
      if (value === SVG_NS) out.push([name, value])
      continue
    }
    if (name === 'xmlns:xlink') {
      if (value === XLINK_NS) out.push([name, value])
      continue
    }
    if (local.toLowerCase() === 'href') {
      if (SAFE_URL.test(value.trim())) out.push([name, value.trim()])
      continue
    }
    out.push([name, cleanCss(value)])
  }
  if (root && !out.some(([n]) => n === 'xmlns')) out.unshift(['xmlns', SVG_NS])
  return out
}

const startTag = (name: string, attrs: readonly Attr[], selfClosing: boolean) =>
  `<${name}${attrs.map(([n, v]) => ` ${n}="${escAttr(v)}"`).join('')}${selfClosing ? '/>' : '>'}`

/**
 * The SVG rebuilt with only what can't run or reach out: the listed elements (anything else, `script` and
 * `foreignObject` included, goes with all it holds), no event handler (`on*`), no namespace but SVG's and XLink's, no
 * `href` that isn't a fragment or an inline picture, no outside `url(...)` in a style or an attribute, no animation that
 * sets an address or a handler, no comment, processing instruction (`<?xml-stylesheet?>`) or doctype (and so no
 * entity of its own). Text and attribute values are escaped again, and tags left open are closed. The root keeps or
 * gets the SVG namespace (and XLink's when an `xlink:` attribute stays). Null when the first element isn't `<svg>`.
 */
export function cleanSvg(text: string): string | null {
  // Characters XML refuses go first, so none can be dropped later and join what stood either side of it.
  const s = (text.startsWith('\ufeff') ? text.slice(1) : text).replace(NOT_XML, '\ufffd')
  const parts: string[] = []
  /** Open elements; `kept` false inside a dropped one. `style` gathers its text to clean as one piece at its end. */
  const stack: { name: string; kept: boolean; style: string | null }[] = []
  let rootIndex = -1
  let rootAttrs: Attr[] = []
  let usesXlink = false
  let done = false
  const keeping = () => stack.length > 0 && stack[stack.length - 1]!.kept
  const addText = (t: string) => {
    if (!keeping()) return
    const top = stack[stack.length - 1]!
    if (top.style !== null) top.style += t
    else parts.push(escText(t))
  }
  const open = new Map<string, number>()
  const push = (e: { name: string; kept: boolean; style: string | null }) => {
    stack.push(e)
    open.set(e.name, (open.get(e.name) ?? 0) + 1)
  }
  const close = () => {
    const top = stack.pop()!
    open.set(top.name, open.get(top.name)! - 1)
    if (!top.kept) return
    if (top.style !== null) parts.push(escText(cleanCss(top.style)))
    parts.push(`</${top.name}>`)
  }
  let i = 0
  while (i < s.length && !done) {
    const lt = s.indexOf('<', i)
    if (lt === -1) {
      addText(decodeXml(s.slice(i)))
      break
    }
    if (lt > i) addText(decodeXml(s.slice(i, lt)))
    if (s.startsWith('<!--', lt)) {
      const e = s.indexOf('-->', lt + 4)
      i = e === -1 ? s.length : e + 3
    } else if (s.startsWith('<![CDATA[', lt)) {
      const e = s.indexOf(']]>', lt + 9)
      addText(s.slice(lt + 9, e === -1 ? s.length : e))
      i = e === -1 ? s.length : e + 3
    } else if (s.startsWith('<?', lt)) {
      const e = s.indexOf('?>', lt + 2)
      i = e === -1 ? s.length : e + 2
    } else if (s.startsWith('<!', lt)) {
      // A doctype, with any internal subset in square brackets: dropped whole.
      const gt = s.indexOf('>', lt)
      const bracket = gt === -1 ? -1 : s.slice(lt, gt).indexOf('[')
      const subsetEnd = bracket === -1 ? -1 : s.indexOf(']', lt + bracket)
      const e = subsetEnd === -1 ? gt : s.indexOf('>', subsetEnd)
      i = e === -1 ? s.length : e + 1
    } else if (s.startsWith('</', lt)) {
      const name = sticky(END_NAME, s, lt + 2)!
      const e = s.indexOf('>', lt)
      i = e === -1 ? s.length : e + 1
      // Closes the nearest open element of that name and all inside it; a name that isn't open changes nothing. Each scan
      // stops at an element it closes, so the work stays in step with the input's length.
      if ((open.get(name) ?? 0) > 0) while (stack.length > 0 && stack[stack.length - 1]!.name !== name) close()
      if (stack.length > 0 && stack[stack.length - 1]!.name === name) close()
      if (stack.length === 0 && rootIndex !== -1) done = true
    } else {
      const tag = readTag(s, lt)
      if (tag === null) {
        addText('<')
        i = lt + 1
        continue
      }
      i = tag.end
      const root = rootIndex === -1
      if (root && tag.name !== 'svg') return null
      const parentKept = root || keeping()
      const insideStyle = !root && stack[stack.length - 1]!.style !== null
      const attrs = parentKept && !insideStyle && ELEMENTS.has(tag.name) ? keptAttrs(tag.name, tag.attrs, root) : null
      const kept = attrs !== null
      if (kept) {
        if (attrs.some(([n]) => n.startsWith('xlink:'))) usesXlink = true
        if (root) {
          rootIndex = parts.length
          rootAttrs = attrs
          parts.push('')
        } else parts.push(startTag(tag.name, attrs, tag.selfClosing))
      }
      if (!tag.selfClosing) push({ name: tag.name, kept, style: kept && tag.name === 'style' ? '' : null })
      else if (root) done = true
    }
  }
  if (rootIndex === -1) return null
  while (stack.length > 0) close()
  if (usesXlink && !rootAttrs.some(([n]) => n === 'xmlns:xlink')) rootAttrs.push(['xmlns:xlink', XLINK_NS])
  const selfClosing = rootIndex === parts.length - 1
  parts[rootIndex] = startTag('svg', rootAttrs, selfClosing)
  return parts.join('')
}

/** The types this file makes safe. */
export const MARKUP_TYPES: readonly string[] = ['text/html', 'image/svg+xml']

/**
 * The most an HTML or SVG file may hold: the save reads one whole to make it safe, so it stays well under the Worker's
 * memory. 5 MiB holds a dashboard with a chart library and thousands of rows inline.
 */
export const MARKUP_MAX_BYTES = 5_242_880

/** The safe text of an HTML or SVG file (`stampHtml`, `cleanSvg`); null when it can't be made safe (an SVG whose root isn't `<svg>`). */
export function safeMarkup(contentType: string, text: string): string | null {
  if (contentType === 'text/html') return stampHtml(text)
  if (contentType === 'image/svg+xml') return cleanSvg(text)
  throw new Error(`safeMarkup: ${contentType} is not HTML or SVG`)
}
