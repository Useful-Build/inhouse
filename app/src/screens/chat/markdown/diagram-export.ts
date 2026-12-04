// A drawn diagram as a file to share (U-19, W11): the cleaned figure as an SVG, and the same figure as a PNG drawn on a
// canvas from a `data:` image (the CSP already allows `data:` images; nothing leaves the page). The figure was cleaned by
// tidySvg (no outside address, no HTML), so drawing it doesn't taint the canvas.

/** The file name for diagram `n`: `diagram-<n>.<ext>`. */
export const diagramFileName = (n: number, ext: 'svg' | 'png') => `diagram-${n}.${ext}`

/** The figure as a standalone SVG file (with its namespace, so it opens on its own). */
export function svgBlob(svg: string): Blob {
  const text = svg.includes('xmlns=') ? svg : svg.replace(/^<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"')
  return new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${text}`], { type: 'image/svg+xml' })
}

/** The figure's natural size, from its width and height (tidySvg sets both from the viewBox). */
export function svgSize(svg: string): { width: number; height: number } {
  const num = (name: string) => Number(new RegExp(`<svg\\b[^>]*\\s${name}="([\\d.]+)"`).exec(svg)?.[1] ?? 0)
  return { width: num('width') || 800, height: num('height') || 600 }
}

/** The figure as a PNG at twice its size, on `background` (the card's colour, so a dark figure isn't on transparency). */
export function pngBlob(svg: string, background: string): Promise<Blob> {
  const { width, height } = svgSize(svg)
  const scale = 2
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(width * scale)
      canvas.height = Math.ceil(height * scale)
      const ctx = canvas.getContext('2d')
      if (!ctx) { reject(new Error('No canvas to draw the diagram on')); return }
      ctx.fillStyle = background
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('The diagram could not be saved as a PNG'))), 'image/png')
    }
    img.onerror = () => reject(new Error('The diagram could not be drawn as an image'))
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  })
}

export type DiagramFailure = 'syntax' | 'html' | 'web'

/**
 * Why a draw failed, from the error drawDiagram threw: a figure that needs HTML labels; the source check's own refusal
 * (diagram-svg.ts `checkSource`: each ends "so it is not drawn", S-01's fetch checks), which could load something from the
 * web; anything else is Mermaid's parser.
 */
export function failureOf(err: unknown): DiagramFailure {
  const m = err instanceof Error ? err.message : ''
  if (/HTML labels/.test(m)) return 'html'
  if (/so it is not drawn|names an address/.test(m)) return 'web'
  return 'syntax'
}
