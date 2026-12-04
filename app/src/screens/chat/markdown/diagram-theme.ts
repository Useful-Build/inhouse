// How a diagram is set up: Mermaid's config (an answer is untrusted text, so the strict mode) and its colours, read
// from the app's role tokens at the moment of drawing, so a diagram follows light and dark. Pure apart from the colour
// fallback, so a test can load it. Never imports `mermaid` (that stays a dynamic import, diagram-engine.ts).
import type { MermaidConfig } from 'mermaid'

/** Mermaid's own default `secure` keys (12.3.0): a diagram can never set these. */
const MERMAID_SECURE = ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges']
const SECURE: string[] = [
  ...MERMAID_SECURE, 'htmlLabels', 'flowchart', 'theme', 'themeCSS', 'themeVariables', 'fontFamily', 'altFontFamily',
  'look', 'layout', 'arrowMarkerAbsolute', 'darkMode', 'journey', 'dompurifyConfig',
]

/**
 * - `securityLevel: 'strict'`: no click handlers, no links to scripts, and Mermaid runs its own sanitizer on the output.
 * - `htmlLabels: false`: labels are SVG text, never HTML. A diagram's own `%%{init}%%` or frontmatter can't turn it back
 *   on, because it is in `secure` (below). Some diagram types draw text in a `foreignObject` whatever this says:
 *   `tidySvg` refuses those, and the card shows the source.
 * - `secure`: Mermaid's defaults plus every key that changes the look or how labels are drawn, so only this config sets
 *   them: HTML labels (root and `flowchart`, which holds the deprecated `flowchart.htmlLabels`), the theme and its CSS,
 *   fonts, the look, the layout engine, absolute marker addresses, and Mermaid's DOMPurify options (a diagram could
 *   otherwise widen what its labels may hold). Mermaid drops a secure key from a diagram's own
 *   config at any depth.
 * - `suppressErrorRendering`: a bad diagram throws and the caller shows the source; Mermaid draws no error figure of its own.
 * - `theme: 'base'`: the only theme that takes `themeVariables`, set per draw (below).
 * - `themeCSS`: ligatures off, so `-->` shows as typed (no address, and a diagram can't replace it: it is in `secure`).
 * - `startOnLoad: false`: nothing scans the page; only what the renderer hands it is drawn.
 * - `dompurifyConfig`: what Mermaid's sanitizer lets a label's text hold. Mermaid's default only forbids `<style>`; this also
 *   forbids the tags and attributes known to load something (images, media and their tracks, embedded pages, `<svg>`
 *   and `<use>`, stylesheet links, image inputs and forms, table backgrounds; `src`, `srcset`, `poster`, `data`,
 *   `background`, `formaction`) and every `style` attribute (a `<br style=...>` is CSS). A backstop behind checkSource (diagram-svg.ts), which refuses such
 *   a source before Mermaid sees it. Only label text goes through it: a `classDef` or `style` colour reaches the figure as
 *   Mermaid's own CSS and attributes, not through this. In `secure`, so a diagram can't widen it.
 */
const DOMPURIFY_CONFIG: NonNullable<MermaidConfig['dompurifyConfig']> = {
  FORBID_TAGS: [
    'style', 'img', 'image', 'svg', 'video', 'audio', 'source', 'track', 'picture', 'iframe', 'object', 'embed', 'link', 'use',
    'input', 'form', 'table', 'td', 'th', 'math',
  ],
  FORBID_ATTR: ['style', 'src', 'srcset', 'poster', 'data', 'background', 'formaction'],
}

export const MERMAID_CONFIG = {
  startOnLoad: false, securityLevel: 'strict', htmlLabels: false, suppressErrorRendering: true, theme: 'base', logLevel: 'error',
  // A journey draws its section and task text in a `foreignObject` by default ("fo"), which `tidySvg` refuses: SVG text instead.
  journey: { textPlacement: 'tspan' },
  // Geist can draw `-->` or `->` as one arrow glyph: a diagram's text shows the characters as typed. Mermaid puts this
  // in the figure's own <style> before it draws, so labels it measures inside the figure match what is drawn; labels it
  // measures in a throwaway <svg> on <body> (a sequence diagram's) get the same from index.css's `svg text` rule.
  themeCSS: 'text, tspan { font-variant-ligatures: none; }',
  dompurifyConfig: DOMPURIFY_CONFIG,
  secure: SECURE,
} as const satisfies MermaidConfig

/** Mermaid's theme variable to the app's CSS custom property that feeds it. */
const TOKENS = {
  background: '--card', textColor: '--foreground', lineColor: '--foreground-3',
  primaryColor: '--fill', primaryTextColor: '--foreground', primaryBorderColor: '--border-strong',
  secondaryColor: '--fill-hover', secondaryTextColor: '--foreground', secondaryBorderColor: '--border-strong',
  tertiaryColor: '--muted', tertiaryTextColor: '--foreground', tertiaryBorderColor: '--border-strong',
  mainBkg: '--fill', nodeBorder: '--border-strong', nodeTextColor: '--foreground',
  clusterBkg: '--muted', clusterBorder: '--border-strong', edgeLabelBackground: '--card', titleColor: '--foreground',
  noteBkgColor: '--brand-tint', noteTextColor: '--foreground', noteBorderColor: '--border-strong',
} as const

/** The chart tokens (ui-base), in the order pie slices and chart series take them. */
const CHART_TOKENS = ['--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5'] as const
/** Mermaid's pie takes up to 12 slice colours (`pie1` to `pie12`): the chart tokens again from the first, so neighbours differ. */
const PIE_SLICES = 12

export interface DiagramTheme { dark: boolean; fontFamily: string; themeVariables: Record<string, string | boolean | Record<string, string>> }

const SIMPLE = /^(#[0-9a-f]{3,8}|rgba?\(.*\))$/i

/** A colour Mermaid's colour maths can read: hex and rgb pass; anything else (oklch, color-mix) is converted by the browser's canvas, to 8-digit hex. */
export function simpleColor(value: string): string {
  if (SIMPLE.test(value)) return value
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error(`Diagram theme: no canvas to convert ${value}`)
  ctx.clearRect(0, 0, 1, 1)
  ctx.fillStyle = value
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
  if (a === 0) throw new Error(`Diagram theme: ${value} is not a colour`)
  return `#${[r, g, b, a].map(x => x.toString(16).padStart(2, '0')).join('')}`
}

/** The theme from the page's tokens. `read` gives one custom property's value (`getComputedStyle(root).getPropertyValue`); `toSimple` is the colour conversion (a test passes its own). Fails loud on a missing token. */
export function readTheme(read: (name: string) => string, dark: boolean, toSimple: (colour: string) => string = simpleColor): DiagramTheme {
  const get = (name: string) => {
    const v = read(name).trim()
    if (!v) throw new Error(`Diagram theme: ${name} is not set`)
    return v
  }
  const themeVariables: DiagramTheme['themeVariables'] = { darkMode: dark, fontSize: '14px' }
  for (const [key, token] of Object.entries(TOKENS)) themeVariables[key] = toSimple(get(token))
  // S-02: pie slices and chart series in the brand's chart colours (Mermaid derives them from the neutral fill otherwise,
  // so slices looked alike). Slice text and edges in the card colour, full colour (Mermaid's default is 0.7 opacity).
  const chart = CHART_TOKENS.map(token => toSimple(get(token)))
  for (let i = 0; i < PIE_SLICES; i++) themeVariables[`pie${i + 1}`] = chart[i % chart.length]!
  const card = toSimple(get('--card'))
  const ink = toSimple(get('--foreground'))
  const line = toSimple(get('--foreground-3'))
  Object.assign(themeVariables, {
    pieSectionTextColor: card, pieStrokeColor: card, pieOuterStrokeColor: toSimple(get('--border-strong')), pieTitleTextColor: ink,
    pieLegendTextColor: ink, pieOpacity: '1',
  })
  themeVariables.xyChart = {
    plotColorPalette: chart.join(','), backgroundColor: card, titleColor: ink, dataLabelColor: ink, legendTextColor: ink,
    xAxisLabelColor: ink, xAxisTitleColor: ink, xAxisTickColor: line, xAxisLineColor: line,
    yAxisLabelColor: ink, yAxisTitleColor: ink, yAxisTickColor: line, yAxisLineColor: line,
  }
  return { dark, fontFamily: get('--font-sans'), themeVariables }
}
