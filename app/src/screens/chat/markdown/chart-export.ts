// A drawn chart card as a PNG (Save PNG): the card as it shows now, at twice its size, on its own background, in the
// page's theme. Shapes come from the drawn SVGs, each copied with its colours resolved from the page's CSS (so the copy
// needs no stylesheet) and drawn as a `data:` image; every word is drawn on the canvas itself in the page's own loaded
// fonts, which an SVG image can't reach. Nothing is fetched and nothing leaves the page. Parts marked `data-chart-skip`
// (the buttons, the table, the code) are left out; a chart hidden behind the table view is still drawn.

const SCALE = 2
const SKIP = '[data-chart-skip], [role="tooltip"]'
const SVG_NS = 'http://www.w3.org/2000/svg'
/** Room around each SVG for marks drawn just outside its box (the charts' SVGs don't clip). */
const BLEED = 24
/** What a copied SVG shape needs from the page's CSS to look the same with no stylesheet. Visibility isn't copied: a chart behind the table is hidden, and is still the picture. */
const SHAPE_STYLES = [
  'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin',
  'opacity', 'display', 'stop-color', 'stop-opacity',
] as const

/** The PNG's file name: the chart's title, without the characters a file name can't hold, else "chart". */
export function chartFileName(title: string | undefined): string {
  const name = (title ?? '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s.]+/, '').slice(0, 100).trim()
  return `${name || 'chart'}.png`
}

const skipped = (node: Node): boolean => (node instanceof Element ? node : node.parentElement)?.closest(SKIP) != null

/** One SVG, its text taken out (the canvas draws it), as an image `BLEED` px bigger than its box on every side. */
function svgImage(svg: SVGSVGElement, width: number, height: number): Promise<HTMLImageElement> {
  const copy = svg.cloneNode(true) as SVGSVGElement
  const from = [svg, ...svg.querySelectorAll('*')]
  const to = [copy, ...copy.querySelectorAll('*')]
  from.forEach((el, i) => {
    const style = getComputedStyle(el)
    const target = to[i] as SVGElement
    for (const name of SHAPE_STYLES) target.style.setProperty(name, style.getPropertyValue(name))
  })
  for (const text of copy.querySelectorAll('text')) text.remove()
  copy.setAttribute('width', String(width))
  copy.setAttribute('height', String(height))
  copy.style.setProperty('overflow', 'visible')
  const outer = document.createElementNS(SVG_NS, 'svg')
  outer.setAttribute('xmlns', SVG_NS)
  outer.setAttribute('width', String(width + 2 * BLEED))
  outer.setAttribute('height', String(height + 2 * BLEED))
  const group = document.createElementNS(SVG_NS, 'g')
  group.setAttribute('transform', `translate(${BLEED},${BLEED})`)
  group.append(copy)
  outer.append(group)
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('A chart drawing could not be read as an image'))
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(outer))}`
  })
}

/**
 * A text node's lines as the browser laid them out: each line's text and where it starts. Read character by character
 * so a word the browser breaks over two lines (`wrap-anywhere`) is drawn in its own two pieces, not one joined word.
 */
export function lineRuns(node: Text): { text: string; left: number; top: number }[] {
  const range = document.createRange()
  const runs: { start: number; end: number; left: number; top: number }[] = []
  for (let i = 0; i < node.data.length; i++) {
    if (/\s/.test(node.data[i]!)) continue
    range.setStart(node, i)
    range.setEnd(node, i + 1)
    const box = range.getBoundingClientRect()
    if (box.width === 0) continue
    const run = runs.at(-1)
    if (run && Math.abs(box.top - run.top) < 2) run.end = i + 1
    else runs.push({ start: i, end: i + 1, left: box.left, top: box.top })
  }
  return runs.map(r => ({ text: node.data.slice(r.start, r.end), left: r.left, top: r.top }))
}

/** Draws one line of text. `room`: the width it may take before it's cut with "…", as the page cuts it. */
function drawText(ctx: CanvasRenderingContext2D, line: string, x: number, top: number, style: CSSStyleDeclaration, colour: string, room = Infinity) {
  ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  if ('letterSpacing' in ctx) ctx.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing
  let text = line
  if (ctx.measureText(text).width > room) {
    let kept = [...line]
    while (kept.length > 1 && ctx.measureText(`${kept.join('')}…`).width > room) kept = kept.slice(0, -1)
    text = `${kept.join('')}…`
  }
  ctx.fillStyle = colour
  ctx.textBaseline = 'alphabetic'
  // A text box's top is its font's ascent above the baseline, in the browser and on the canvas alike.
  ctx.fillText(text, x, top + ctx.measureText(text).fontBoundingBoxAscent)
}

/**
 * Draws `el`'s part of the picture. A legend's row shows only its own box, less the "+N more" button over its end, so an
 * entry there is cut where the page cuts it (`from`: the card's box, which the canvas starts at).
 */
function drawCut(ctx: CanvasRenderingContext2D, el: Element, from: DOMRect, draw: () => void) {
  const row = el.closest('[data-chart-legend]')
  // Every entry is a toggle; the button isn't.
  const more = row?.querySelector('button:not([aria-pressed])')
  if (!row || more?.contains(el)) { draw(); return }
  const { left, top, right, bottom } = row.getBoundingClientRect()
  const end = more ? Math.min(right, more.getBoundingClientRect().left) : right
  ctx.save()
  ctx.beginPath()
  ctx.rect(left - from.left, top - from.top, end - left, bottom - top)
  ctx.clip()
  draw()
  ctx.restore()
}

/** The card as a PNG at twice its size. Throws when the browser can't draw it (the card says so). */
export async function chartPng(card: HTMLElement): Promise<Blob> {
  const box = card.getBoundingClientRect()
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(box.width * SCALE)
  canvas.height = Math.ceil(box.height * SCALE)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('No canvas to draw the chart on')
  ctx.scale(SCALE, SCALE)
  ctx.fillStyle = getComputedStyle(card).backgroundColor
  ctx.fillRect(0, 0, box.width, box.height)

  const svgs = [...card.querySelectorAll('svg')].filter(svg => !skipped(svg) && svg.parentElement?.closest('svg') == null)
  const images = await Promise.all(svgs.map(svg => {
    const r = svg.getBoundingClientRect()
    return r.width > 0 && r.height > 0 ? svgImage(svg, r.width, r.height).then(img => ({ img, r })) : Promise.resolve(null)
  }))
  for (const drawn of images) if (drawn) ctx.drawImage(drawn.img, drawn.r.left - box.left - BLEED, drawn.r.top - box.top - BLEED)

  // A legend's colour keys: small boxes with no words, painted in their series' colour (set on the element itself).
  for (const el of card.querySelectorAll<HTMLElement>('span, i')) {
    if (skipped(el) || el.closest('svg') || el.textContent !== '' || el.style.backgroundColor === '') continue
    const style = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.width > 24 || r.height > 24) continue
    drawCut(ctx, el, box, () => {
      ctx.globalAlpha = Number(style.opacity)
      ctx.fillStyle = style.backgroundColor
      ctx.beginPath()
      ctx.roundRect(r.left - box.left, r.top - box.top, r.width, r.height, Number.parseFloat(style.borderTopLeftRadius) || 0)
      ctx.fill()
      ctx.globalAlpha = 1
    })
  }

  for (const text of card.querySelectorAll('svg text')) {
    if (skipped(text) || text.textContent === '') continue
    const style = getComputedStyle(text)
    const r = text.getBoundingClientRect()
    drawText(ctx, text.textContent ?? '', r.left - box.left, r.top - box.top, style, style.fill)
  }
  const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement
    if (!parent || skipped(node) || parent.closest('svg')) continue
    const style = getComputedStyle(parent)
    // A name the page cuts with "…" (a long slice name in a donut's list) is cut the same way at its box's edge.
    const right = style.textOverflow === 'ellipsis' ? parent.getBoundingClientRect().right : Infinity
    drawCut(ctx, parent, box, () => {
      for (const run of lineRuns(node as Text)) drawText(ctx, run.text, run.left - box.left, run.top - box.top, style, style.color, right - run.left)
    })
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('The chart could not be saved as a PNG'))), 'image/png')
  })
}
